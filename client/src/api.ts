import type { TexDefs } from './editor/texdefs';

export type Engine = 'pdflatex' | 'xelatex' | 'lualatex';
/** A LaTeX project, or a vault of linked Markdown notes. */
export type ProjectKind = 'latex' | 'vault';
export const kindOf = (p: { kind?: ProjectKind }): ProjectKind => (p.kind === 'vault' ? 'vault' : 'latex');

export interface ProjectMeta {
  id: string;
  name: string;
  mainFile: string;
  engine: Engine;
  /** Missing means a LaTeX project. */
  kind?: ProjectKind;
  createdAt: string;
  updatedAt: string;
  /** Present when sign-in is enabled. */
  owner?: string;
  members?: string[];
  /** The GitHub repository it syncs with. */
  github?: GithubLink;
  /** How the current user relates to the project. */
  role?: Role;
  /** Whether a compiled output PDF currently exists for this project. */
  hasPdf?: boolean;
  /** Whether read-only link sharing is currently turned on. */
  linkSharing?: boolean;
  /** True when this project was opened via a secret share link instead of membership. */
  viaShareLink?: boolean;
}

export type Role = 'owner' | 'editor' | 'viewer' | 'admin';
export type ShareRole = 'editor' | 'viewer';
export const canManage = (role: Role | undefined) => role === undefined || role === 'owner' || role === 'admin';
export const canEdit = (role: Role | undefined) => role !== 'viewer';

export type AuthMode = 'google' | 'access' | 'none';

export interface Session {
  email: string | null;
  /** Saved display name chosen by the user; null until first set. */
  name?: string | null;
  admin: boolean;
  auth: AuthMode;
  /** The AI assistant is set up on the server and this person may use it. */
  ai?: boolean;
  /** May start projects: an admin, or someone a project has been shared with. */
  canCreate?: boolean;
  /** Viewing a project via a share link without signing in. */
  guest?: boolean;
}

export interface AssistInput {
  instruction: string;
  file: string;
  text: string;
  /** Lines of the file the text covers; omitted for the whole file. */
  lines?: { from: number; to: number; total: number };
  errors?: { line: number | null; message: string }[];
}

export type AssistEvent =
  | { type: 'thinking' }
  /** The previous model failed before answering (busy, rate limited...); this one is tried next. */
  | { type: 'fallback'; model: string }
  | { type: 'delta'; text: string }
  | { type: 'done'; text: string; note: string; model: string | null }
  | { type: 'error'; message: string };

export interface Members {
  owner: string | null;
  members: { email: string; role: ShareRole }[];
  /** Teams the project is shared with; `size` counts the owner too. */
  teams?: { id: string; name: string; role: ShareRole; size: number }[];
  /** `role: 'editor'`: people who open the link signed in join as editors; everyone else views. */
  shareLink?: { enabled: boolean; role?: ShareRole; token?: string };
}

export interface Team {
  id: string;
  name: string;
  owner: string;
  /** Everyone else in the team. */
  members: string[];
  createdAt: string;
}

export interface FileEntry {
  path: string;
  type: 'file' | 'folder';
  size?: number;
}

export interface TemplateInfo {
  id: string;
  name: string;
  description: string;
  kind?: ProjectKind;
}

export interface NoteLink {
  target: string;
  by: 'wiki' | 'path';
  line: number;
  text: string;
}

export interface CompileEntry {
  level: 'error' | 'warning' | 'typesetting';
  message: string;
  file: string | null;
  line: number | null;
  content: string;
}

export interface CompileResult {
  status: 'success' | 'error' | 'timeout' | 'failure';
  /** There is a PDF to show: this build's, or the last good one when `stale`. */
  pdf: boolean;
  stale: boolean;
  /** Names the exact PDF: the same version is always the same bytes. */
  pdfVersion: string | null;
  buildId: string;
  durationMs: number;
  entries: CompileEntry[];
  log: string;
  output: string;
  engine: Engine;
  /** The .tex document that was compiled. */
  mainFile: string;
  /** False when a quick compile left references to catch up; a full compile finishes them. */
  settled?: boolean;
}

