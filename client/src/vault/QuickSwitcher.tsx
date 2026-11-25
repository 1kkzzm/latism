import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../components/Icon';
import { dirOf, fuzzyScore, isPdf, noteName } from './links';

interface Props {
  notes: string[];
  /** Most recently opened first. */
  recent: string[];
  onOpen: (path: string) => void;
  /** Missing for viewers. */
  onCreate?: (name: string) => void;
  onClose: () => void;
}

type Item = { kind: 'note'; path: string } | { kind: 'create'; name: string };

/** Ctrl+O: type part of a note's name, Enter opens it; a name that matches nothing can be created. */
export function QuickSwitcher({ notes, recent, onOpen, onCreate, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLUListElement>(null);

  const items = useMemo<Item[]>(() => {
    const q = query.trim();
    let paths: string[];
    if (!q) {
      const rest = notes.filter((n) => !recent.includes(n)).sort((a, b) => noteName(a).localeCompare(noteName(b)));
      paths = [...recent.filter((r) => notes.includes(r)), ...rest];
    } else {
      paths = notes
        .map((n) => ({ n, s: Math.max(fuzzyScore(q, noteName(n)) ?? -Infinity, (fuzzyScore(q, n) ?? -Infinity) - 50) }))
        .filter((x) => x.s > -Infinity)
        .sort((a, b) => b.s - a.s)
        .map((x) => x.n);
    }
    const out: Item[] = paths.slice(0, 60).map((path) => ({ kind: 'note', path }));
    const exact = notes.some((n) => noteName(n).toLowerCase() === q.toLowerCase() || n.toLowerCase() === `${q.toLowerCase()}.md`);
    if (q && !exact && onCreate) out.push({ kind: 'create', name: q });
    return out;
  }, [query, notes, recent, onCreate]);

  useEffect(() => setIndex(0), [query]);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const choose = (item: Item | undefined) => {
    if (!item) return;
    if (item.kind === 'note') onOpen(item.path);
    else onCreate?.(item.name);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') setIndex((i) => Math.min(items.length - 1, i + 1));
    else if (e.key === 'ArrowUp') setIndex((i) => Math.max(0, i - 1));
    else if (e.key === 'Enter' && e.shiftKey && onCreate && query.trim()) onCreate(query.trim());
    else if (e.key === 'Enter') choose(items[index]);
    else if (e.key === 'Escape') onClose();
    else return;
    e.preventDefault();
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="switcher" role="dialog" aria-label="Open a note">
        <label className="switcher-field">
          <Icon name="search" className="switcher-icon" />
          <input
            autoFocus
            className="switcher-input"
            placeholder="Find or create a note…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            role="combobox"
            aria-expanded="true"
            aria-controls="switcher-list"
            aria-activedescendant={items[index] ? `switcher-${index}` : undefined}
          />
        </label>
        <ul className="switcher-list" id="switcher-list" role="listbox" ref={list}>
          {items.map((item, i) => (
            <li
              key={item.kind === 'note' ? item.path : `create:${item.name}`}
              id={`switcher-${i}`}
              data-index={i}
              role="option"
              aria-selected={i === index}
              className={`switcher-item ${i === index ? 'active' : ''}`}
              onMouseMove={() => setIndex(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(item);
              }}
            >
              {item.kind === 'note' ? (
                <>
                  {isPdf(item.path) && <Icon name="pdf" size={14} />}
                  <span className="switcher-name">{noteName(item.path)}</span>
                  {dirOf(item.path) && <span className="switcher-dir">{dirOf(item.path)}</span>}
                </>
              ) : (
                <>
                  <Icon name="filePlus" size={14} />
                  <span className="switcher-name">Create “{item.name}”</span>
                </>
              )}
            </li>
          ))}
          {items.length === 0 && <li className="switcher-empty">No note matches.</li>}
        </ul>
      </div>
    </div>
  );
}
