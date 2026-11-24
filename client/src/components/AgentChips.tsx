import { useEffect, useState } from 'react';
import { Icon } from './Icon';
import type { AgentStatus } from '../useProjectEvents';

/** An agent with nothing running is no longer shown this long after its last action (the server forgets it too). */
const SHOWN_MS = 15 * 60_000;

const base = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** The star Claude Code turns while it works. */
const FRAMES = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'];

function Spinner() {
  const [frame, setFrame] = useState(4);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = window.setInterval(() => setFrame((f) => (f + 1) % FRAMES.length), 120);
    return () => window.clearInterval(t);
  }, []);
  return (
    <span className="agent-spinner" aria-hidden="true">
      {FRAMES[frame]}
    </span>
  );
}

/** "12s", "1m 5s", the way Claude Code counts. */
function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** "editing" + "chapters/intro.tex" -> "Editing intro.tex…" */
function doing(a: AgentStatus): string {
  const text = `${a.action}${a.path ? ` ${base(a.path)}` : ''}`;
  return `${text[0].toUpperCase()}${text.slice(1)}…`;
}

/**
 * AI agents working in the project through Latism's MCP server, shown the way Claude Code shows its
 * own work: a turning star, what it is doing and for how long, only while it is doing it. Between
 * actions only the agent's name stays. The model is the one the agent names.
 */
export function AgentChips({ agents }: { agents: AgentStatus[] }) {
  const [now, setNow] = useState(() => Date.now());
  const shown = agents.filter((a) => a.working || now - a.at < SHOWN_MS).sort((a, b) => b.at - a.at);
  const working = shown.some((a) => a.working);
  // The elapsed time counts up every second while something runs.
  useEffect(() => {
    setNow(Date.now());
    if (!working) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [working, agents]);

  if (!shown.length) return null;
  return (
    <div className="agent-chips">
      {shown.map((a) => {
        const name = a.model ?? a.client;
        const title =
          `${a.client}${a.model ? ` · ${a.model}` : ''}${a.by ? `, agent of ${a.by}` : ''}` +
          (a.working ? `\n${doing(a)} (${elapsed(now - a.since)})${a.path ? `\n${a.path}` : ''}` : '');
        return (
          <span key={a.id} className={`agent-chip ${a.working ? 'active' : ''}`} title={title}>
            {a.working ? <Spinner /> : <Icon name="sparkle" size={13} />}
            <span className="agent-name">{name}</span>
            {a.working && (
              <span className="agent-doing">
                {doing(a)} <span className="agent-time">({elapsed(now - a.since)})</span>
              </span>
            )}
          </span>
        );
      })}
    </div>
  );
}
