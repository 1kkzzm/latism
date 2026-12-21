import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { customAlphabet } from 'nanoid';
import { PROJECTS_DIR, TEMPLATES_DIR } from './config.js';
import { analyzeDefs, extractDefs, type RawDefs, type TexDefs } from '../../client/src/editor/texdefs.js';

export type Engine = 'pdflatex' | 'xelatex' | 'lualatex';
export const ENGINES: Engine[] = ['pdflatex', 'xelatex', 'lualatex'];
/** A LaTeX project, or a vault of linked Markdown notes. */
export type ProjectKind = 'latex' | 'vault';
export const kindOf = (meta: { kind?: ProjectKind }): ProjectKind => (meta.kind === 'vault' ? 'vault' : 'latex');

export interface ProjectMeta {
  id: string;
  name: string;
  mainFile: string;
  engine: Engine;
  /** Missing on projects made before vaults existed: those are LaTeX projects. */
  kind?: ProjectKind;
  createdAt: string;
  updatedAt: string;
  /** Email of the creator when sign-in is enabled. Projects without an owner are visible to admins only. */
  owner?: string;
  /** Emails the project is shared with that can edit it. */
  members?: string[];
  /** Emails the project is shared with read-only. */
  viewers?: string[];
  /** Teams (teams.ts) the project is shared with, and what their people may do. */
  teams?: TeamShare[];
  /** High-entropy secret token enabling link sharing when present. */
  shareToken?: string;
  /** 'editor': people who open the link signed in join as editors. Missing: the link only lets people view. */
  shareRole?: 'editor';
  /** The GitHub repository the project syncs with (github.ts). */
  github?: GithubLink;
}

export interface TeamShare {
  id: string;
  role: 'editor' | 'viewer';
}

export interface GithubLink {
  /** "owner/name" */
  repo: string;
  branch: string;
  /** Who linked it. */
  by: string | null;
  pushedAt?: string;
  pulledAt?: string;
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
  mainFile: string;
  engine: Engine;
  kind?: ProjectKind;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const newId = customAlphabet('0123456789abcdefghijklmnopqrstuvwxyz', 12);
const ID_RE = /^[a-z0-9]{12}$/;
export const isProjectId = (id: string) => ID_RE.test(id);

const TEXT_EXTENSIONS = new Set([
  'tex', 'bib', 'sty', 'cls', 'bst', 'bbx', 'cbx', 'def', 'cfg', 'clo', 'dtx', 'ins',
  'txt', 'md', 'csv', 'tsv', 'json', 'yaml', 'yml', 'xml', 'tikz', 'pgf', 'asy', 'gp',
  'py', 'm', 'r', 'c', 'cpp', 'h', 'java', 'js', 'ts', 'sh', 'latexmkrc', 'ist', 'gitignore',
]);

export function isTextFile(relPath: string): boolean {
  const base = path.posix.basename(relPath).toLowerCase();
  const ext = base.includes('.') ? base.split('.').pop()! : base;
  return TEXT_EXTENSIONS.has(ext);
}

export function projectDir(id: string): string {
  if (!ID_RE.test(id)) throw new HttpError(400, 'Invalid project ID');
  return path.join(PROJECTS_DIR, id);
}
export const filesRoot = (id: string) => path.join(projectDir(id), 'files');
export const buildDir = (id: string) => path.join(projectDir(id), 'build');
const metaPath = (id: string) => path.join(projectDir(id), 'project.json');

/**
 * Normalizes a client-supplied relative path ("chapters/intro.tex") and checks
 * that it stays inside the project. Returns the posix-style relative path.
 */
export function normalizeRel(rel: string): string {
  if (typeof rel !== 'string') throw new HttpError(400, 'Missing path');
  const cleaned = rel.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  const norm = path.posix.normalize(cleaned);
  if (!norm || norm === '.' || norm.startsWith('..') || path.posix.isAbsolute(norm)) {
    throw new HttpError(400, `Invalid path: ${rel}`);
  }
  for (const part of norm.split('/')) {
    if (!part || part === '..' || /[<>:"|?*\x00-\x1f]/.test(part)) {
      throw new HttpError(400, `Invalid name: ${part}`);
    }
  }
  return norm.replace(/\/$/, '');
}

export function resolveInProject(id: string, rel: string): { rel: string; abs: string } {
  const norm = normalizeRel(rel);
  const root = filesRoot(id);
  const abs = path.resolve(root, norm);
  if (!abs.startsWith(root + path.sep)) throw new HttpError(400, 'Path is outside the project');
  return { rel: norm, abs };
}

/** Converts an absolute path back to a project-relative posix path, or null if outside. */
export function toProjectRel(id: string, abs: string): string | null {
  const root = filesRoot(id);
  const resolved = path.resolve(root, abs);
  if (!resolved.startsWith(root + path.sep)) return null;
  return path.relative(root, resolved).split(path.sep).join('/');
}

async function readMeta(id: string): Promise<ProjectMeta> {
  try {
    return JSON.parse(await fs.readFile(metaPath(id), 'utf8')) as ProjectMeta;
  } catch {
    throw new HttpError(404, 'Project not found');
  }
}

/** Writes to a temporary file and renames it over project.json, so readers never see half a file. */
async function writeMeta(meta: ProjectMeta): Promise<void> {
  const target = metaPath(meta.id);
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(meta, null, 2));
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(tmp, target);
      return;
    } catch (err) {
      // Windows can briefly refuse to replace a file another handle is reading.
      if (attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '')) {
        await fs.rm(tmp, { force: true });
        throw err;
      }
      await new Promise((r) => setTimeout(r, 20 * (attempt + 1)));
    }
  }
}

