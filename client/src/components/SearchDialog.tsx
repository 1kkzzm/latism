import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type SearchResult } from '../api';
import { Icon } from './Icon';

interface Props {
  projectId: string;
  kind?: 'latex' | 'vault';
  onOpen: (path: string, line?: number) => void;
  onClose: () => void;
}

type Hit = { type: 'file'; path: string } | { type: 'line'; path: string; line: number; text: string };

/**
 * Project-wide search (Ctrl+Shift+F): searches file names and text across every file in the project
 * or vault, ignoring case and Vietnamese diacritics ("toan" matches "Toán", "dang" matches "Đặng").
 */
export function SearchDialog({ projectId, kind = 'latex', onOpen, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<SearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResult(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    let cancelled = false;
    const t = window.setTimeout(() => {
      api
        .search(projectId, q, 80)
        .then((r) => {
          if (!cancelled) {
            setResult(r);
            setIndex(0);
          }
        })
        .catch(() => {
          if (!cancelled) setResult({ files: [], matches: [], more: false });
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 140);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [projectId, query]);

  const hits = useMemo<Hit[]>(() => {
    if (!result) return [];
    return [
      ...result.files.slice(0, 15).map((path): Hit => ({ type: 'file', path })),
      ...result.matches.map((m): Hit => ({ type: 'line', path: m.path, line: m.line, text: m.text })),
    ];
  }, [result]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-idx="${index}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const choose = (hit: Hit | undefined) => {
    if (!hit) return;
    onClose();
    if (hit.type === 'file') onOpen(hit.path);
    else onOpen(hit.path, hit.line);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setIndex((i) => Math.min(Math.max(0, hits.length - 1), i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && hits[index]) {
      e.preventDefault();
      choose(hits[index]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="search-modal" role="dialog" aria-modal="true" aria-label={`Search in ${kind === 'vault' ? 'vault' : 'project'}`}>
        <label className="search-field">
          <Icon name="search" className="switcher-icon" />
          <input
            autoFocus
            placeholder={`Search all ${kind === 'vault' ? 'notes' : 'files'} (ignores accents)…`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </label>
        <ul className="search-results" ref={listRef}>
          {!query.trim() && (
            <li className="search-empty">
              Type a word or phrase to search across every {kind === 'vault' ? 'note' : 'file'} in this {kind === 'vault' ? 'vault' : 'project'}.
            </li>
          )}
          {query.trim() && loading && !result && <li className="search-empty">Searching…</li>}
          {query.trim() && !loading && result && hits.length === 0 && (
            <li className="search-empty">No matches for “{query.trim()}”.</li>
          )}
          {hits.map((hit, i) => (
            <li key={hit.type === 'file' ? `f:${hit.path}` : `l:${hit.path}:${hit.line}:${i}`}>
              <button
                type="button"
                data-idx={i}
                className={`search-item ${i === index ? 'active' : ''}`}
                onMouseMove={() => setIndex(i)}
                onClick={() => choose(hit)}
              >
                {hit.type === 'file' ? (
                  <span className="search-item-head">
                    <Icon name="file" size={14} />
                    <span>{hit.path}</span>
                  </span>
                ) : (
                  <>
                    <span className="search-item-head">
                      <span>{hit.path}:{hit.line}</span>
                    </span>
                    <span className="search-item-text">{hit.text}</span>
                  </>
                )}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
