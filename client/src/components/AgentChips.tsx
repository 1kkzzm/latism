import { useEffect, useState } from 'react';
import { Icon } from './Icon';
import { nameFromEmail } from '../session';
import type { AgentStatus } from '../useProjectEvents';

/** An agent counts as working this long after its last action; after that it shows as idle. */
const ACTIVE_MS = 90_000;
/** And is no longer shown after this (the server forgets it then too). */
const SHOWN_MS = 15 * 60_000;

const base = (path: string) => path.slice(path.lastIndexOf('/') + 1);

function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  return `${m} min ago`;
}

/**
 * AI agents working in the project through Latism's MCP server: which model (as the agent names it),
 * whose agent it is, and what it is doing right now.
 */
export function AgentChips({ agents }: { agents: AgentStatus[] }) {
  // Re-render now and then so "working" turns into "idle" without a new event.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(t);
  }, []);
  useEffect(() => setNow(Date.now()), [agents]);

  const shown = agents.filter((a) => now - a.at < SHOWN_MS).sort((a, b) => b.at - a.at);
  if (!shown.length) return null;
  return (
    <div className="agent-chips" role="status" aria-live="polite">
      {shown.map((a) => {
        const active = now - a.at < ACTIVE_MS;
        const name = a.model ?? a.client;
        const doing = active ? `${a.action}${a.path ? ` ${base(a.path)}` : ''}` : 'idle';
        const owner = a.by ? nameFromEmail(a.by) : null;
        const title =
          `${a.client}${a.model ? ` · ${a.model}` : ''}${a.by ? `, agent of ${a.by}` : ''}\n` +
          `${a.action}${a.path ? ` ${a.path}` : ''} · ${ago(now - a.at)}`;
        return (
          <span key={a.id} className={`agent-chip ${active ? 'active' : ''}`} title={title}>
            <Icon name="sparkle" size={13} />
            <span className="agent-name">{name}</span>
            <span className="agent-doing">
              {doing}
              {owner && <span className="agent-owner"> · {owner}</span>}
            </span>
          </span>
        );
      })}
    </div>
  );
}