const metaLocks = new Map<string, Promise<void>>();

/**
 * Read-modify-write of project.json, one at a time per project. Without this, two requests that
 * overlap (an editor's upload touching updatedAt while the owner removes a member) each write back
 * their own stale copy and one change is lost.
 */
async function mutateMeta(id: string, change: (meta: ProjectMeta) => void | Promise<void>): Promise<ProjectMeta> {
  const previous = metaLocks.get(id) ?? Promise.resolve();
  let release!: () => void;
  const turn = previous.then(() => new Promise<void>((r) => (release = r)));
  metaLocks.set(id, turn);
  await previous;
  try {
    const meta = await readMeta(id);
    await change(meta);
    await writeMeta(meta);
    return meta;
  } finally {
    release();
    if (metaLocks.get(id) === turn) metaLocks.delete(id);
  }
}

export async function touchProject(id: string): Promise<void> {
  await mutateMeta(id, (meta) => {
    meta.updatedAt = new Date().toISOString();
  });
}

export async function listProjects(): Promise<ProjectMeta[]> {
  await fs.mkdir(PROJECTS_DIR, { recursive: true });
  const ids = await fs.readdir(PROJECTS_DIR);
  const metas = await Promise.all(
    ids.filter((id) => ID_RE.test(id)).map((id) => readMeta(id).catch(() => null)),
  );
  return metas
    .filter((m): m is ProjectMeta => m !== null)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export const getProject = readMeta;

export async function listTemplates(): Promise<TemplateInfo[]> {
  const dirs = await fs.readdir(TEMPLATES_DIR);
  const out: TemplateInfo[] = [];
  for (const dir of dirs) {
    try {
      const info = JSON.parse(await fs.readFile(path.join(TEMPLATES_DIR, dir, 'template.json'), 'utf8'));
      out.push({ id: dir, ...info });
    } catch {
      /* not a template */
    }
  }
  return out.sort((a, b) => (a.id === 'blank' ? -1 : b.id === 'blank' ? 1 : a.name.localeCompare(b.name)));
}

async function initProject(
  name: string,
  mainFile: string,
  engine: Engine,
  owner: string | null,
  kind: ProjectKind = 'latex',
): Promise<ProjectMeta> {
  const now = new Date().toISOString();
  const meta: ProjectMeta = {
    id: newId(),
    name: name.trim() || (kind === 'vault' ? 'Untitled vault' : 'Untitled project'),
    mainFile,
    engine,
    ...(kind === 'vault' ? { kind } : {}),
    createdAt: now,
    updatedAt: now,
    ...(owner ? { owner, members: [], viewers: [] } : {}),
  };
  await fs.mkdir(filesRoot(meta.id), { recursive: true });
  await writeMeta(meta);
  return meta;
}

export async function createProject(name: string, templateId = 'blank', owner: string | null = null): Promise<ProjectMeta> {
  const templates = await listTemplates();
  const tpl = templates.find((t) => t.id === templateId);
  if (!tpl) throw new HttpError(400, 'Template does not exist');
  const meta = await initProject(name, tpl.mainFile, tpl.engine, owner, kindOf(tpl));
  await fs.cp(path.join(TEMPLATES_DIR, tpl.id, 'files'), filesRoot(meta.id), { recursive: true });
  return meta;
}

/** Creates a project from an already-extracted list of files (used by zip import). */
export async function createProjectFromFiles(
  name: string,
  files: { path: string; data: Buffer }[],
  owner: string | null = null,
  kind: ProjectKind = 'latex',
): Promise<ProjectMeta> {
  if (kind === 'vault') {
    // A vault has no main file; remember a note to open first.
    const notes = files.map((f) => f.path).filter((p) => /\.md$/i.test(p));
    const first = notes.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))[0] ?? 'Untitled.md';
    const meta = await initProject(name, first, 'pdflatex', owner, 'vault');
    await writeImported(meta.id, files);
    return meta;
  }
  const texFiles = files.filter((f) => f.path.toLowerCase().endsWith('.tex'));
  // Prefer a root-level file that contains \documentclass, then main.tex.
  const docClass = texFiles
    .filter((f) => /\\documentclass/.test(f.data.toString('utf8')))
    .sort((a, b) => a.path.split('/').length - b.path.split('/').length);
  const mainFile =
    docClass.find((f) => /(^|\/)main\.tex$/i.test(f.path))?.path ?? docClass[0]?.path ?? texFiles[0]?.path ?? 'main.tex';
  const usesFontspec = docClass.some((f) => /\\usepackage(\[[^\]]*\])?\{[^}]*fontspec/.test(f.data.toString('utf8')));
  const meta = await initProject(name, mainFile, usesFontspec ? 'xelatex' : 'pdflatex', owner);
  try {
    await writeImported(meta.id, files);
  } catch (err) {
    await fs.rm(projectDir(meta.id), { recursive: true, force: true }).catch(() => {});
    throw err;
  }
  return meta;
}

