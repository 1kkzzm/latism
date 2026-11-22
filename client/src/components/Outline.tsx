import { useMemo } from 'react';

const LEVELS: Record<string, number> = {
  part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, frametitle: 3,
};

interface Item {
  level: number;
  title: string;
  line: number;
}

function parseOutline(text: string): Item[] {
  const items: Item[] = [];
  const re = /^[^%\n]*?\\(part|chapter|section|subsection|subsubsection|paragraph|frametitle)\*?\s*(?:\[[^\]]*\])?\{([^}]*)\}/gm;
  let line = 1;
  let pos = 0;
  for (const m of text.matchAll(re)) {
    for (; pos < m.index; pos++) if (text.charCodeAt(pos) === 10) line++;
    items.push({ level: LEVELS[m[1]], title: m[2].trim() || '(empty)', line });
  }
  return items;
}

export function Outline({ text, currentLine, onJump }: { text: string; currentLine: number; onJump: (line: number) => void }) {
  const items = useMemo(() => parseOutline(text), [text]);
  const minLevel = Math.min(...items.map((i) => i.level));
  const activeIdx = items.reduce((acc, item, i) => (item.line <= currentLine ? i : acc), -1);

  return (
    <nav className="outline" aria-label="File outline">
      <div className="outline-scroll">
        {items.length === 0 && <div className="muted small pad">No \section, \chapter… in this file.</div>}
        {items.map((item, i) => (
          <button
            key={`${item.line}-${i}`}
            className={`outline-item ${i === activeIdx ? 'active' : ''}`}
            style={{ paddingLeft: 12 + (item.level - minLevel) * 12 }}
            onClick={() => onJump(item.line)}
            aria-current={i === activeIdx ? 'location' : undefined}
            title={item.title}
          >
            {item.title}
          </button>
        ))}
      </div>
    </nav>
  );
}