export interface SearchResult {
  files: string[];
  matches: { path: string; line: number; text: string }[];
  more: boolean;
}

export interface SyncTexPosition {
  page: number;
  h: number;
  v: number;
  width: number;
  height: number;
}

export class AuthExpiredError extends Error {
  constructor(message = 'Your sign-in has expired. Reload the page to sign in again.') {
    super(message);
    this.name = 'AuthExpiredError';
  }
}

async function errorOf(res: Response): Promise<Error> {
  let message = `Error ${res.status}`;
  try {
    message = (await res.json()).error ?? message;
  } catch {
    /* not JSON */
  }
  if (res.status === 401) return new AuthExpiredError(message);
  return new Error(message);
}

/** Cloudflare Access answers for /api with a redirect to its sign-in page when the session has ended. */
const signedOut = (res: Response) => res.type === 'opaqueredirect';

let activeShare: { projectId: string; token: string } | null = null;

export function setProjectShareToken(projectId: string | null, token: string | null) {
  const clean = token?.trim() || null;
  activeShare = projectId && clean ? { projectId, token: clean } : null;
}

export function getProjectShareToken(projectId: string): string | null {
  return activeShare?.projectId === projectId ? activeShare.token : null;
}

export function withShare(projectId: string, url: string): string {
  const token = getProjectShareToken(projectId);
  if (!token) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}share=${encodeURIComponent(token)}`;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const m = url.match(/^\/api\/projects\/([a-z0-9]{12})(?:[/?]|$)/);
  const targetUrl = m && activeShare?.projectId === m[1] ? withShare(m[1], url) : url;
  const res = await fetch(targetUrl, { redirect: 'manual', ...init });
  if (signedOut(res)) throw new AuthExpiredError();
  if (!res.ok) throw await errorOf(res);
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const p = (id: string) => `/api/projects/${id}`;

type ProjectDetail = ProjectMeta & {
  files: FileEntry[];
  hasPdf: boolean;
  pdfVersion: string | null;
  compiledFile?: string | null;
};

/** A project fetch started while the page was still loading (App), handed to the first api.project call. */
let projectPrefetch: { id: string; at: number; promise: Promise<ProjectDetail> } | null = null;

/** GitHub sync: is it set up on the server, and the GitHub account this person connected. */
export interface GithubStatus {
  configured: boolean;
  login: string | null;
}

export interface GithubLink {
  /** "owner/name" */
  repo: string;
  branch: string;
  by: string | null;
  pushedAt?: string;
  pulledAt?: string;
}

export interface ConnectedApp {
  id: string;
  name: string;
  /** Unix ms of the last sign-in or token refresh. */
  lastUsed: number | null;
}

export interface LabelDetail {
  file: string;
  line: number;
  context: string;
}

export interface CitationDetail {
  file: string;
  line: number;
  type?: string;
  title?: string;
  author?: string;
  year?: string;
  venue?: string;
}

export interface OutlineItem {
  file: string;
  line: number;
  level: number;
  title: string;
}

export interface ProjectSymbolsResponse {
  labels: string[];
  citations: string[];
  commands?: string[];
  labelDetails?: Record<string, LabelDetail>;
  citationDetails?: Record<string, CitationDetail>;
  outline?: OutlineItem[];
  /** What the project's own macros and environments do with their arguments. */
  defs?: TexDefs;
}

export interface SnapshotMeta {
  id: string;
  label: string;
  by: string | null;
  createdAt: string;
  auto?: boolean;
  fileCount: number;
  totalBytes: number;
}

export interface SnapshotFileStatus {
  path: string;
  status: 'modified' | 'added' | 'deleted' | 'unchanged';
  isText: boolean;
  size: number;
}

export interface SnapshotDetail {
  snapshot: SnapshotMeta;
  files: SnapshotFileStatus[];
}

export interface SnapshotDiff {
  path: string;
  isText: boolean;
  snapshotText: string;
  currentText: string;
}

export const api = {
  /** Who is signed in; null when sign-in is required and nobody is (the home page is shown). */
  me: async (): Promise<Session | null> => {
    const res = await fetch('/api/me', { redirect: 'manual' });
    if (signedOut(res) || res.status === 401) return null;
    if (!res.ok) throw await errorOf(res);
    return res.json();
  },
  updateProfile: (name: string) => request<{ name: string }>('/api/me', json('PATCH', { name })),
  info: () =>
    request<{
      addresses: string[];
      port: number;
      tex: string | null;
      compile?: { max: number; running: number; queued: number; cpus: string; memory: string };
    }>('/api/info'),
  templates: () => request<TemplateInfo[]>('/api/templates'),
  projects: () => request<ProjectMeta[]>('/api/projects'),
  createProject: (name: string, template: string) => request<ProjectMeta>('/api/projects', json('POST', { name, template })),
  importProject: (files: File[], opts: { name?: string; kind?: ProjectKind } = {}) => {
    const form = new FormData();
    for (const file of files) form.append('files', file);
    form.append('kind', opts.kind ?? 'latex');
    if (opts.name?.trim()) form.append('name', opts.name.trim());
    return request<ProjectMeta>('/api/projects/import', { method: 'POST', body: form });
  },
  importZip: (file: File, kind: ProjectKind = 'latex') => api.importProject([file], { kind }),
  project: (id: string): Promise<ProjectDetail> => {
    const pre = projectPrefetch;
    projectPrefetch = null;
    if (pre && pre.id === id && Date.now() - pre.at < 15_000) return pre.promise.catch(() => request<ProjectDetail>(p(id)));
    return request<ProjectDetail>(p(id));
  },
  /** Starts loading a project before the workspace's code is there to ask for it. */
  prefetchProject: (id: string) => {
    const promise = request<ProjectDetail>(p(id));
    promise.catch(() => {}); // the real call retries and reports
    projectPrefetch = { id, at: Date.now(), promise };
  },
  updateProject: (id: string, patch: Partial<Pick<ProjectMeta, 'name' | 'mainFile' | 'engine'>>) =>
    request<ProjectMeta>(p(id), json('PATCH', patch)),
  deleteProject: (id: string) => request<void>(p(id), { method: 'DELETE' }),
  duplicateProject: (id: string) => request<ProjectMeta>(`${p(id)}/duplicate`, { method: 'POST' }),
  claimProject: (id: string) => request<ProjectMeta>(`${p(id)}/claim`, { method: 'POST' }),

  members: (id: string) => request<Members>(`${p(id)}/members`),
  /** Adds someone, or changes the role of someone already shared. */
  addMember: (id: string, email: string, role: ShareRole) => request<Members>(`${p(id)}/members`, json('POST', { email, role })),
  removeMember: (id: string, email: string) =>
    request<Members>(`${p(id)}/members?email=${encodeURIComponent(email)}`, { method: 'DELETE' }),
  updateShareLink: (id: string, body: { enabled?: boolean; rotate?: boolean; role?: ShareRole }) =>
    request<Members>(`${p(id)}/share-link`, json('PUT', body)),
  /** Shares with a team, or changes the team's role. */
  shareWithTeam: (id: string, team: string, role: ShareRole) => request<Members>(`${p(id)}/teams`, json('POST', { team, role })),
  unshareTeam: (id: string, team: string) =>
    request<Members>(`${p(id)}/teams?team=${encodeURIComponent(team)}`, { method: 'DELETE' }),

  teams: () => request<Team[]>('/api/teams'),
  createTeam: (name: string) => request<Team>('/api/teams', json('POST', { name })),
  renameTeam: (team: string, name: string) => request<Team>(`/api/teams/${team}`, json('PATCH', { name })),
  deleteTeam: (team: string) => request<void>(`/api/teams/${team}`, { method: 'DELETE' }),
  addTeamMember: (team: string, email: string) => request<Team>(`/api/teams/${team}/members`, json('POST', { email })),
  /** Removing yourself leaves the team and returns nothing. */
  removeTeamMember: (team: string, email: string) =>
    request<Team | undefined>(`/api/teams/${team}/members?email=${encodeURIComponent(email)}`, { method: 'DELETE' }),

  files: (id: string) => request<FileEntry[]>(`${p(id)}/files`),
  createFile: (id: string, path: string, type: 'file' | 'folder' = 'file') =>
    request<{ path: string }>(`${p(id)}/files`, json('POST', { path, type })),
  upload: (id: string, dir: string, files: File[]) => {
    const form = new FormData();
    form.append('dir', dir);
    for (const f of files) form.append('files', f, f.name);
    return request<{ paths: string[] }>(`${p(id)}/upload`, { method: 'POST', body: form });
  },
  github: () => request<GithubStatus>('/api/github'),
  /** A page to go to (not fetch): GitHub's sign-in, then back to `next` here. */
  githubConnectUrl: (next: string) => `/api/github/connect?next=${encodeURIComponent(next)}`,
  githubDisconnect: () => request<void>('/api/github', { method: 'DELETE' }),
  githubRepos: () => request<{ repo: string; private: boolean; updatedAt: string }[]>('/api/github/repos'),
  githubImport: (repo: string, kind: ProjectKind) => request<ProjectMeta>('/api/github/import', json('POST', { repo, kind })),
  githubCreate: (id: string, name: string, isPrivate: boolean) =>
    request<{ repo: string; url: string }>(`${p(id)}/github/create`, json('POST', { name, private: isPrivate })),
  githubPush: (id: string, message: string) => request<{ pushed: boolean; message: string }>(`${p(id)}/github/push`, json('POST', { message })),
  githubPull: (id: string) => request<{ files: number; message: string }>(`${p(id)}/github/pull`, { method: 'POST' }),
  githubUnlink: (id: string) => request<void>(`${p(id)}/github`, { method: 'DELETE' }),
  /** AI apps (MCP clients) the signed-in person has connected. */
  connectedApps: () => request<ConnectedApp[]>('/api/oauth/apps'),
  disconnectApp: (client: string) => request<void>(`/api/oauth/apps/${encodeURIComponent(client)}`, { method: 'DELETE' }),
  rename: (id: string, from: string, to: string) =>
    request<{ from: string; to: string; relinked?: number }>(`${p(id)}/rename`, json('POST', { from, to })),
  deleteFile: (id: string, path: string) =>
    request<void>(`${p(id)}/files?path=${encodeURIComponent(path)}`, { method: 'DELETE' }),
  /** SVG of a ```tikz block, drawn by TeX on the server. */
  tikz: (id: string, source: string) => request<{ svg: string }>(`${p(id)}/tikz`, json('POST', { source })),
  links: (id: string) => request<Record<string, NoteLink[]>>(`${p(id)}/links`),
  symbols: (id: string) => request<ProjectSymbolsResponse>(`${p(id)}/symbols`),
  bibLookup: (id: string, query: string) =>
    request<{ bibtex: string; key: string; source: 'doi' | 'arxiv' }>(`${p(id)}/bib-lookup`, json('POST', { query })),
  search: (id: string, query: string, limit = 80) =>
    request<SearchResult>(`${p(id)}/search?${new URLSearchParams({ q: query, limit: String(limit) })}`),

  snapshots: (id: string) => request<SnapshotMeta[]>(`${p(id)}/snapshots`),
  createSnapshot: (id: string, label: string, by: string) =>
    request<SnapshotMeta>(`${p(id)}/snapshots`, json('POST', { label, by })),
  snapshot: (id: string, snapId: string) => request<SnapshotDetail>(`${p(id)}/snapshots/${snapId}`),
  snapshotDiff: (id: string, snapId: string, path: string) =>
    request<SnapshotDiff>(`${p(id)}/snapshots/${snapId}/diff?path=${encodeURIComponent(path)}`),
  restoreSnapshot: (id: string, snapId: string, by: string, path?: string) =>
    request<{ restored: number; safetySnapshotId: string | null }>(
      `${p(id)}/snapshots/${snapId}/restore`,
      json('POST', { by, ...(path ? { path } : {}) }),
    ),
  deleteSnapshot: (id: string, snapId: string) =>
    request<void>(`${p(id)}/snapshots/${snapId}`, { method: 'DELETE' }),
  exportVaultToLatex: (id: string, note: string) =>
    request<ProjectMeta>(`${p(id)}/export-latex`, json('POST', { note })),

  /** `file`: the open .tex file to compile (or whose root document to compile). */
  compile: (id: string, by: string, quick = false, file?: string | null, clientId?: string | null) =>
    request<CompileResult>(
      `${p(id)}/compile`,
      json('POST', { by, quick, ...(file ? { file } : {}), ...(clientId ? { clientId } : {}) }),
    ),
  clearCache: (id: string) => request<void>(`${p(id)}/clear-cache`, { method: 'POST' }),
  forward: (id: string, file: string, line: number, column: number, target?: string | null) =>
    request<SyncTexPosition[]>(
      `${p(id)}/synctex/forward?file=${encodeURIComponent(file)}&line=${line}&column=${column}${target ? `&target=${encodeURIComponent(target)}` : ''}`,
    ),
  reverse: (id: string, page: number, x: number, y: number, target?: string | null) =>
    request<{ file: string; line: number } | null>(
      `${p(id)}/synctex/reverse?page=${page}&x=${x}&y=${y}${target ? `&target=${encodeURIComponent(target)}` : ''}`,
    ),

  /** Runs the AI assistant, reporting its progress until a "done" or "error" event. */
  assist: async (id: string, input: AssistInput, onEvent: (e: AssistEvent) => void, signal: AbortSignal) => {
    const res = await fetch(`${p(id)}/ai`, { ...json('POST', input), signal, redirect: 'manual' });
    if (signedOut(res)) throw new AuthExpiredError();
    if (!res.ok) throw await errorOf(res);
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    let ended = false;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      // Server-sent events: blocks separated by a blank line; ": ..." lines keep the connection alive.
      for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        for (const line of block.split('\n')) {
          if (!line.startsWith('data: ')) continue;
          const event = JSON.parse(line.slice(6)) as AssistEvent;
          ended ||= event.type === 'done' || event.type === 'error';
          onEvent(event);
        }
      }
    }
    if (!ended) throw new Error('The connection to the assistant was lost. Try again.');
  },
};