async function writeImported(id: string, files: { path: string; data: Buffer }[]): Promise<void> {
  for (const f of files) {
    const { abs } = resolveInProject(id, f.path);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, f.data);
  }
}

/** The copy belongs to whoever made it; the original's sharing list is not carried over. */
export async function duplicateProject(id: string, owner: string | null = null): Promise<ProjectMeta> {
  const src = await readMeta(id);
  const meta = await initProject(`${src.name} (copy)`, src.mainFile, src.engine, owner, kindOf(src));
  await fs.cp(filesRoot(id), filesRoot(meta.id), { recursive: true });
  return meta;
}

export async function updateProject(
  id: string,
  patch: Partial<Pick<ProjectMeta, 'name' | 'mainFile' | 'engine'>>,
): Promise<ProjectMeta> {
  return mutateMeta(id, (meta) => {
    if (patch.name !== undefined) {
      if (!patch.name.trim()) throw new HttpError(400, 'Project name cannot be empty');
      meta.name = patch.name.trim();
    }
    if (patch.engine !== undefined) {
      if (!ENGINES.includes(patch.engine)) throw new HttpError(400, 'Invalid compiler');
      meta.engine = patch.engine;
    }
    if (patch.mainFile !== undefined) {
      const { rel, abs } = resolveInProject(id, patch.mainFile);
      if (!rel.endsWith('.tex') || !existsSync(abs)) throw new HttpError(400, 'The main file must be a .tex file in the project');
      meta.mainFile = rel;
    }
    meta.updatedAt = new Date().toISOString();
  });
}

/** Links the project to a GitHub repository (or unlinks it with null), or records a sync. */
export async function setGithubLink(id: string, change: (link: GithubLink | undefined) => GithubLink | null): Promise<ProjectMeta> {
  return mutateMeta(id, (meta) => {
    const next = change(meta.github);
    if (next) meta.github = next;
    else delete meta.github;
  });
}

/** Gives an ownerless project an owner. Fails if someone claimed it first. */
export async function setOwner(id: string, owner: string): Promise<ProjectMeta> {
  return mutateMeta(id, (meta) => {
    if (meta.owner) throw new HttpError(400, 'This project already has an owner');
    meta.owner = owner;
    meta.members = (meta.members ?? []).filter((m) => m !== owner);
    meta.viewers = (meta.viewers ?? []).filter((m) => m !== owner);
  });
}

export interface Sharing {
  editors: string[];
  viewers: string[];
}

