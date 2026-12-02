import { useEffect, useState } from 'react';
import type { AgentDone, AgentStatus } from '../useProjectEvents';

/** An agent with nothing running is no longer shown this long after its last action (the server forgets it too). */
const SHOWN_MS = 2 * 60_000;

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

/** "editing" -> "edited", for what the agent has done. */
const DONE: Record<string, string> = {
  reading: 'read',
  editing: 'edited',
  creating: 'created',
  uploading: 'uploaded',
  'creating the folder': 'created the folder',
  moving: 'moved',
  deleting: 'deleted',
  compiling: 'compiled',
  'looking through the files': 'looked through the files',
  searching: 'searched',
  'looking up links to': 'looked up links to',
  'switching to': 'switched to',
  'setting the main file to': 'set the main file to',
};

const capital = (s: string) => `${s[0].toUpperCase()}${s.slice(1)}`;
const what = (action: string, path: string | null) => `${action}${path ? ` ${base(path)}` : ''}`;

/** "12s", "1m 5s", the way Claude Code counts. */
function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** "Compiled main.tex", or "Compiling main.tex failed". */
const doneText = (d: AgentDone) =>
  d.ok ? capital(what(DONE[d.action] ?? d.action, d.path)) : `${capital(what(d.action, d.path))} failed`;

/**
 * AI agents working in the project through Latism's MCP server, shown the way Claude Code shows its
 * own work: a turning star with what it is doing and for how long while it works, then what it did
 * last ("Compiled main.tex"). The model is the one the agent names.
 */
export function AgentChips({ agents }: { agents: AgentStatus[] }) {
  const [now, setNow] = useState(() => Date.now());
  const shown = agents.filter((a) => a.working || now - a.at < SHOWN_MS).sort((a, b) => b.at - a.at);
  const working = shown.some((a) => a.working);
  const nextExpiry = shown.reduce<number | null>(
    (min, a) => (a.working ? min : min === null ? a.at + SHOWN_MS : Math.min(min, a.at + SHOWN_MS)),
    null,
  );

  useEffect(() => {
    setNow(Date.now());
  }, [agents]);

  // Tick every second while active, or schedule an exact wakeup to hide idle chips after 2 minutes.
  useEffect(() => {
    if (working) {
      const t = window.setInterval(() => setNow(Date.now()), 1000);
      return () => window.clearInterval(t);
    }
    if (nextExpiry === null) return;
    const t = window.setTimeout(() => setNow(Date.now()), Math.max(0, nextExpiry - Date.now()) + 50);
    return () => window.clearTimeout(t);
  }, [working, nextExpiry]);

  if (!shown.length) return null;
  return (
    <div className="agent-chips">
      {shown.map((a) => {
        const statusText = a.working
          ? `${capital(what(a.action, a.path))}… (${elapsed(now - a.since)})`
          : a.last
            ? doneText(a.last)
            : null;
        return (
          <span
            key={a.id}
            className={`agent-chip ${a.working ? 'active' : ''}`}
            title={`${a.client}${a.model ? ` · ${a.model}` : ''}${a.by ? `, agent of ${a.by}` : ''}${statusText ? ` — ${statusText}` : ''}`}
          >
            {a.working ? (
              <Spinner />
            ) : (
              <span className="agent-spinner done" aria-hidden="true">
                ✻
              </span>
            )}
            <span className="agent-name">{a.model ?? a.client}</span>
            {a.working ? (
              <span className="agent-doing">
                {capital(what(a.action, a.path))}… <span className="agent-time">({elapsed(now - a.since)})</span>
              </span>
            ) : (
              a.last && <span className={`agent-doing done ${a.last.ok ? '' : 'failed'}`}>{doneText(a.last)}</span>
            )}
          </span>
        );
      })}
    </div>
  );
}
