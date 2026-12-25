import { useEffect, useRef, useState } from 'react';
import { getProjectShareToken, wsUrl } from './api';
import { displayName, personColor, type LocalUser } from './user';

export interface PresenceUser {
  clientId: string;
  name: string;
  color: string;
  file: string | null;
  /** Set by the server from the sign-in, when sign-in is enabled. */
  email?: string | null;
}

/** An AI agent working in the project through Latism's MCP server. */
export interface AgentStatus {
  id: string;
  /** The app, e.g. "Claude Code". */
  client: string;
  /** The model the agent named, e.g. "Claude Opus 5.5". */
  model: string | null;
  /** Whose agent it is (email). */
  by: string | null;
  action: string;
  path: string | null;
  /** True while the action runs; false once it is done. */
  working: boolean;
  /** When the action started, in this browser's clock (ms). */
  since: number;
  /** When the status last changed, in this browser's clock (ms). */
  at: number;
  /** What it did last in this project, if anything. */
  last: AgentDone | null;
}

export interface AgentDone {
  action: string;
  path: string | null;
  /** When it started and ended, in this browser's clock (ms). */
  since: number;
  at: number;
  /** False when it failed. */
  ok: boolean;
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
  | { type: 'version'; version: string }
  | { type: 'update-available' };

/**
 * Subscribes to the project's event channel, announces our presence (name + open file)
 * and reconnects automatically. Returns the list of users currently in the project.
 */
export function useProjectEvents(
  projectId: string,
  user: LocalUser,
  activeFile: string | null,
  onEvent: (e: ProjectEvent) => void,
): { users: PresenceUser[]; agents: AgentStatus[]; connected: boolean } {
  const [users, setUsers] = useState<PresenceUser[]>([]);
  const [agents, setAgents] = useState<AgentStatus[]>([]);
  // True until a connection fails or drops, so opening a project does not flash a warning.
  const [connected, setConnected] = useState(true);
  const ws = useRef<WebSocket | null>(null);
  const seenVersion = useRef<string | null>(null);
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const hello = useRef('');
  hello.current = JSON.stringify({
    type: 'hello',
    clientId: user.clientId,
    name: displayName(user),
    color: personColor(user.color),
    file: activeFile,
  });

  const share = getProjectShareToken(projectId);

  useEffect(() => {
    let stopped = false;
    let retry: number | undefined;
    let attempts = 0;

    const connect = () => {
      const path = `/api/events/${projectId}${share ? `?share=${encodeURIComponent(share)}` : ''}`;
      const sock = new WebSocket(wsUrl(path));
      ws.current = sock;
      sock.onopen = () => {
        attempts = 0;
        setConnected(true);
        sock.send(hello.current);
      };
      sock.onmessage = (msg) => {
        try {
          const event = JSON.parse(msg.data) as ProjectEvent;
          if (event.type === 'version') {
            if (seenVersion.current === null) seenVersion.current = event.version;
            else if (seenVersion.current !== event.version) {
              seenVersion.current = event.version;
              handler.current({ type: 'update-available' });
            }
            return;
          }
          if (event.type === 'presence') setUsers(event.users);
          if (event.type === 'agents') {
            // Times come in the server's clock; shift them to ours.
            const skew = Date.now() - event.now;
            setAgents(
              event.agents.map((a) => ({
                ...a,
                since: a.since + skew,
                at: a.at + skew,
                last: a.last ? { ...a.last, since: a.last.since + skew, at: a.last.at + skew } : null,
              })),
            );
          }
          handler.current(event);
        } catch {
          /* ignore */
        }
      };
      sock.onclose = (ev) => {
        setConnected(false);
        // 4403: removed from the project; 4410: project deleted. Reconnecting cannot succeed.
        if (stopped || ev.code === 4403 || ev.code === 4410) return;
        retry = window.setTimeout(connect, Math.min(10_000, 500 * 2 ** attempts++));
      };
    };
    connect();
    return () => {
      stopped = true;
      window.clearTimeout(retry);
      ws.current?.close();
    };
  }, [projectId, share]);

  // Re-announce when the user renames themselves or opens another file.
  useEffect(() => {
    if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(hello.current);
  }, [user.name, user.color, activeFile]);

  return { users, agents, connected };
}