/**
 * Changes the sharing lists under the project lock: `change` gets the current lists and returns
 * the new ones. An email ends up in at most one list, and never the owner's.
 */
export async function updateSharing(id: string, change: (current: Sharing, meta: ProjectMeta) => Sharing): Promise<ProjectMeta> {
  return mutateMeta(id, (meta) => {
    const next = change({ editors: meta.members ?? [], viewers: meta.viewers ?? [] }, meta);
    meta.members = [...new Set(next.editors)].filter((m) => m !== meta.owner).sort();
    meta.viewers = [...new Set(next.viewers)].filter((m) => m !== meta.owner && !meta.members!.includes(m)).sort();
  });
}

/** Changes the teams a project is shared with, under the project lock. */
export async function updateTeamSharing(id: string, change: (current: TeamShare[], meta: ProjectMeta) => TeamShare[]): Promise<ProjectMeta> {
  return mutateMeta(id, (meta) => {
    const next = change(meta.teams ?? [], meta);
    const seen = new Set<string>();
    meta.teams = next.filter((t) => !seen.has(t.id) && seen.add(t.id));
    if (meta.teams.length === 0) delete meta.teams;
  });
}

/** Enables, disables, or rotates the read-only link-sharing secret token on a project. */
export async function updateShareLink(
  id: string,
  action: 'enable' | 'disable' | 'rotate',
  role?: 'editor' | 'viewer',
): Promise<ProjectMeta> {
  return mutateMeta(id, (meta) => {
    if (action === 'disable') {
      delete meta.shareToken;
      delete meta.shareRole;
      return;
    }
    if (action === 'rotate' || !meta.shareToken) {
      meta.shareToken = randomBytes(24).toString('base64url');
    }
    if (role === 'editor') meta.shareRole = 'editor';
    else if (role === 'viewer') delete meta.shareRole;
  });
}

/** Constant-time check that a supplied share token matches the project's active share link token. */
export function verifyShareToken(meta: ProjectMeta, token: unknown): boolean {
  if (typeof token !== 'string' || !token || typeof meta.shareToken !== 'string' || !meta.shareToken) return false;
  const given = Buffer.from(token, 'utf8');
  const expected = Buffer.from(meta.shareToken, 'utf8');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function deleteProject(id: string): Promise<void> {
  await readMeta(id);
  await fs.rm(projectDir(id), { recursive: true, force: true });
}

export async function listFiles(id: string): Promise<FileEntry[]> {
  const root = filesRoot(id);
  const out: FileEntry[] = [];
  async function walk(dir: string, prefix: string) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) {
        out.push({ path: rel, type: 'folder' });
        await walk(path.join(dir, e.name), rel);
      } else if (e.isFile()) {
        const st = await fs.stat(path.join(dir, e.name));
        out.push({ path: rel, type: 'file', size: st.size });
      }
    }
  }
  await walk(root, '');
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export async function createEntry(id: string, rel: string, type: 'file' | 'folder', content = ''): Promise<string> {
  const { rel: norm, abs } = resolveInProject(id, rel);
  if (existsSync(abs)) throw new HttpError(409, `"${norm}" already exists`);
  if (type === 'folder') {
    await fs.mkdir(abs, { recursive: true });
  } else {
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content);
  }
  await touchProject(id);
  return norm;
}

export async function writeFileData(id: string, rel: string, data: Buffer): Promise<string> {
  const { rel: norm, abs } = resolveInProject(id, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, data);
  await touchProject(id);
  return norm;
}

export async function renameEntry(
  id: string,
  from: string,
  to: string,
  onBeforeRename?: () => void,
): Promise<{ from: string; to: string }> {
  const src = resolveInProject(id, from);
  const dst = resolveInProject(id, to);
  if (!existsSync(src.abs)) throw new HttpError(404, `"${src.rel}" not found`);
  if (existsSync(dst.abs)) throw new HttpError(409, `"${dst.rel}" already exists`);
  if ((dst.rel + '/').startsWith(src.rel + '/')) throw new HttpError(400, 'Cannot move a folder into itself');
  await fs.mkdir(path.dirname(dst.abs), { recursive: true });
  onBeforeRename?.();
  await fs.rename(src.abs, dst.abs);
  await mutateMeta(id, (meta) => {
    // Keep the main file pointer valid when it (or its folder) is moved.
    if (meta.mainFile === src.rel || meta.mainFile.startsWith(src.rel + '/')) {
      meta.mainFile = dst.rel + meta.mainFile.slice(src.rel.length);
    }
    meta.updatedAt = new Date().toISOString();
  });
  return { from: src.rel, to: dst.rel };
}

