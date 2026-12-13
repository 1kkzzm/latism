/**
 * The remote MCP server (POST /mcp, Streamable HTTP): the same tools as the stdio server in mcp/, for
 * clients that connect by URL, such as a Claude custom connector. People sign in through OAuth
 * (oauth.ts); every tool then calls this server's own API as that person, so the usual permission
 * checks apply exactly as in the browser.
 *
 * What an agent does in a project (reading, editing, compiling ...) is shown live to the people who
 * have that project open, with the app and the model the agent names.
 */
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ApiError, registerTools } from '../../mcp/src/tools.js';
import { internalHeaders, roleFor, type Identity } from './auth.js';
import { HOST, PORT } from './config.js';
import { reportAgent, type AgentDone } from './events.js';
import { identityForToken, siteOrigin } from './oauth.js';
import { getProject, isProjectId } from './projects.js';

/** This server's own API, reached directly rather than through the tunnel. */
const API = `http://${HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : HOST}:${PORT}/api`;

/** The model each agent last named; agents do not always repeat it. */
const models = new Map<string, string>();

/** What each agent did last in each project ("<agent>/<project>"). */
const lastDone = new Map<string, AgentDone>();

/** Share links each agent has opened (project id -> token), since every MCP request stands alone. */
const shareLinksByAgent = new Map<string, Map<string, string>>();
const ENGINE_NAMES: Record<string, string> = { pdflatex: 'pdfLaTeX', xelatex: 'XeLaTeX', lualatex: 'LuaLaTeX' };

interface Agent {
  id: string;
  client: string;
  user: Identity;
}

/** What an API call means, for the people watching the project. */
function activity(method: string, route: string, body: unknown): { projectId: string; action: string; path: string | null } | null {
  const m = /^\/projects\/([a-z0-9]{12})(\/[^?]*)?(\?.*)?$/.exec(route);
  if (!m) return null;
  const [, projectId, rest = '', query = ''] = m;
  const b = (body ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, 300) : null);
  const decode = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  if (method === 'GET' && rest.startsWith('/raw/')) return { projectId, action: 'reading', path: decode(rest.slice(5)) };
  if (method === 'GET' && rest === '/files') return { projectId, action: 'looking through the files', path: null };
  if ((method === 'PUT' || method === 'PATCH') && rest === '/text') return { projectId, action: 'editing', path: str(b.path) };
  if (method === 'POST' && rest === '/upload' && body instanceof FormData) {
    const file = body.get('files');
    const name = file instanceof File ? file.name : '';
    const dir = String(body.get('dir') ?? '');
    return { projectId, action: 'uploading', path: (dir ? `${dir}/${name}` : name).slice(0, 300) || null };
  }
  if (method === 'POST' && rest === '/files') return { projectId, action: b.type === 'folder' ? 'creating the folder' : 'creating', path: str(b.path) };
  if (method === 'POST' && rest === '/rename') return { projectId, action: 'moving', path: str(b.to) };
  if (method === 'DELETE' && rest === '/files') return { projectId, action: 'deleting', path: str(new URLSearchParams(query.slice(1)).get('path')) };
  if (method === 'POST' && rest === '/compile') return { projectId, action: 'compiling', path: null };
  if (method === 'POST' && rest === '/download-link') {
    return { projectId, action: b.what === 'pdf' ? 'downloading the PDF' : b.what === 'zip' ? 'downloading the project' : 'downloading', path: b.what === 'file' ? str(b.path) : null };
  }
  if (method === 'POST' && rest === '/duplicate') return { projectId, action: 'copying the project', path: null };
  if (method === 'POST' && rest === '/export-latex') return { projectId, action: 'exporting to LaTeX', path: str(b.note) || null };
  if (method === 'POST' && rest === '/snapshots') return { projectId, action: 'saving a version', path: null };
  if (method === 'POST' && rest.endsWith('/restore')) return { projectId, action: 'restoring a version', path: str(b.path) };
  if ((method === 'POST' || method === 'DELETE') && rest === '/members') return { projectId, action: 'changing who it is shared with', path: null };
  if (method === 'PATCH' && rest === '') {
    if (typeof b.engine === 'string') return { projectId, action: 'switching to', path: ENGINE_NAMES[b.engine] ?? b.engine };
    if (typeof b.mainFile === 'string') return { projectId, action: 'setting the main file to', path: str(b.mainFile) };
  }
  if (method === 'GET' && rest === '/search') return { projectId, action: 'searching', path: null };
  if (method === 'GET' && rest === '/backlinks') {
    return { projectId, action: 'looking up links to', path: str(new URLSearchParams(query.slice(1)).get('note')) };
  }
  return null;
}

