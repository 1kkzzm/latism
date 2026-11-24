#!/usr/bin/env node
/**
 * MCP server (stdio) that lets an AI agent on your computer read and edit Latism projects and vaults
 * on the server directly, with your own permissions.
 *
 * Sign-in: the site puts Cloudflare Access in front of /api. After `cloudflared access login <url>/api`
 * once, `cloudflared access token` hands out the stored token, which is sent as the `cf-access-token`
 * header; Cloudflare then passes the signed-in email on to Latism. A server on this computer with
 * sign-in off needs no token.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const BASE = (process.env.LATISM_URL || 'https://latism.1kkzzm.com').replace(/\/+$/, '');
const API = `${BASE}/api`;
const LOCAL = /^(localhost|127(\.\d+){3}|\[::1\])$/i.test(new URL(BASE).hostname);
/** The server's JSON body limit. */
const MAX_TEXT_BYTES = 5 * 1024 * 1024;

const LOGIN = LOCAL
  ? `${BASE} asks for sign-in. A server on this computer only works with sign-in off (no ACCESS_TEAM_DOMAIN / ACCESS_AUD).`
  : `Not signed in to Latism. Run this once in a terminal, sign in in the browser, then try again:\n` +
    `  cloudflared access login ${API}\n` +
    `(Install cloudflared first if needed: winget install Cloudflare.cloudflared)`;

/** An error whose message is meant for the agent as is. */
class ApiError extends Error {
  constructor(message: string, readonly status = 0) {
    super(message);
  }
}

// ------------------------------------------------------------ HTTP

/** undefined: not looked up yet. */
let token: string | null | undefined;

/** The stored Cloudflare Access token for the API, or null. Never logged or returned to the agent. */
async function accessToken(refresh: boolean): Promise<string | null> {
  if (LOCAL) return null;
  if (token !== undefined && !refresh) return token;
  token = null; // cloudflared missing, or no stored token for this app
  // Right after installing, apps started earlier do not have cloudflared on their PATH yet.
  const candidates = ['cloudflared'];
  if (process.platform === 'win32') {
    candidates.push(
      `${process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'}\\cloudflared\\cloudflared.exe`,
      `${process.env.ProgramFiles ?? 'C:\\Program Files'}\\cloudflared\\cloudflared.exe`,
    );
  }
  for (const exe of candidates) {
    try {
      const { stdout } = await promisify(execFile)(exe, ['access', 'token', `-app=${API}`], {
        timeout: 15_000,
        windowsHide: true,
      });
      const value = stdout.trim();
      token = /^[\w-]+\.[\w-]+\.[\w-]+$/.test(value) ? value : null;
      break;
    } catch {
      /* not here: try the next place */
    }
  }
  return token;
}

async function call(method: string, route: string, body?: unknown): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const auth = await accessToken(attempt > 0);
    const headers: Record<string, string> = {};
    if (auth) headers['cf-access-token'] = auth;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res: Response;
    try {
      res = await fetch(API + route, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual', // Cloudflare answers a missing or expired token with a redirect to its sign-in page
      });
    } catch (err) {
      const cause = (err as { cause?: { message?: string } }).cause?.message ?? (err as Error).message;
      throw new ApiError(`Cannot reach Latism at ${BASE}: ${cause}`);
    }
    const json = res.headers.get('content-type')?.includes('application/json') ?? false;
    const signedOut = (res.status >= 300 && res.status < 400) || res.status === 401 || (res.status === 403 && !json);
    if (!signedOut) {
      if (res.ok) return res;
      const message = json ? ((await res.json()) as { error?: string }).error : undefined;
      throw new ApiError(message || `Latism answered HTTP ${res.status}`, res.status);
    }
    // The cached token may have just expired: ask cloudflared once more before giving up.
    if (LOCAL || attempt > 0) throw new ApiError(LOGIN, res.status);
  }
}

const getJson = async <T>(route: string): Promise<T> => (await call('GET', route)).json() as Promise<T>;
const sendJson = async <T>(method: string, route: string, body: unknown): Promise<T> =>
  (await call(method, route, body)).json() as Promise<T>;

// ------------------------------------------------------------ helpers

interface Project {
  id: string;
  name: string;
  kind?: 'latex' | 'vault';
  role: string;
  mainFile: string;
}
interface FileEntry {
  path: string;
  type: 'file' | 'folder';
  size?: number;
}
interface CompileEntry {
  level: 'error' | 'warning' | 'typesetting';
  message: string;
  file: string | null;
  line: number | null;
}
interface CompileResult {
  status: 'success' | 'error' | 'timeout' | 'failure';
  pdf: boolean;
  durationMs: number;
  entries: CompileEntry[];
  log: string;
  output: string;
  engine: string;
  mainFile: string;
}