export async function deleteEntry(id: string, rel: string): Promise<string> {
  const { rel: norm, abs } = resolveInProject(id, rel);
  if (!existsSync(abs)) throw new HttpError(404, `"${norm}" not found`);
  await fs.rm(abs, { recursive: true, force: true });
  await touchProject(id);
  return norm;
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

export interface ProjectSymbols {
  labels: string[];
  citations: string[];
  commands: string[];
  labelDetails: Record<string, LabelDetail>;
  citationDetails: Record<string, CitationDetail>;
  outline?: OutlineItem[];
  /** What the project's macros and environments do with their arguments, for the live linter. */
  defs: TexDefs;
}

const OUTLINE_LEVELS: Record<string, number> = {
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5,
  frametitle: 3,
};

function stripTexCommentsPreserveLines(text: string): string {
  const lines = text.split('\n');
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '\\') {
        i++;
        continue;
      }
      if (line[i] === '%') {
        lines[li] = line.slice(0, i);
        break;
      }
    }
  }
  return lines.join('\n');
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = text.indexOf('\n'); i !== -1 && i < index; i = text.indexOf('\n', i + 1)) line++;
  return line;
}

function labelContextSnippet(lines: string[], lineNo: number): string {
  const idx = lineNo - 1;
  const start = Math.max(0, idx - 3);
  const end = Math.min(lines.length, idx + 3);
  const picked = lines.slice(start, end).map((l) => l.trimEnd());
  while (picked.length && !picked[0].trim()) picked.shift();
  while (picked.length && !picked[picked.length - 1].trim()) picked.pop();
  const joined = picked.join('\n').trim();
  return joined.length > 320 ? joined.slice(0, 319) + '…' : joined;
}

function cleanBibValue(raw: string): string {
  let s = raw.trim();
  if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('"') && s.endsWith('"'))) s = s.slice(1, -1);
  return s.replace(/\{([^{}]*)\}/g, '$1').replace(/\s+/g, ' ').trim();
}

function parseBibFields(block: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const re = /\b([a-zA-Z]+)\s*=\s*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(block)) !== null) {
    const name = m[1].toLowerCase();
    let i = m.index + m[0].length;
    while (i < block.length && /\s/.test(block[i])) i++;
    if (i >= block.length) break;
    let val = '';
    if (block[i] === '{') {
      let depth = 0;
      const start = i;
      while (i < block.length) {
        if (block[i] === '{') depth++;
        else if (block[i] === '}') {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
        i++;
      }
      val = block.slice(start, i);
    } else if (block[i] === '"') {
      const start = i++;
      while (i < block.length) {
        if (block[i] === '"' && block[i - 1] !== '\\') {
          i++;
          break;
        }
        i++;
      }
      val = block.slice(start, i);
    } else {
      const start = i;
      while (i < block.length && block[i] !== ',' && block[i] !== '}' && block[i] !== '\n') i++;
      val = block.slice(start, i);
    }
    const cleaned = cleanBibValue(val);
    if (cleaned && !fields[name]) fields[name] = cleaned;
  }
  return fields;
}

function extractBibEntryBlock(text: string, openIdx: number, openCh: '{' | '(' = '{'): string {
  const limit = Math.min(text.length, openIdx + 4000);
  if (openCh === '{') {
    let depth = 0;
    for (let i = openIdx; i < text.length; i++) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}') {
        depth--;
        if (depth === 0) return text.slice(openIdx + 1, i);
      }
    }
    return text.slice(openIdx + 1, limit);
  }
  let parenDepth = 1;
  let braceDepth = 0;
  for (let i = openIdx + 1; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
      continue;
    }
    if (text[i] === '{') braceDepth++;
    else if (text[i] === '}') braceDepth = Math.max(0, braceDepth - 1);
    else if (braceDepth === 0) {
      if (text[i] === '(') parenDepth++;
      else if (text[i] === ')') {
        parenDepth--;
        if (parenDepth === 0) return text.slice(openIdx + 1, i);
      }
    }
  }
  return text.slice(openIdx + 1, limit);
}

