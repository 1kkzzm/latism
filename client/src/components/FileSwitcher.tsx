import { useEffect, useMemo, useRef, useState } from 'react';
import { type FileEntry } from '../api';
import { fuzzyScore } from '../vault/links';
import { fileIconMeta } from './FileTree';
import { Icon } from './Icon';

interface Props {
  files: FileEntry[];
  recent: string[];
  onOpen: (path: string) => void;
  onClose: () => void;
}

const basename = (p: string) => (p.includes('/') ? p.slice(p.lastIndexOf('/') + 1) : p);
const dirname = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

/** Ctrl+P: quick file switcher for LaTeX projects, matching fuzzy & accent-insensitively. */
export function FileSwitcher({ files, recent, onOpen, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLUListElement>(null);

  const filePaths = useMemo(
    () => files.filter((f) => f.type === 'file').map((f) => f.path),
    [files],
  );

  const items = useMemo(() => {
    const q = query.trim();
    if (!q) {
      const rest = filePaths.filter((p) => !recent.includes(p)).sort((a, b) => a.localeCompare(b));
      return [...recent.filter((r) => filePaths.includes(r)), ...rest].slice(0, 60);
    }
    return filePaths
      .map((path) => ({
        path,
        score: Math.max(fuzzyScore(q, basename(path)) ?? -Infinity, (fuzzyScore(q, path) ?? -Infinity) - 40),
      }))
      .filter((x) => x.score > -Infinity)
      .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
      .slice(0, 60)
      .map((x) => x.path);
  }, [query, filePaths, recent]);

  useEffect(() => setIndex(0), [query]);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const choose = (path: string | undefined) => {
    if (!path) return;
    onClose();
    onOpen(path);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') setIndex((i) => Math.min(Math.max(0, items.length - 1), i + 1));
    else if (e.key === 'ArrowUp') setIndex((i) => Math.max(0, i - 1));
    else if (e.key === 'Enter') choose(items[index]);
    else if (e.key === 'Escape') onClose();
    else return;
    e.preventDefault();
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="switcher" role="dialog" aria-label="Open a file">
        <label className="switcher-field">
          <Icon name="search" className="switcher-icon" />
          <input
            autoFocus
            className="switcher-input"
            placeholder="Go to file…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            role="combobox"
            aria-expanded="true"
            aria-controls="file-switcher-list"
            aria-activedescendant={items[index] ? `file-switcher-${index}` : undefined}
          />
        </label>
        <ul className="switcher-list" id="file-switcher-list" role="listbox" ref={list}>
          {items.map((path, i) => {
            const meta = fileIconMeta(path);
            return (
              <li
                key={path}
                id={`file-switcher-${i}`}
                data-index={i}
                role="option"
                aria-selected={i === index}
                className={`switcher-item ${i === index ? 'active' : ''}`}
                onMouseMove={() => setIndex(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(path);
                }}
              >
                <span className={`tree-icon icon-${meta.kind}`} aria-hidden="true">
                  <Icon name={meta.icon} size={15} />
                </span>
                <span className="switcher-name">{basename(path)}</span>
                {dirname(path) && <span className="switcher-dir">{dirname(path)}</span>}
              </li>
            );
          })}
          {items.length === 0 && <li className="switcher-empty">No file matches.</li>}
        </ul>
      </div>
    </div>
  );
}
