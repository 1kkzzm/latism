import { useEffect, useState } from 'react';
import { Icon } from './Icon';
import { nameFromEmail } from '../session';
import type { AgentStatus } from '../useProjectEvents';

/** An idle agent is no longer shown this long after its last action (the server forgets it then too). */
const SHOWN_MS = 15 * 60_000;

const base = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** "editing" -> "edited", for what an idle agent did last. */
const DONE: Record<string, string> = {
  reading: 'read',
  editing: 'edited',
  creating: 'created',
  'creating the folder': 'created the folder',
  moving: 'moved',
  deleting: 'deleted',
  compiling: 'compiled',
  'looking through the files': 'looked through the files',
  searching: 'searched',
  'looking up links to': 'looked up links to',
};

/** 0:07, 1:42, 12:05 */
function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function ago(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s ago`;
  return `${Math.floor(s / 60)} min ago`;
}

/**
 * AI agents working in the project through Latism's MCP server, live: what each one is doing right
 * now and for how long, or what it did last and when. The model is the one the agent names.
 */
export function AgentChips({ agents }: { agents: AgentStatus[] }) {
  const [now, setNow] = useState(() => Date.now());
  const shown = agents.filter((a) => a.working || now - a.at < SHOWN_MS).sort((a, b) => b.at - a.at);
  const any = shown.length > 0;
  // A clock ticking every second while there is something to show.
  useEffect(() => {
    setNow(Date.now());
    if (!any) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [any, agents]);

  if (!any) return null;
  return (
    <div className="agent-chips" role="status" aria-live="polite">
      {shown.map((a) => {
        const name = a.model ?? a.client;
        const what = `${a.working ? a.action : (DONE[a.action] ?? a.action)}${a.path ? ` ${base(a.path)}` : ''}`;
        const owner = a.by ? nameFromEmail(a.by) : null;
        const title =
          `${a.client}${a.model ? ` · ${a.model}` : ''}${a.by ? `, agent of ${a.by}` : ''}\n` +
          (a.working
            ? `${a.action}${a.path ? ` ${a.path}` : ''} for ${clock(now - a.since)}`
            : `idle, ${DONE[a.action] ?? a.action}${a.path ? ` ${a.path}` : ''} ${ago(now - a.at)}`);
        return (
          <span key={a.id} className={`agent-chip ${a.working ? 'active' : ''}`} title={title}>
            <Icon name="sparkle" size={13} />
            <span className="agent-name">{name}</span>
            <span className="agent-doing">
              {a.working ? (
                <>
                  {what} <span className="agent-time">{clock(now - a.since)}</span>
                </>
              ) : (
                <>
                  idle · {what} <span className="agent-time">{ago(now - a.at)}</span>
                </>
              )}
              {owner && <span className="agent-owner"> · {owner}</span>}
            </span>
          </span>
        );
      })}
    </div>
  );
}