const kind = (p: { kind?: string }) => (p.kind === 'vault' ? 'vault' : 'latex');

/** A project by id or exact name, among the ones you can open. */
async function findProject(ref: string): Promise<Project> {
  const wanted = ref.trim();
  const list = await getJson<Project[]>('/projects');
  const byId = list.find((p) => p.id === wanted);
  if (byId) return byId;
  const named = list.filter((p) => p.name === wanted);
  if (named.length === 1) return named[0];
  if (named.length > 1) {
    throw new ApiError(`Several projects are named "${wanted}" (${named.map((p) => p.id).join(', ')}). Pass the id instead.`);
  }
  throw new ApiError(`No project with the id or name "${wanted}". Call list_projects to see them.`);
}

/** Project-relative path as the server expects it ("chapters/intro.tex"). */
const clean = (p: string) => p.trim().replace(/\\/g, '/').replace(/^\/+/, '');
const encodePath = (p: string) => clean(p).split('/').map(encodeURIComponent).join('/');
const editorUrl = (p: Project) => `${BASE}/#/${kind(p) === 'vault' ? 'vault' : 'project'}/${p.id}`;

function size(bytes = 0): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

/** Runs a tool and turns failures into a short error message for the agent. */
async function run(fn: () => Promise<string>): Promise<ToolResult> {
  try {
    return { content: [{ type: 'text', text: await fn() }] };
  } catch (err) {
    const text = err instanceof ApiError ? err.message : `Unexpected error: ${(err as Error).message ?? err}`;
    return { content: [{ type: 'text', text }], isError: true };
  }
}

// ------------------------------------------------------------ tools

const server = new McpServer({ name: 'latism', version: '0.1.0' });

const project = z.string().describe('Project or vault id, or its exact name');
const filePath = z.string().describe('Path inside the project, e.g. "main.tex" or "chapters/intro.tex"');

server.registerTool(
  'list_projects',
  {
    description: 'List the Latism LaTeX projects and Markdown vaults you can open, with their id, kind and your role.',
    inputSchema: {},
  },
  () =>
    run(async () => {
      const list = await getJson<Project[]>('/projects');
      if (!list.length) return 'No projects yet.';
      return list.map((p) => `${p.name} | id ${p.id} | ${kind(p)} | ${p.role}`).join('\n');
    }),
);

server.registerTool(
  'list_files',
  {
    description: 'List the files and folders of a project or vault (folders end with "/").',
    inputSchema: { project },
  },
  ({ project }) =>
    run(async () => {
      const p = await findProject(project);
      const files = await getJson<FileEntry[]>(`/projects/${p.id}/files`);
      const head =
        `${p.name} (${kind(p)}, role ${p.role}${kind(p) === 'latex' ? `, main file ${p.mainFile}` : ''})` +
        (p.role === 'viewer' ? ' - read only' : '');
      const lines = files.map((f) => (f.type === 'folder' ? `${f.path}/` : `${f.path}  ${size(f.size)}`));
      return [head, ...(lines.length ? lines : ['(empty)'])].join('\n');
    }),
);