/** Collects \label keys, bibliography keys, custom macros, hover details and project-wide outline. */
export async function collectSymbols(id: string): Promise<ProjectSymbols> {
  const files = (await listFiles(id)).filter((f) => f.type === 'file');
  const labels = new Set<string>();
  const citations = new Set<string>();
  const commands = new Set<string>();
  const labelDetails: Record<string, LabelDetail> = {};
  const citationDetails: Record<string, CitationDetail> = {};
  const texClean = new Map<string, string>();
  const rawDefs: RawDefs = { macros: [], envs: [] };
  for (const f of files) {
    const lower = f.path.toLowerCase();
    const isTex = lower.endsWith('.tex');
    // A .bbl (bibliography already built, e.g. from an Overleaf export) lists \bibitem keys like a .tex.
    const isTexLike = isTex || lower.endsWith('.sty') || lower.endsWith('.cls') || lower.endsWith('.bbl');
    if (!isTexLike && !lower.endsWith('.bib')) continue;
    if ((f.size ?? 0) > 5 * 1024 * 1024) continue;
    const text = await fs.readFile(path.join(filesRoot(id), f.path), 'utf8');
    if (isTexLike) {
      const clean = stripTexCommentsPreserveLines(text);
      if (isTex) texClean.set(f.path, clean);
      const lines = text.split(/\r?\n/);
      // \label{key}, and label=key in options (\begin{lstlisting}[label=lst:a], tcolorbox, ...).
      for (const m of clean.matchAll(/\\label\{([^}]+)\}|(?:^|[[,\s])label\s*=\s*\{?([^,\]}\s]+)/g)) {
        const key = m[1] ?? m[2];
        labels.add(key);
        if (!labelDetails[key] && m.index !== undefined) {
          const line = lineNumberAt(clean, m.index);
          labelDetails[key] = { file: f.path, line, context: labelContextSnippet(lines, line) };
        }
      }
      if (!lower.endsWith('.bbl')) {
        const defs = extractDefs(clean);
        rawDefs.macros.push(...defs.macros);
        rawDefs.envs.push(...defs.envs);
        for (const def of defs.macros) if (/^[a-zA-Z@]+$/.test(def.name)) commands.add(def.name);
      }
      for (const m of clean.matchAll(/\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}([^\n]*)/g)) {
        const key = m[1];
        citations.add(key);
        if (!citationDetails[key] && m.index !== undefined) {
          const line = lineNumberAt(clean, m.index);
          const inlineText = m[2].replace(/\s+/g, ' ').trim();
          citationDetails[key] = { file: f.path, line, ...(inlineText ? { title: inlineText.slice(0, 200) } : {}) };
        }
      }
      for (const m of clean.matchAll(
        /\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|DeclareMathOperator|NewDocumentCommand|RenewDocumentCommand|ProvideDocumentCommand|DeclareDocumentCommand|DeclarePairedDelimiterX?)\*?\{\\([a-zA-Z@]+)\}/g,
      )) {
        commands.add(m[1]);
      }
      for (const m of clean.matchAll(
        /\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|NewDocumentCommand|RenewDocumentCommand|ProvideDocumentCommand|DeclareDocumentCommand|def|gdef|edef|xdef|let)\*?\\([a-zA-Z@]+)/g,
      )) {
        commands.add(m[1]);
      }
    } else {
      for (const m of text.matchAll(/@(\w+)\s*([{(])\s*([^,\s]+)\s*,/g)) {
        const entryType = m[1].toLowerCase();
        if (entryType === 'string' || entryType === 'preamble' || entryType === 'comment') continue;
        const openCh = m[2] as '{' | '(';
        const key = m[3];
        citations.add(key);
        if (!citationDetails[key] && m.index !== undefined) {
          const openIdx = text.indexOf(openCh, m.index);
          const block = extractBibEntryBlock(text, openIdx, openCh);
          const fields = parseBibFields(block);
          const year = fields.year ?? fields.date?.match(/\b\d{4}\b/)?.[0];
          const venue = fields.journal ?? fields.booktitle ?? fields.publisher ?? fields.school;
          citationDetails[key] = {
            file: f.path,
            line: lineNumberAt(text, m.index),
            type: entryType,
            ...(fields.title ? { title: fields.title } : {}),
            ...(fields.author ? { author: fields.author } : {}),
            ...(year ? { year } : {}),
            ...(venue ? { venue } : {}),
          };
        }
      }
    }
  }

  const outline: OutlineItem[] = [];
  const meta = await readMeta(id).catch(() => null);
  if (meta && kindOf(meta) === 'latex' && texClean.has(meta.mainFile)) {
    const texSet = new Set(texClean.keys());
    const visited = new Set<string>();
    const outlineRe =
      /\\(?:(part|chapter|section|subsection|subsubsection|paragraph|frametitle)\*?\s*(?:\[[^\]]*\])?\{([^}]*)\}|(?:input|include|subfile)\s*\{([^}]+)\})/g;
    const walkOutline = (file: string) => {
      if (visited.has(file)) return;
      visited.add(file);
      const src = texClean.get(file);
      if (!src) return;
      const fromDir = path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file);
      let line = 1;
      let pos = 0;
      for (const m of src.matchAll(outlineRe)) {
        const idx = m.index ?? 0;
        for (; pos < idx; pos++) if (src.charCodeAt(pos) === 10) line++;
        if (m[1]) {
          outline.push({ file, line, level: OUTLINE_LEVELS[m[1]], title: m[2].trim() || '(empty)' });
        } else if (m[3]) {
          const target = m[3].trim().replace(/^\.\//, '');
          const candidates = target ? [target, ...(fromDir ? [path.posix.normalize(`${fromDir}/${target}`)] : [])] : [];
          let resolved: string | undefined;
          for (const b of candidates) {
            if (texSet.has(b)) {
              resolved = b;
              break;
            }
            if (texSet.has(`${b}.tex`)) {
              resolved = `${b}.tex`;
              break;
            }
          }
          if (resolved) walkOutline(resolved);
        }
      }
    };
    walkOutline(meta.mainFile);
  }

  return {
    labels: [...labels].sort(),
    citations: [...citations].sort(),
    commands: [...commands].sort(),
    labelDetails,
    citationDetails,
    ...(outline.length > 0 ? { outline } : {}),
    defs: analyzeDefs(rawDefs),
  };
}