/** One tool call: what it is doing in which project, shown while it runs and after it ends. */
interface Call {
  agent: Agent;
  current: { projectId: string; action: string; path: string | null; since: number; failed?: boolean } | null;
}

function publish(call: Call, working: boolean) {
  const c = call.current;
  if (!c) return;
  const key = `${call.agent.id}/${c.projectId}`;
  const now = Date.now();
  if (!working) lastDone.set(key, { action: c.action, path: c.path, since: c.since, at: now, ok: !c.failed });
  reportAgent(c.projectId, {
    id: call.agent.id,
    client: call.agent.client,
    model: models.get(call.agent.id) ?? null,
    by: call.agent.user.email,
    action: c.action,
    path: c.path,
    working,
    since: c.since,
    at: now,
    last: lastDone.get(key) ?? null,
  });
}

/** Shows the action to the project's people, only if this person can open the project. */
async function report(call: Call, method: string, route: string, body: unknown) {
  const act = activity(method, route, body);
  if (!act || !isProjectId(act.projectId)) return;
  try {
    const project = await getProject(act.projectId);
    if (!roleFor(project, call.agent.user)) return;
    if (act.action === 'compiling') {
      const b = (body ?? {}) as Record<string, unknown>;
      act.path = typeof b.file === 'string' && b.file ? b.file.slice(0, 300) : project.mainFile;
    }
  } catch {
    return; // no such project
  }
  call.current = { ...act, since: Date.now() };
  publish(call, true);
}

async function callApi(call: Call, method: string, route: string, body?: unknown): Promise<globalThis.Response> {
  await report(call, method, route, body);
  const agent = call.agent;
  const headers: Record<string, string> = internalHeaders(agent.user.email);
  const form = body instanceof FormData;
  if (body !== undefined && !form) headers['content-type'] = 'application/json';
  const res = await fetch(API + route, {
    method,
    headers,
    body: body === undefined ? undefined : form ? body : JSON.stringify(body),
    redirect: 'manual',
  });
  if (res.ok) return res;
  if (call.current) call.current.failed = true;
  const json = res.headers.get('content-type')?.includes('application/json') ?? false;
  const message = json ? ((await res.json()) as { error?: string }).error : undefined;
  throw new ApiError(message || `Latism answered HTTP ${res.status}`, res.status);
}

export async function handleMcp(req: Request, res: Response): Promise<void> {
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '')?.[1];
  const who = bearer ? identityForToken(bearer) : null;
  if (!who) {
    // Tells the client where to sign in (MCP authorization spec).
    res.set(
      'WWW-Authenticate',
      `Bearer resource_metadata="${siteOrigin(req)}/.well-known/oauth-protected-resource/mcp"` +
        (bearer ? ', error="invalid_token"' : ''),
    );
    res.status(401).json({ error: bearer ? 'invalid_token' : 'Sign in to Latism to use its MCP server' });
    return;
  }
  // Stateless: every request stands alone, so there is no stream to open (GET) or session to end (DELETE).
  if (req.method !== 'POST') {
    res.set('Allow', 'POST').status(405).json({ error: 'Use POST' });
    return;
  }
  const agent: Agent = {
    // One chip per app and person: signing in again (a new client) is still the same agent.
    id: createHash('sha256').update(`${who.clientName}\n${who.user.email ?? ''}`).digest('base64url').slice(0, 16),
    client: who.clientName,
    user: who.user,
  };
  const call: Call = { agent, current: null };
  let shareLinks = shareLinksByAgent.get(agent.id);
  if (!shareLinks) shareLinksByAgent.set(agent.id, (shareLinks = new Map()));
  const server = new McpServer({ name: 'latism', version: '0.4.0' });
  registerTools(server, {
    site: siteOrigin(req),
    shareLinks,
    call: (method, route, body) => callApi(call, method, route, body),
    agent: (model) => void models.set(agent.id, model.slice(0, 80)),
    // The tool is done: the agent is now thinking or waiting, not touching the project.
    toolDone: () => {
      publish(call, false);
      call.current = null;
    },
  });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
