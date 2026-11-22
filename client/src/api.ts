export type Engine = 'pdflatex' | 'xelatex' | 'lualatex';

export interface ProjectMeta {
  id: string;
  name: string;
  mainFile: string;
  engine: Engine;
  createdAt: string;
  updatedAt: string;
  /** Present when sign-in is enabled. */
  owner?: string;
  members?: string[];
  /** How the current user relates to the project. */
  role?: Role;
}

export type Role = 'owner' | 'editor' | 'viewer' | 'admin';
export type ShareRole = 'editor' | 'viewer';
export const canManage = (role: Role | undefined) => role === undefined || role === 'owner' || role === 'admin';
export const canEdit = (role: Role | undefined) => role !== 'viewer';

export interface Session {
  email: string | null;
  admin: boolean;
  auth: 'access' | 'none';
}

export interface Members {
  owner: string | null;
  members: { email: string; role: ShareRole }[];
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
  pdf: boolean;
  buildId: string;
  durationMs: number;
  entries: CompileEntry[];
  log: string;
  output: string;
}

export interface SyncTexPosition {
  page: number;
  h: number;
  v: number;
  width: number;
  height: number;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let message = `Error ${res.status}`;
    try {
      message = (await res.json()).error ?? message;
    } catch {
      /* not JSON */
    }
    throw new Error(message);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const p = (id: string) => `/api/projects/${id}`;

export const api = {
  me: () => request<Session>('/api/me'),
  info: () => request<{ addresses: string[]; port: number; tex: string | null }>('/api/info'),
  templates: () => request<TemplateInfo[]>('/api/templates'),
  projects: () => request<ProjectMeta[]>('/api/projects'),
  createProject: (name: string, template: string) => request<ProjectMeta>('/api/projects', json('POST', { name, template })),
  importZip: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<ProjectMeta>('/api/projects/import', { method: 'POST', body: form });
  },
  project: (id: string) => request<ProjectMeta & { files: FileEntry[]; hasPdf: boolean }>(p(id)),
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

  files: (id: string) => request<FileEntry[]>(`${p(id)}/files`),
  createFile: (id: string, path: string, type: 'file' | 'folder' = 'file') =>
    request<{ path: string }>(`${p(id)}/files`, json('POST', { path, type })),
  upload: (id: string, dir: string, files: File[]) => {
    const form = new FormData();
    form.append('dir', dir);
    for (const f of files) form.append('files', f, f.name);
    return request<{ paths: string[] }>(`${p(id)}/upload`, { method: 'POST', body: form });
  },
  rename: (id: string, from: string, to: string) =>
    request<{ from: string; to: string }>(`${p(id)}/rename`, json('POST', { from, to })),
  deleteFile: (id: string, path: string) =>
    request<void>(`${p(id)}/files?path=${encodeURIComponent(path)}`, { method: 'DELETE' }),
  symbols: (id: string) => request<{ labels: string[]; citations: string[] }>(`${p(id)}/symbols`),

  compile: (id: string, by: string) => request<CompileResult>(`${p(id)}/compile`, json('POST', { by })),
  clearCache: (id: string) => request<void>(`${p(id)}/clear-cache`, { method: 'POST' }),
  forward: (id: string, file: string, line: number, column: number) =>
    request<SyncTexPosition[]>(
      `${p(id)}/synctex/forward?file=${encodeURIComponent(file)}&line=${line}&column=${column}`,
    ),
  reverse: (id: string, page: number, x: number, y: number) =>
    request<{ file: string; line: number } | null>(`${p(id)}/synctex/reverse?page=${page}&x=${x}&y=${y}`),
};

export const rawUrl = (id: string, path: string) =>
  `${p(id)}/raw/${path.split('/').map(encodeURIComponent).join('/')}`;
export const pdfUrl = (id: string, buildId: string) => `${p(id)}/output.pdf?v=${buildId}`;
export const pdfDownloadUrl = (id: string) => `${p(id)}/output.pdf?download=1`;
export const zipUrl = (id: string) => `${p(id)}/download.zip`;

export function wsUrl(path: string): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}${path}`;
}

const TEXT_EXT = /\.(tex|bib|sty|cls|bst|bbx|cbx|def|cfg|clo|dtx|ins|txt|md|csv|tsv|json|ya?ml|xml|tikz|pgf|asy|gp|py|m|r|c|cpp|h|java|js|ts|sh|ist)$/i;
export const isTextFile = (path: string) => TEXT_EXT.test(path);
export const isImageFile = (path: string) => /\.(png|jpe?g|gif|svg|webp|bmp)$/i.test(path);
