import { useMemo, useState } from 'react';
import { isMarkdownFile, type OutlineItem } from '../api';
import { headingsOf } from '../vault/links';

const LEVELS: Record<string, number> = {
  part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, frametitle: 3,
};

interface Item {
  file?: string;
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

export function Outline({
  text,
  currentLine,
  activeFile,
  projectOutline,
  onJump,
}: {
  text: string;
  currentLine: number;
  activeFile?: string | null;
  projectOutline?: OutlineItem[];
  onJump: (file: string | null, line: number) => void;
}) {
  const [scope, setScope] = useState<'file' | 'all'>('all');
  const localItems = useMemo<Item[]>(() => {
    if (activeFile && isMarkdownFile(activeFile)) {
      return headingsOf(text).map((h) => ({ level: h.level - 1, title: h.text.trim() || '(empty)', line: h.line }));
    }
    return parseOutline(text);
  }, [text, activeFile]);

  const multiFileProject = useMemo(() => {
    if (!projectOutline || projectOutline.length === 0) return false;
    const files = new Set(projectOutline.map((it) => it.file));
    return files.size > 1 || (activeFile ? !files.has(activeFile) : false);
  }, [projectOutline, activeFile]);

  const items = useMemo<Item[]>(() => {
    if (!multiFileProject || scope === 'file' || !projectOutline?.length) {
      return localItems;
    }
    // Splice live headings from activeFile into its place in the project outline.
    const result: Item[] = [];
    let insertedLocal = false;
    for (const item of projectOutline) {
      if (item.file === activeFile) {
        if (!insertedLocal) {
          insertedLocal = true;
          for (const li of localItems) result.push({ ...li, file: activeFile });
        }
      } else {
        result.push(item);
      }
    }
    if (!insertedLocal && activeFile && localItems.length) {
      for (const li of localItems) result.push({ ...li, file: activeFile });
    }
    return result;
  }, [multiFileProject, scope, projectOutline, localItems, activeFile]);

  const minLevel = items.length ? Math.min(...items.map((i) => i.level)) : 0;
  const activeIdx = items.reduce(
    (acc, item, i) => ((item.file === undefined || item.file === activeFile) && item.line <= currentLine ? i : acc),
    -1,
  );
  const showFileTag = multiFileProject && scope === 'all';

  return (
    <nav className="outline" aria-label="Outline">
      {multiFileProject && (
        <div className="outline-head-row">
          <div className="outline-scope" role="group" aria-label="Outline scope">
            <button
              type="button"
              className={`btn-small ${scope === 'file' ? 'active' : ''}`}
              aria-pressed={scope === 'file'}
              onClick={() => setScope('file')}
            >
              This file
            </button>
            <button
              type="button"
              className={`btn-small ${scope === 'all' ? 'active' : ''}`}
              aria-pressed={scope === 'all'}
              onClick={() => setScope('all')}
            >
              Whole project
            </button>
          </div>
        </div>
      )}
      <div className="outline-scroll">
        {items.length === 0 && <div className="muted small pad">No \section, \chapter… found.</div>}
        {items.map((item, i) => (
          <button
            key={`${item.file ?? ''}:${item.line}:${i}`}
            className={`outline-item ${i === activeIdx ? 'active' : ''}`}
            style={{ paddingLeft: 12 + (item.level - minLevel) * 12 }}
            onClick={() => onJump(item.file ?? null, item.line)}
            aria-current={i === activeIdx ? 'location' : undefined}
            title={item.file ? `${item.file}:${item.line} — ${item.title}` : item.title}
          >
            <span className="outline-item-title">{item.title}</span>
            {showFileTag && item.file && item.file !== activeFile && (
              <span className="outline-file-tag">{item.file.split('/').pop()}</span>
            )}
          </button>
        ))}
      </div>
    </nav>
  );
}
