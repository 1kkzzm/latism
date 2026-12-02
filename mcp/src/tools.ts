/**
 * The Latism tools for MCP: create projects and vaults; list, read, write, upload, create, rename, delete and compile files of
 * the projects and vaults a user can open. Shared by the stdio server (index.ts, runs on the user's computer) and
 * the remote server built into Latism (server/src/mcp.ts); each supplies how to call the API as that user.
 */
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

/** The server's JSON body limit. */
const MAX_TEXT_BYTES = 5 * 1024 * 1024;
/** The server's upload limit. */
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export interface LatismApi {
  /**
   * Calls the Latism API as the user ("/projects/..."). The body is sent as JSON, or as multipart when it
   * is a FormData. Resolves only for 2xx answers; otherwise throws an ApiError with the server's message.
   */
  call(method: string, route: string, body?: unknown): Promise<Response>;
  /** The site's address, for links, e.g. "https://latism.example.com". */
  site: string;
  /** Reads a file on the agent's computer, for upload_file; only the stdio server has one. */
  readLocalFile?(path: string): Promise<Uint8Array>;
  /** Called with the model name the agent gives (see `agent` below), before the tool runs. */
  agent?(model: string): void;
  /** Called when a tool call has finished (whether it worked or not). */
  toolDone?(): void;
}

/** An error whose message is meant for the agent as is. */
export class ApiError extends Error {
  constructor(message: string, readonly status = 0) {
    super(message);
  }
}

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

/** Project-relative path as the server expects it ("chapters/intro.tex"). */
const clean = (p: string) => p.trim().replace(/\\/g, '/').replace(/^\/+/, '');
const encodePath = (p: string) => clean(p).split('/').map(encodeURIComponent).join('/');
const editorUrl = (site: string, p: Project) => `${site}/${kind(p) === 'vault' ? 'vault' : 'project'}/${p.id}`;

function size(bytes = 0): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// Addresses a download must not reach: when the remote MCP server downloads a URL it runs on the Latism server,
// so a URL must not be a way into that machine (its own API, the cloud metadata service) or its network.
const PRIVATE = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
] as const) PRIVATE.addSubnet(net, bits, 'ipv4');
// IPv4-mapped IPv6 addresses (::ffff:127.0.0.1) are checked against the IPv4 rules by BlockList itself.
for (const [net, bits] of [
  ['::', 127], ['64:ff9b::', 96], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
] as const) PRIVATE.addSubnet(net, bits, 'ipv6');

function checkAddress(address: string, family: number | string): void {
  if (PRIVATE.check(address, family === 6 || family === 'IPv6' ? 'ipv6' : 'ipv4')) {
    throw new ApiError(`Refusing to download from a private address (${address}). Use a public URL.`);
  }
}

/** DNS lookup that refuses private addresses, checked when connecting so a name cannot change in between. */
const publicLookup = ((hostname: string, options: dns.LookupOptions, callback: (...args: unknown[]) => void) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    try {
      for (const a of addresses) checkAddress(a.address, a.family);
    } catch (e) {
      return callback(e);
    }
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
}) as never;

const tooLarge = () => new ApiError(`That file is too large (at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MB).`);