const rawBase = (id: string, path: string) =>
  `${p(id)}/raw/${path.split('/').map(encodeURIComponent).join('/')}`;
export const rawUrl = (id: string, path: string, query?: Record<string, string | number>) => {
  const qs = query ? new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString() : '';
  const base = rawBase(id, path);
  return withShare(id, qs ? `${base}?${qs}` : base);
};
export const rawDownloadUrl = (id: string, path: string) => withShare(id, `${rawBase(id, path)}?download=1`);
/** The browser keeps this PDF: a new build has another version, so another address. */
export const pdfUrl = (id: string, version: string, file?: string | null) =>
  withShare(id, `${p(id)}/output.pdf?v=${version}${file ? `&file=${encodeURIComponent(file)}` : ''}`);
export const pdfDownloadUrl = (id: string, file?: string | null) =>
  withShare(id, `${p(id)}/output.pdf?download=1${file ? `&file=${encodeURIComponent(file)}` : ''}`);
export const zipUrl = (id: string) => withShare(id, `${p(id)}/download.zip`);

export function wsUrl(path: string): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}${path}`;
}

const TEXT_EXT = /\.(tex|bib|sty|cls|bst|bbx|cbx|def|cfg|clo|dtx|ins|txt|md|markdown|csv|tsv|json|ya?ml|xml|tikz|pgf|asy|gp|py|m|r|c|cpp|h|java|js|ts|sh|ist)$/i;
export const isTextFile = (path: string) => TEXT_EXT.test(path);
export const isMarkdownFile = (path: string) => /\.(md|markdown)$/i.test(path);
export const isImageFile = (path: string) => /\.(png|jpe?g|gif|svg|webp|bmp)$/i.test(path);
export const isPdfFile = (path: string) => /\.pdf$/i.test(path);
