import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { rawUrl, type FileEntry } from '../api';
import { useAppearance } from '../appearance';
import type { LocalUser } from '../user';
import { NoteEditor, type NoteEditorHandle, type SyncStatus } from '../vault/NoteEditor';
import { buildLinkResolver, resolveRelative } from '../vault/links';
import type { LinkClick } from '../vault/livePreview';
import { hydrateMermaidBlocks } from '../vault/mermaid';
import { hydrateTikzBlocks } from '../vault/tikz';
import { renderNote } from '../vault/render';
import '../vault/vault.css';

export type MarkdownViewMode = 'live' | 'read';

interface Props {
  projectId: string;
  path: string;
  user: LocalUser;
  readOnly: boolean;
  mode: MarkdownViewMode;
  files: FileEntry[];
  jump: { line: number; nonce: number } | null;
  onText: (text: string) => void;
  onCursorLine: (line: number) => void;
  onStatus: (status: SyncStatus) => void;
  onOpenFile: (path: string, line?: number) => void;
  onPasteImages?: (files: File[]) => Promise<string[]>;
}

/** Rich live-formatted & reading view for `.md` / `.markdown` files opened in the project editor. */
export const MarkdownPane = memo(function MarkdownPane({
  projectId,
  path,
  user,
  readOnly,
  mode,
  files,
  jump,
  onText,
  onCursorLine,
  onStatus,
  onOpenFile,
  onPasteImages,
}: Props) {
  const [liveText, setLiveText] = useState('');
  const [liveFor, setLiveFor] = useState<string | null>(null);
  const appearance = useAppearance();
  const scroller = useRef<HTMLDivElement>(null);
  const readingRef = useRef<HTMLElement>(null);
  const editor = useRef<NoteEditorHandle | null>(null);
  const pathRef = useRef(path);
  pathRef.current = path;

  const paths = useMemo(() => files.filter((f) => f.type === 'file').map((f) => f.path), [files]);
  const fileSet = useMemo(() => new Set(paths), [paths]);
  const fileSetRef = useRef(fileSet);
  fileSetRef.current = fileSet;

  const resolver = useMemo(() => buildLinkResolver(paths), [paths]);
  const resolverRef = useRef(resolver);
  resolverRef.current = resolver;

  const filesVersion = useMemo(() => paths.join('\n').length + paths.length * 7919, [paths]);

  const resolve = useCallback((target: string) => resolverRef.current(target, pathRef.current), []);

  const preview = useMemo(
    () => ({
      resolve,
      assetUrl: (p: string) => rawUrl(projectId, p),
      projectId: () => projectId,
      relativeAsset: (href: string) => {
        const rel = resolveRelative(href, pathRef.current);
        return rel && fileSetRef.current.has(rel) ? rel : null;
      },
      render: (md: string) =>
        renderNote(md, {
          path: pathRef.current,
          resolve,
          files: fileSetRef.current,
          assetUrl: (p) => rawUrl(projectId, p),
        }),
    }),
    [resolve, projectId],
  );

  const followLink = useCallback(
    (link: LinkClick) => {
      if (!link.wiki && /^(https?:|mailto:)/i.test(link.target)) {
        window.open(link.target, '_blank', 'noopener,noreferrer');
        return;
      }
      const curPath = pathRef.current;
      const target = link.target
        ? (resolverRef.current(link.target, curPath) ?? resolveRelative(link.target, curPath))
        : curPath;
      if (target && fileSetRef.current.has(target)) {
        onOpenFile(target);
      }
    },
    [onOpenFile],
  );

  const handleNoteText = useCallback(
    (next: string) => {
      setLiveText(next);
      setLiveFor(pathRef.current);
      onText(next);
    },
    [onText],
  );

  const html = useMemo(() => {
    if (mode !== 'read' || liveFor !== path) return '';
    return renderNote(liveText, {
      path,
      resolve,
      files: fileSet,
      assetUrl: (p) => rawUrl(projectId, p),
    });
  }, [mode, liveFor, path, liveText, resolve, fileSet, projectId]);

  const onReadingClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a');
    if (!a || !a.classList.contains('wikilink')) return;
    e.preventDefault();
    const target = a.dataset.note ?? '';
    if (target && fileSetRef.current.has(target)) {
      onOpenFile(target);
    }
  };

  useEffect(() => {
    if (mode !== 'read' || !jump) return;
    const root = scroller.current?.querySelector<HTMLElement>('article.note-reading');
    if (!root) return;
    const el =
      root.querySelector<HTMLElement>(`[data-line="${jump.line}"]`) ??
      [...root.querySelectorAll<HTMLElement>('[data-line]')].reverse().find((h) => Number(h.dataset.line) <= jump.line);
    el?.scrollIntoView({ block: 'start' });
  }, [jump, mode]);

  useEffect(() => {
    if (mode !== 'read' || !html || !readingRef.current) return;
    const ac = new AbortController();
    void hydrateMermaidBlocks(readingRef.current, appearance, ac.signal);
    void hydrateTikzBlocks(readingRef.current, projectId, ac.signal);
    return () => ac.abort();
  }, [mode, html, appearance, projectId]);

  return (
    <div className="md-pane-scroll" ref={scroller}>
      <div
        className="md-pane-column"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && mode === 'live' && !readOnly) {
            e.preventDefault();
            editor.current?.focus('end');
          }
        }}
      >
        <div hidden={mode !== 'live'}>
          <NoteEditor
            projectId={projectId}
            path={path}
            user={user}
            readOnly={readOnly}
            files={() => paths}
            filesVersion={filesVersion}
            preview={preview}
            onOpenLink={followLink}
            onText={handleNoteText}
            onCursorLine={onCursorLine}
            onStatus={onStatus}
            jump={mode === 'live' ? jump : null}
            handle={editor}
            onPasteImages={onPasteImages}
          />
        </div>
        {mode === 'read' &&
          (liveFor === path ? (
            <article
              ref={readingRef}
              className="note-reading"
              onClick={onReadingClick}
              dangerouslySetInnerHTML={{ __html: html }}
            />
          ) : (
            <div className="note-loading">Loading…</div>
          ))}
      </div>
    </div>
  );
});
