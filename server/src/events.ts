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
}

export type ProjectEvent =
  | { type: 'tree' }
  | { type: 'renamed'; from: string; to: string }
  | { type: 'deleted'; path: string }
  | { type: 'project' }
  | { type: 'compiled'; by: string | null; buildId: string; status: string }
  | { type: 'compiling'; by: string | null }
  | { type: 'presence'; users: PresenceUser[] };

const channels = new Map<string, Map<WebSocket, PresenceUser | null>>();

export function broadcast(projectId: string, event: ProjectEvent, except?: WebSocket) {
  const conns = channels.get(projectId);
  if (!conns) return;
  const msg = JSON.stringify(event);
  for (const conn of conns.keys()) {
    if (conn !== except && conn.readyState === WebSocket.OPEN) conn.send(msg);
  }
}

function broadcastPresence(projectId: string) {
  const conns = channels.get(projectId);
  if (!conns) return;
  const users = [...conns.values()].filter((u): u is PresenceUser => u !== null);
  broadcast(projectId, { type: 'presence', users });
}

export function createEventServer(): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });
  wss.on('connection', (conn: WebSocket, req: IncomingMessage) => {
    // URL: /events/<projectId>
    const projectId = (req.url ?? '').split('?')[0].split('/').filter(Boolean)[1];
    if (!projectId) return conn.close();
    let conns = channels.get(projectId);
    if (!conns) channels.set(projectId, (conns = new Map()));
    conns.set(conn, null);

    conn.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'hello' && typeof msg.clientId === 'string') {
          conns!.set(conn, {
            clientId: msg.clientId.slice(0, 64),
            name: String(msg.name ?? 'Anonymous').slice(0, 40),
            color: /^#[0-9a-f]{6}$/i.test(msg.color) ? msg.color : '#888888',
            file: typeof msg.file === 'string' ? msg.file : null,
          });
          broadcastPresence(projectId);
        }
      } catch {
        /* ignore malformed messages */
      }
    });

    const ping = setInterval(() => conn.readyState === WebSocket.OPEN && conn.ping(), 30_000);
    conn.on('close', () => {
      clearInterval(ping);
      conns!.delete(conn);
      if (conns!.size === 0) channels.delete(projectId);
      else broadcastPresence(projectId);
    });
  });
  return wss;
}
