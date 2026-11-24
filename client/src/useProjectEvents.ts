import { useEffect, useRef, useState } from 'react';
import { wsUrl } from './api';
import { displayName, type LocalUser } from './user';

export interface PresenceUser {
  clientId: string;
  name: string;
  color: string;
  file: string | null;
  /** Set by the server from the sign-in, when sign-in is enabled. */
  email?: string | null;
}

export type ProjectEvent =
  | { type: 'tree' }
  | { type: 'renamed'; from: string; to: string }
  | { type: 'deleted'; path: string }
  | { type: 'project' }
  | { type: 'compiled'; by: string | null; buildId: string; status: string }
  | { type: 'compiling'; by: string | null }
  | { type: 'presence'; users: PresenceUser[] }
  | { type: 'access-removed' }
  | { type: 'project-deleted' };

/**
 * Subscribes to the project's event channel, announces our presence (name + open file)
 * and reconnects automatically. Returns the list of users currently in the project.
 */
export function useProjectEvents(
  projectId: string,
  user: LocalUser,
  activeFile: string | null,
  onEvent: (e: ProjectEvent) => void,
): { users: PresenceUser[]; connected: boolean } {
  const [users, setUsers] = useState<PresenceUser[]>([]);
  const [connected, setConnected] = useState(false);
  const ws = useRef<WebSocket | null>(null);
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const hello = useRef('');
  hello.current = JSON.stringify({
    type: 'hello',
    clientId: user.clientId,
    name: displayName(user),
    color: user.color,
    file: activeFile,
  });

  useEffect(() => {
    let stopped = false;
    let retry: number | undefined;
    let attempts = 0;

    const connect = () => {
      const sock = new WebSocket(wsUrl(`/api/events/${projectId}`));
      ws.current = sock;
      sock.onopen = () => {
        attempts = 0;
        setConnected(true);
        sock.send(hello.current);
      };
      sock.onmessage = (msg) => {
        try {
          const event = JSON.parse(msg.data) as ProjectEvent;
          if (event.type === 'presence') setUsers(event.users);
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
  }, [projectId]);

  // Re-announce when the user renames themselves or opens another file.
  useEffect(() => {
    if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(hello.current);
  }, [user.name, user.color, activeFile]);

  return { users, connected };
}