export interface NoteLink {
  /** A [[wikilink]] target as written (without #heading or |alias), or a project path for a Markdown link. */
  target: string;
  /** 'path' when the target came from a [text](note.md) link and is already a project path. */
  by: 'wiki' | 'path';
  line: number;
  /** The line the link is on, for the backlinks panel. */
  text: string;
}

const WIKILINK = /!?\[\[([^\[\]\n|#]*)(?:#[^\[\]\n|]*)?(?:\|[^\[\]\n]*)?\]\]/g;
const MD_LINK = /!?\[[^\]\n]*\]\((?:<([^>\n]+\.md)>|([^)\s<>]+\.md))(?:\s+"[^"]*")?\)/gi;

/**
 * The links in every note of a vault, for backlinks. Read from disk after the open documents are
 * saved; only plain text matching, nothing is executed.
 */
export async function collectLinks(id: string): Promise<Record<string, NoteLink[]>> {
  const files = (await listFiles(id)).filter((f) => f.type === 'file' && /\.md$/i.test(f.path) && (f.size ?? 0) <= 2 * 1024 * 1024);
  const out: Record<string, NoteLink[]> = {};
  for (const f of files) {
    const text = await fs.readFile(path.join(filesRoot(id), f.path), 'utf8').catch(() => '');
    const dir = path.posix.dirname(f.path);
    const links: NoteLink[] = [];
    let fence: string | null = null;
    text.split(/\r?\n/).forEach((line, i) => {
      const fenceMark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (fenceMark && (!fence || fenceMark.startsWith(fence))) {
        fence = fence ? null : fenceMark;
        return;
      }
      if (fence) return;
      const plain = line.replace(/`[^`]*`/g, (m) => ' '.repeat(m.length));
      const snippet = line.trim().slice(0, 300);
      for (const m of plain.matchAll(WIKILINK)) {
        if (m[1].trim()) links.push({ target: m[1].trim(), by: 'wiki', line: i + 1, text: snippet });
      }
      for (const m of plain.matchAll(MD_LINK)) {
        const href = m[1] ?? m[2];
        if (/^[a-z][a-z0-9+.-]*:/i.test(href)) continue; // an external URL
        let target: string;
        try {
          target = path.posix.normalize(path.posix.join(dir === '.' ? '' : dir, decodeURIComponent(href)));
        } catch {
          continue;
        }
        if (!target.startsWith('..')) links.push({ target, by: 'path', line: i + 1, text: snippet });
      }
    });
    if (links.length) out[f.path] = links;
  }
  return out;
}

