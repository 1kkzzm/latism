/**
 * Per-project JSON event channel: presence (who is online and which file they
 * are looking at) and notifications (file tree changed, new PDF, settings).
 */
import type { IncomingMessage } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';

export interface PresenceUser {
  clientId: string;
  name: string;
  color: string;
  file: string | null;
  /** Signed-in email, set by the server (never by the client). */
  email?: string | null;
}

export type ProjectEvent =
  | { type: 'tree' }
  | { type: 'renamed'; from: string; to: string }
  | { type: 'deleted'; path: string }
  | { type: 'project' }
  | { type: 'compiled'; by: string | null; buildId: string; pdfVersion?: string | null; status: string; mainFile?: string; clientId?: string | null }
  | { type: 'compiling'; by: string | null; mainFile?: string; clientId?: string | null }
  | { type: 'presence'; users: PresenceUser[] }
  | { type: 'agents'; agents: AgentStatus[]; now: number }
  | { type: 'access-removed' }
  | { type: 'project-deleted' }
  | { type: 'version'; version: string };

/** An AI agent working in the project through the MCP server (mcp.ts). */
export interface AgentStatus {
  /** Stable per app and person, e.g. one Claude Code signed in as one person. */
  id: string;
  /** The app's name from its sign-in, e.g. "Claude Code". */
  client: string;
  /** The model name the agent gave, if any. */
  model: string | null;
  /** Whose agent it is. */
  by: string | null;
  /** What it is doing, or last did: "reading", "editing", "compiling", ... */
  action: string;
  path: string | null;
  /** True while the action is running; false once it is done and the agent waits. */
  working: boolean;
  /** Server time (ms) the action started. */
  since: number;
  /** Server time (ms) of the last change (start, or end of the action). */
  at: number;
  /** What it did last in this project, if anything. */
  last: AgentDone | null;
}

export interface AgentDone {
  action: string;
  path: string | null;
  /** Server time (ms) it started and ended. */
  since: number;
  at: number;
  /** False when Latism refused or the action failed. */
  ok: boolean;
}

/** Idle agents are forgotten this long after finishing; stuck active calls fall back after 15m. */
const AGENT_FORGET_MS = 2 * 60_000;
const AGENT_STUCK_MS = 15 * 60_000;
const agents = new Map<string, Map<string, AgentStatus>>();

function currentAgents(projectId: string): AgentStatus[] {
  const list = agents.get(projectId);
  if (!list) return [];
  const now = Date.now();
  for (const [id, a] of list) {
    const ttl = a.working ? AGENT_STUCK_MS : AGENT_FORGET_MS;
    if (now - a.at > ttl) list.delete(id);
  }
  if (!list.size) agents.delete(projectId);
  return [...list.values()];
}

/** Records what an agent is doing in a project and tells everyone who has it open. */
export function reportAgent(projectId: string, status: AgentStatus) {
  let list = agents.get(projectId);
  if (!list) agents.set(projectId, (list = new Map()));
  list.set(status.id, status);
  broadcast(projectId, { type: 'agents', agents: currentAgents(projectId), now: Date.now() });
}

const channels = new Map<string, Map<WebSocket, PresenceUser | null>>();
/** Signed-in email behind each connection (null when sign-in is off). */
const connEmail = new WeakMap<WebSocket, string | null>();
/** Connections authenticated via a project's share link rather than membership. */
const shareLinkConns = new WeakSet<WebSocket>();

/** Strips member email addresses from events sent to share-link viewers. */
function sanitizeForShareLink(event: ProjectEvent): ProjectEvent {
  if (event.type === 'presence') {
    return { type: 'presence', users: event.users.map(({ email: _email, ...u }) => u) };
  }
  if (event.type === 'compiled' || event.type === 'compiling') {
    return event.by?.includes('@') ? { ...event, by: event.by.split('@')[0] } : event;
  }
  if (event.type === 'agents') {
    return {
      ...event,
      agents: event.agents.map((a) => (a.by?.includes('@') ? { ...a, by: a.by.split('@')[0] } : a)),
    };
  }
  return event;
}

/** Tells a user who lost access to the project, then disconnects them. */
export function disconnectUser(projectId: string, email: string) {
  const conns = channels.get(projectId);
  if (!conns) return;
  for (const conn of conns.keys()) {
    if (connEmail.get(conn) !== email) continue;
    if (conn.readyState === WebSocket.OPEN) conn.send(JSON.stringify({ type: 'access-removed' } satisfies ProjectEvent));
    conn.close(4403, 'access removed');
  }
}