server.registerTool(
  'read_file',
  {
    description: 'Read a text file from a project or vault, including edits people are making right now.',
    inputSchema: { project, path: filePath },
  },
  ({ project, path }) =>
    run(async () => {
      const p = await findProject(project);
      const res = await call('GET', `/projects/${p.id}/raw/${encodePath(path)}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        if (!text.includes('\0')) return text;
      } catch {
        /* not UTF-8 */
      }
      return `${clean(path)} is a binary file (${size(bytes.length)}); only text files can be read.`;
    }),
);

server.registerTool(
  'write_file',
  {
    description:
      'Write the whole content of a text file. An existing file is updated as a live edit (anyone with it open ' +
      'sees the change); a missing file is created, with its folders. Read the file first and send it back complete.',
    inputSchema: { project, path: filePath, content: z.string().describe('The complete new content of the file') },
  },
  ({ project, path, content }) =>
    run(async () => {
      if (Buffer.byteLength(content) > MAX_TEXT_BYTES) throw new ApiError('That content is too large (at most 5 MB).');
      const p = await findProject(project);
      try {
        const { path: rel, changed } = await sendJson<{ path: string; changed: boolean }>('PUT', `/projects/${p.id}/text`, {
          path: clean(path),
          content,
        });
        return changed ? `Updated ${rel}.` : `${rel} already had this content; nothing changed.`;
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 404)) throw err;
      }
      const { path: rel } = await sendJson<{ path: string }>('POST', `/projects/${p.id}/files`, {
        path: clean(path),
        type: 'file',
        content,
      });
      return `Created ${rel}.`;
    }),
);

server.registerTool(
  'create_folder',
  {
    description: 'Create a folder (and any missing parent folders) in a project or vault.',
    inputSchema: { project, path: filePath },
  },
  ({ project, path }) =>
    run(async () => {
      const p = await findProject(project);
      const { path: rel } = await sendJson<{ path: string }>('POST', `/projects/${p.id}/files`, { path: clean(path), type: 'folder' });
      return `Created folder ${rel}/.`;
    }),
);

server.registerTool(
  'rename',
  {
    description: 'Rename or move a file or folder. In a vault, links to the moved notes are updated.',
    inputSchema: {
      project,
      from: z.string().describe('Current path'),
      to: z.string().describe('New path, e.g. "chapters/old.tex" -> "archive/old.tex"'),
    },
  },
  ({ project, from, to }) =>
    run(async () => {
      const p = await findProject(project);
      const r = await sendJson<{ from: string; to: string; relinked: number }>('POST', `/projects/${p.id}/rename`, {
        from: clean(from),
        to: clean(to),
      });
      return `Moved ${r.from} to ${r.to}.` + (r.relinked ? ` Updated links in ${r.relinked} note(s).` : '');
    }),
);

server.registerTool(
  'delete_file',
  {
    description: 'Delete a file, or a folder with everything in it, from a project or vault. This cannot be undone.',
    inputSchema: { project, path: filePath },
  },
  ({ project, path }) =>
    run(async () => {
      const p = await findProject(project);
      await call('DELETE', `/projects/${p.id}/files?path=${encodeURIComponent(clean(path))}`);
      return `Deleted ${clean(path)}.`;
    }),
);

const MAX_ENTRIES = 30;
const STATUS: Record<CompileResult['status'], string> = {
  success: 'success',
  error: 'finished with errors',
  timeout: 'timed out',
  failure: 'failed, no PDF',
};

server.registerTool(
  'compile',
  {
    description: 'Compile a LaTeX project and report the errors and warnings from the log (with file and line).',
    inputSchema: { project },
  },
  ({ project }) =>
    run(async () => {
      const p = await findProject(project);
      if (kind(p) === 'vault') throw new ApiError(`${p.name} is a vault of Markdown notes; only LaTeX projects compile.`);
      const r = await sendJson<CompileResult>('POST', `/projects/${p.id}/compile`, {});
      const out = [`${p.name}: ${STATUS[r.status] ?? r.status} in ${(r.durationMs / 1000).toFixed(1)} s (${r.engine}, ${r.mainFile}).`];
      out.push(
        r.pdf
          ? `PDF: ${API}/projects/${p.id}/output.pdf (open it signed in to Latism, or in the editor: ${editorUrl(p)})`
          : 'No PDF was produced.',
      );
      const where = (e: CompileEntry) => (e.file ? `${e.file}${e.line ? `:${e.line}` : ''}: ` : '');
      for (const level of ['error', 'warning'] as const) {
        const list = r.entries.filter((e) => e.level === level);
        if (!list.length) continue;
        out.push(`${level === 'error' ? 'Errors' : 'Warnings'} (${list.length}):`);
        for (const e of list.slice(0, MAX_ENTRIES)) out.push(`  ${where(e)}${e.message}`);
        if (list.length > MAX_ENTRIES) out.push(`  ... and ${list.length - MAX_ENTRIES} more`);
      }
      const boxes = r.entries.filter((e) => e.level === 'typesetting').length;
      if (boxes) out.push(`${boxes} typesetting warning(s) (overfull / underfull boxes) not listed.`);
      // Without any parsed entry, the end of the console output is the only clue (e.g. TeX not installed).
      if (r.status !== 'success' && !r.entries.some((e) => e.level === 'error')) {
        const tail = (r.output || r.log).trim().split(/\r?\n/).slice(-15).join('\n');
        if (tail) out.push('Last lines of the output:', tail);
      }
      return out.join('\n');
    }),
);

await server.connect(new StdioServerTransport());