/** Downloads a public http(s) URL, following a few redirects. */
async function download(raw: string, redirects = 5): Promise<Buffer> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ApiError(`Not a valid URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ApiError('Only http and https URLs can be downloaded.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) checkAddress(host, isIP(host)); // no lookup happens for an address
  const get = url.protocol === 'https:' ? https.get : http.get;
  return new Promise<Buffer>((resolve, reject) => {
    const req = get(url, { lookup: publicLookup, headers: { 'user-agent': 'Latism', accept: '*/*' }, timeout: 30_000 }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (!redirects) return reject(new ApiError('Too many redirects.'));
        return resolve(download(new URL(res.headers.location, url).href, redirects - 1));
      }
      if (status !== 200) {
        res.resume();
        return reject(new ApiError(`${url.host} answered HTTP ${status}.`));
      }
      if (Number(res.headers['content-length'] ?? 0) > MAX_UPLOAD_BYTES) {
        res.destroy();
        return reject(tooLarge());
      }
      const chunks: Buffer[] = [];
      let total = 0;
      res.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_UPLOAD_BYTES) {
          res.destroy();
          reject(tooLarge());
        } else chunks.push(chunk);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new ApiError('The download timed out.')));
    req.on('error', (err) => reject(err instanceof ApiError ? err : new ApiError(`Could not download ${url.href}: ${err.message}`)));
  });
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

/** Registers the Latism tools on an MCP server, calling the API through `api`. */
export function registerTools(server: McpServer, api: LatismApi): void {
  const getJson = async <T>(route: string): Promise<T> => (await api.call('GET', route)).json() as Promise<T>;
  const sendJson = async <T>(method: string, route: string, body: unknown): Promise<T> =>
    (await api.call(method, route, body)).json() as Promise<T>;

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

  // Every tool also takes `agent`: MCP does not say which model is calling, so the agent tells us,
  // and the people in the project see it next to what the agent is doing.
  const agentField = z
    .string()
    .max(80)
    .optional()
    .describe('Your model name, e.g. "Claude Opus 5.5". Shown to the people in the project next to what you are doing.');
  type ToolConfig = { description: string; inputSchema: Record<string, z.ZodType> };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const register = (name: string, config: ToolConfig, cb: (args: any) => Promise<ToolResult>) =>
    server.registerTool(name, { ...config, inputSchema: { ...config.inputSchema, agent: agentField } }, ((args: { agent?: string }) => {
      const model = typeof args?.agent === 'string' ? args.agent.trim() : '';
      if (model) api.agent?.(model);
      return cb(args).finally(() => api.toolDone?.());
    }) as never);

  const project = z.string().describe('Project or vault id, or its exact name');
  const filePath = z.string().describe('Path inside the project, e.g. "main.tex" or "chapters/intro.tex"');

  register(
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

  register(
    'create_project',
    {
      description:
        'Create a Markdown vault or a LaTeX project, owned by you. A vault starts with one empty Untitled.md note; a LaTeX ' +
        'project starts from a template: "blank" (one main.tex), "report" (thesis with chapters and bibliography) ' +
        'or "slide" (Beamer presentation). Returns its id for the other tools.',
      inputSchema: {
        name: z.string().min(1).max(120).describe('Name of the new vault or project'),
        kind: z.enum(['vault', 'latex']).describe('"vault" for Markdown notes, "latex" for a LaTeX project'),
        template: z.enum(['blank', 'report', 'slide']).optional().describe('LaTeX template (default "blank"); ignored for a vault'),
      },
    },
    ({ name, kind: k, template }) =>
      run(async () => {
        const p = await sendJson<Project>('POST', '/projects', {
          name: name.trim(),
          template: k === 'vault' ? 'vault' : (template ?? 'blank'),
        });
        return `Created the ${kind(p) === 'vault' ? 'vault' : 'LaTeX project'} "${p.name}" (id ${p.id}). Open it: ${editorUrl(api.site, p)}`;
      }),
  );

  register(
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

  register(
    'read_file',
    {
      description: 'Read a text file from a project or vault, including edits people are making right now.',
      inputSchema: { project, path: filePath },
    },
    ({ project, path }) =>
      run(async () => {
        const p = await findProject(project);
        const res = await api.call('GET', `/projects/${p.id}/raw/${encodePath(path)}`);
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

  register(
    'write_file',
    {
      description:
        'Write the whole content of a text file. An existing file is updated as a live edit (anyone with it open ' +
        'sees the change); a missing file is created, with its folders. Read the file first and send it back complete. ' +
        'To change part of an existing file, edit_file is quicker.',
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

  register(
    'edit_file',
    {
      description:
        'Change part of a text file: replace one exact piece of it (old_string) with new text (new_string), as a live ' +
        'edit (anyone with it open sees the change, and their own edits are kept). old_string must match the file ' +
        'exactly, spaces and line breaks included, and appear once: include a few surrounding lines to make it unique, ' +
        'or set replace_all to change every copy. Read the file first. Use write_file to create a file or rewrite all of it.',
      inputSchema: {
        project,
        path: filePath,
        old_string: z.string().min(1).describe('The exact text to replace, as it is in the file now'),
        new_string: z.string().describe('The text to put in its place (empty to delete it)'),
        replace_all: z.boolean().optional().describe('Replace every copy of old_string instead of exactly one'),
      },
    },
    ({ project, path, old_string, new_string, replace_all }) =>
      run(async () => {
        const p = await findProject(project);
        const { path: rel, replaced, line } = await sendJson<{ path: string; replaced: number; line: number }>(
          'PATCH',
          `/projects/${p.id}/text`,
          { path: clean(path), old_string, new_string, replace_all: replace_all === true },
        );
        return replaced > 1 ? `Edited ${rel}: replaced ${replaced} copies (first at line ${line}).` : `Edited ${rel} at line ${line}.`;
      }),
  );

  const local = !!api.readLocalFile;
  register(
    'upload_file',
    {
      description:
        'Upload an image or another binary file (PNG, JPG, SVG, PDF, ...) into a project or vault, from a public URL' +
        (local ? ', a file on this computer' : '') +
        ' or base64 content; give at most one of them. A file already at that path is replaced. For text files use write_file. ' +
        'For a file on your computer (or in your sandbox) that you cannot give as a URL, give none of them: you get a ' +
        'one-time upload link and a curl command to run in your shell, which sends the file straight to Latism.',
      inputSchema: {
        project,
        path: z.string().describe('Where to put it, with its name, e.g. "images/figure1.png"'),
        url: z.string().optional().describe('A public http(s) address to download the file from'),
        ...(local ? { local_path: z.string().optional().describe('Path of the file on this computer') } : {}),
        content_base64: z.string().optional().describe('The file content in base64 (for small files; a data: URL works too)'),
      },
    },
    ({ project, path, url, local_path, content_base64 }) =>
      run(async () => {
        const sources = [url, local_path, content_base64].filter((s) => typeof s === 'string' && s.trim()).length;
        if (sources > 1) throw new ApiError(`Give only one of url${local ? ', local_path' : ''} or content_base64.`);
        const rel = clean(path);
        const name = rel.split('/').pop() ?? '';
        if (!name) throw new ApiError('path must end with a file name, e.g. "images/figure1.png".');
        const p = await findProject(project);
        if (sources === 0) {
          const link = await sendJson<{ url: string; path: string; expiresInMinutes: number }>('POST', `/projects/${p.id}/upload-link`, {
            path: rel,
          });
          const use = kind(p) === 'vault' ? `![[${link.path.split('/').pop()}]]` : `\\includegraphics{${link.path}}`;
          return [
            `Upload link for ${link.path} in "${p.name}" (works once, for ${link.expiresInMinutes} minutes).`,
            'Run this in a shell on the machine that has the file, with its real path:',
            `curl -fsS -T "<file>" "${link.url}"`,
            '(In Windows PowerShell write curl.exe instead of curl.)',
            `It prints the saved path when done. Then use it with ${use}.`,
          ].join('\n');
        }
        let data: Uint8Array;
        if (url) data = await download(url.trim());
        else if (local_path) {
          data = await api.readLocalFile!(local_path.trim()).catch((err: Error) => {
            throw new ApiError(`Cannot read ${local_path}: ${err.message}`);
          });
        } else data = Buffer.from(content_base64!.replace(/^data:[^,]*,/, ''), 'base64');
        if (!data.length) throw new ApiError('That file is empty.');
        if (data.length > MAX_UPLOAD_BYTES) throw tooLarge();
        const form = new FormData();
        form.append('dir', rel.slice(0, -name.length).replace(/\/$/, ''));
        form.append('files', new Blob([new Uint8Array(data)]), name);
        const { paths } = (await (await api.call('POST', `/projects/${p.id}/upload`, form)).json()) as { paths: string[] };
        const saved = paths[0] ?? rel;
        const use = kind(p) === 'vault' ? `![[${saved.split('/').pop()}]]` : `\\includegraphics{${saved}}`;
        return `Uploaded ${saved} (${size(data.length)}).` + (/\.(png|jpe?g|gif|svg|webp|pdf)$/i.test(saved) ? ` Use it with ${use}.` : '');
      }),
  );

  register(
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

  register(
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

  register(
    'delete_file',
    {
      description: 'Delete a file, or a folder with everything in it, from a project or vault. This cannot be undone.',
      inputSchema: { project, path: filePath },
    },
    ({ project, path }) =>
      run(async () => {
        const p = await findProject(project);
        await api.call('DELETE', `/projects/${p.id}/files?path=${encodeURIComponent(clean(path))}`);
        return `Deleted ${clean(path)}.`;
      }),
  );

  register(
    'search',
    {
      description:
        'Search the text of every file in a project or vault, ignoring case and accents. Returns the matching ' +
        'files by name, then each matching line as path:line. Use it to find notes or passages before reading them.',
      inputSchema: {
        project,
        query: z.string().describe('Text to find, e.g. "gradient descent"'),
        limit: z.number().int().min(1).max(200).optional().describe('Most lines to return (default 50)'),
      },
    },
    ({ project, query, limit }) =>
      run(async () => {
        const p = await findProject(project);
        const q = new URLSearchParams({ q: query, limit: String(limit ?? 50) });
        const r = await getJson<{ files: string[]; matches: { path: string; line: number; text: string }[]; more: boolean }>(
          `/projects/${p.id}/search?${q}`,
        );
        if (!r.files.length && !r.matches.length) return `Nothing in ${p.name} matches "${query}".`;
        const out: string[] = [];
        if (r.files.length) out.push(`Files named like "${query}":`, ...r.files.map((f) => `  ${f}`));
        if (r.matches.length) {
          out.push(`Lines (${r.matches.length}${r.more ? '+' : ''}):`, ...r.matches.map((m) => `  ${m.path}:${m.line}: ${m.text}`));
        }
        if (r.more) out.push('More lines match: search for something narrower, or raise limit.');
        return out.join('\n');
      }),
  );

  register(
    'backlinks',
    {
      description:
        'List the notes in a vault that link to a note ([[wikilinks]] and Markdown links), with the line of each link.',
      inputSchema: { project, note: z.string().describe('The note, by path ("ideas/Plan.md") or by name as in [[Plan]]') },
    },
    ({ project, note }) =>
      run(async () => {
        const p = await findProject(project);
        if (kind(p) !== 'vault') throw new ApiError(`${p.name} is a LaTeX project; backlinks are for vaults.`);
        const r = await getJson<{ note: string; links: { source: string; line: number; text: string }[] }>(
          `/projects/${p.id}/backlinks?${new URLSearchParams({ note })}`,
        );
        if (!r.links.length) return `No note links to ${r.note}.`;
        const sources = new Set(r.links.map((l) => l.source)).size;
        return [`${sources} note(s) link to ${r.note}:`, ...r.links.map((l) => `  ${l.source}:${l.line}: ${l.text}`)].join('\n');
      }),
  );

  const ENGINES = { pdflatex: 'pdfLaTeX', xelatex: 'XeLaTeX', lualatex: 'LuaLaTeX' } as const;

  register(
    'set_compiler',
    {
      description:
        'Choose how a LaTeX project compiles: the TeX engine (pdflatex; xelatex or lualatex for system fonts and ' +
        'Unicode via fontspec), and optionally the main .tex file. Compile afterwards to see the result.',
      inputSchema: {
        project,
        compiler: z.enum(['pdflatex', 'xelatex', 'lualatex']).describe('The TeX engine'),
        main_file: z.string().optional().describe('The .tex file to compile, e.g. "thesis.tex" (unchanged if left out)'),
      },
    },
    ({ project, compiler, main_file }) =>
      run(async () => {
        const p = await findProject(project);
        if (kind(p) === 'vault') throw new ApiError(`${p.name} is a vault of Markdown notes; there is no compiler to set.`);
        const r = await sendJson<{ engine: keyof typeof ENGINES; mainFile: string }>('PATCH', `/projects/${p.id}`, {
          engine: compiler,
          ...(main_file ? { mainFile: clean(main_file) } : {}),
        });
        return `${p.name} now compiles ${r.mainFile} with ${ENGINES[r.engine] ?? r.engine}.`;
      }),
  );

  const MAX_ENTRIES = 30;
  const STATUS: Record<CompileResult['status'], string> = {
    success: 'success',
    error: 'finished with errors',
    timeout: 'timed out',
    failure: 'failed, no PDF',
  };

  register(
    'compile',
    {
      description: 'Compile a LaTeX project (or a specific .tex file in it) and report the errors and warnings from the log (with file and line).',
      inputSchema: {
        project,
        file: z.string().optional().describe('Optional .tex file path to compile (defaults to the project main file)'),
      },
    },
    ({ project, file }) =>
      run(async () => {
        const p = await findProject(project);
        if (kind(p) === 'vault') throw new ApiError(`${p.name} is a vault of Markdown notes; only LaTeX projects compile.`);
        const target = file ? clean(file) : undefined;
        const r = await sendJson<CompileResult>('POST', `/projects/${p.id}/compile`, target ? { file: target } : {});
        const pdfQuery = r.mainFile && r.mainFile !== p.mainFile ? `?file=${encodeURIComponent(r.mainFile)}` : '';
        const out = [`${p.name}: ${STATUS[r.status] ?? r.status} in ${(r.durationMs / 1000).toFixed(1)} s (${r.engine}, ${r.mainFile}).`];
        out.push(
          r.pdf
            ? `PDF: ${api.site}/api/projects/${p.id}/output.pdf${pdfQuery} (open it signed in to Latism, or in the editor: ${editorUrl(api.site, p)})`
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
}