/** Disconnects everyone viewing the project via a share link (when disabled or rotated). */
export function disconnectShareViewers(projectId: string) {
  const conns = channels.get(projectId);
  if (!conns) return;
  for (const conn of conns.keys()) {
    if (!shareLinkConns.has(conn)) continue;
    if (conn.readyState === WebSocket.OPEN) conn.send(JSON.stringify({ type: 'access-removed' } satisfies ProjectEvent));
    conn.close(4403, 'share link revoked');
  }
}

/** The project was deleted: tell everyone in it, then close the channel. */
export function closeChannel(projectId: string) {
  agents.delete(projectId);
  const conns = channels.get(projectId);
  if (!conns) return;
  broadcast(projectId, { type: 'project-deleted' });
  for (const conn of conns.keys()) conn.close(4410, 'project deleted');
}

export function broadcast(projectId: string, event: ProjectEvent, except?: WebSocket) {
  const conns = channels.get(projectId);
  if (!conns) return;
  const msg = JSON.stringify(event);
  let shareMsg: string | null = null;
  for (const conn of conns.keys()) {
    if (conn === except || conn.readyState !== WebSocket.OPEN) continue;
    if (shareLinkConns.has(conn)) {
      shareMsg ??= JSON.stringify(sanitizeForShareLink(event));
      conn.send(shareMsg);
    } else {
      conn.send(msg);
    }
  }
}

/** Collapses multiple connections from the same user (email, or clientId when anonymous), keeping the most recent one. */
export function dedupePresence(entries: Iterable<PresenceUser | null>): PresenceUser[] {
  const byKey = new Map<string, PresenceUser>();
  for (const u of entries) {
    if (!u) continue;
    const key = u.email ? `email:${u.email.toLowerCase()}` : `client:${u.clientId}`;
    byKey.set(key, u);
  }
  return [...byKey.values()];
}

function broadcastPresence(projectId: string) {
  const conns = channels.get(projectId);
  if (!conns) return;
  broadcast(projectId, { type: 'presence', users: dedupePresence(conns.values()) });
}

export function createEventServer(buildVersion?: string): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  wss.on('connection', (conn: WebSocket, req: IncomingMessage) => {
    // URL: /events/<projectId>
    const projectId = (req.url ?? '').split('?')[0].split('/').filter(Boolean)[1];
    if (!projectId) return conn.close();
    connEmail.set(conn, (req as { userEmail?: string | null }).userEmail ?? null);
    if ((req as { viaShareLink?: boolean }).viaShareLink) shareLinkConns.add(conn);
    let conns = channels.get(projectId);
    if (!conns) channels.set(projectId, (conns = new Map()));
    conns.set(conn, null);
    if (buildVersion) {
      conn.send(JSON.stringify({ type: 'version', version: buildVersion } satisfies ProjectEvent));
    }
    const working = currentAgents(projectId);
    if (working.length) {
      const ev: ProjectEvent = { type: 'agents', agents: working, now: Date.now() };
      conn.send(JSON.stringify(shareLinkConns.has(conn) ? sanitizeForShareLink(ev) : ev));
    }

    let alive = true;
    // A malformed frame (e.g. an unmasked one) emits 'error'; unhandled, it would stop the whole server.
    conn.on('error', () => conn.terminate());
    conn.on('pong', () => {
      alive = true;
    });

    conn.on('message', (raw) => {
      alive = true;
      try {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'hello' && typeof msg.clientId === 'string') {
          const clientId = msg.clientId.slice(0, 64);
          const email = connEmail.get(conn) ?? null;
          // A client ID already used by someone else would hide that person from their own view.
          const taken = [...conns!.entries()].some(([c, u]) => c !== conn && u?.clientId === clientId && connEmail.get(c) !== email);
          if (taken) return;
          // Refresh insertion order so the most recently active tab/file wins when deduplicating by user.
          conns!.delete(conn);
          conns!.set(conn, {
            clientId,
            name: String(msg.name ?? 'Anonymous').slice(0, 40),
            color: /^#[0-9a-f]{6}$/i.test(msg.color) ? msg.color : '#888888',
            file: typeof msg.file === 'string' ? msg.file.slice(0, 512) : null,
            email,
          });
          broadcastPresence(projectId);
        }
      } catch {
        /* ignore malformed messages */
      }
    });

    const ping = setInterval(() => {
      if (!alive) {
        conn.terminate();
        return;
      }
      if (conn.readyState === WebSocket.OPEN) {
        alive = false;
        conn.ping();
      }
    }, 30_000);
    conn.on('close', () => {
      clearInterval(ping);
      conns!.delete(conn);
      if (conns!.size === 0) channels.delete(projectId);
      else broadcastPresence(projectId);
    });
  });
  return wss;
}
