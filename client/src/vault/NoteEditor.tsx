import { memo, useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView, drawSelection, dropCursor, highlightSpecialChars, keymap, rectangularSelection } from '@codemirror/view';
import { defaultKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type CompletionContext } from '@codemirror/autocomplete';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { getProjectShareToken, wsUrl } from '../api';
import { useAppearance } from '../appearance';
import { latexCodeLanguages, noteHighlight } from '../editor/syntax';
import { noteTemplates, slashTemplates } from '../editor/templates';
import { recordUsage, usageBoost } from '../editor/usage';
import { extractPastedImages } from '../editor/clipboard';
import { displayName, personColor, type LocalUser } from '../user';
import { clearHighlightAt, planHighlight } from './highlight';
import { noteSyntax } from './inlineSyntax';
import { isImage, isNote, isPdf, noteName } from './links';
import { livePreview, refreshPreview, type LinkClick, type LivePreviewOptions } from './livePreview';
import { crumb } from '../clientLog';

export type SyncStatus = 'connecting' | 'synced' | 'offline' | 'gone';

export interface NoteEditorHandle {
  focus(where?: 'start' | 'end'): void;
  view: EditorView;
}

/** Wraps or unwraps the selection in symmetric Markdown markers (`**`, `*`, `~~`, `` ` ``). */
function wrapMarkdown(mark: string) {
  return (view: EditorView): boolean => {
    if (view.state.readOnly) return false;
    const len = mark.length;
    const changes = view.state.changeByRange((range) => {
      const doc = view.state.doc;
      const before = doc.sliceString(range.from - len, range.from);
      const after = doc.sliceString(range.to, range.to + len);
      if (before === mark && after === mark) {
        return {
          changes: [
            { from: range.from - len, to: range.from },
            { from: range.to, to: range.to + len },
          ],
          range: EditorSelection.range(range.from - len, range.to - len),
        };
      }
      return {
        changes: [
          { from: range.from, insert: mark },
          { from: range.to, insert: mark },
        ],
        range: EditorSelection.range(range.from + len, range.to + len),
      };
    });
    view.dispatch(view.state.update(changes, { scrollIntoView: true, userEvent: 'input' }));
    return true;
  };
}

/** Highlights the selection, or clears a highlight it is in. */
function toggleHighlight(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const { main } = view.state.selection;
  const text = view.state.doc.toString();
  const changes = main.empty ? clearHighlightAt(text, main.head) : (planHighlight(text, [main])?.changes ?? []);
  if (changes) view.dispatch({ changes, userEvent: 'input' });
  else view.dispatch({ changes: { from: main.head, insert: '====' }, selection: { anchor: main.head + 2 }, userEvent: 'input' });
  return true;
}

/** Inserts `[selected](url)` and selects `url`. */
function insertMarkdownLink(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const sel = view.state.selection.main;
  const label = view.state.sliceDoc(sel.from, sel.to) || 'link';
  const placeholder = 'https://';
  const insert = `[${label}](${placeholder})`;
  const urlStart = sel.from + label.length + 3;
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert },
    selection: { anchor: urlStart, head: urlStart + placeholder.length },
    scrollIntoView: true,
    userEvent: 'input',
  });
  return true;
}

interface Props {
  projectId: string;
  path: string;
  user: LocalUser;
  readOnly: boolean;
  files: () => string[];
  filesVersion: number;
  preview: Omit<LivePreviewOptions, 'resolve'> & { resolve: (target: string) => string | null };
  onOpenLink: (link: LinkClick) => void;
  onText: (text: string) => void;
  onCursorLine: (line: number) => void;
  onStatus: (status: SyncStatus) => void;
  jump: { line: number; nonce: number } | null;
  handle: { current: NoteEditorHandle | null };
  onPasteImages?: (files: File[]) => Promise<string[]>;
}

export const NoteEditor = memo(function NoteEditor(props: Props) {
  const appearance = useAppearance();
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const [synced, setSynced] = useState(false);
  const cb = useRef(props);
  cb.current = props;

  useEffect(() => {
    setSynced(false);
    const ydoc = new Y.Doc();
    const ytext = ydoc.getText('content');
    const room = `${props.projectId}/${encodeURIComponent(props.path)}`;
    const share = getProjectShareToken(props.projectId);
    const provider = new WebsocketProvider(wsUrl('/api/collab'), room, ydoc, {
      disableBc: true,
      ...(share ? { params: { share } } : {}),
    });
    const undoManager = new Y.UndoManager(ytext);
    provider.awareness.setLocalStateField('user', {
      name: displayName(props.user),
      color: personColor(props.user.color),
      colorLight: personColor(props.user.color) + '33',
    });

    cb.current.onStatus('connecting');
    // The note's text lands in the editor (and its live preview draws) before 'sync' fires.
    const firstContent = () => {
      ydoc.off('beforeTransaction', firstContent);
      crumb('note content', { path: props.path.slice(0, 60) });
    };
    ydoc.on('beforeTransaction', firstContent);
    provider.on('sync', (isSynced: boolean) => {
      if (!isSynced) return;
      setSynced(true);
      cb.current.onStatus('synced');
      cb.current.onText(ytext.toString());
    });
    provider.on('status', ({ status }: { status: string }) => {
      crumb(`note socket ${status}`);
      if (status === 'disconnected') cb.current.onStatus('offline');
    });
    provider.on('closed', () => cb.current.onStatus('gone'));

    const fold = (s: string) =>
      s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase();

    const linkCompletion = (ctx: CompletionContext) => {
      const m = ctx.matchBefore(/!?\[\[[^[\]\n|#]*$/);
      if (!m) return null;
      const embed = m.text.startsWith('!');
      const from = m.from + (embed ? 3 : 2);
      const query = fold(ctx.state.sliceDoc(from, ctx.pos).trim());
      const all = cb.current.files();
      const names = new Map<string, number>();
      for (const f of all) names.set(noteName(f).toLowerCase(), (names.get(noteName(f).toLowerCase()) ?? 0) + 1);
      const closed = ctx.state.sliceDoc(ctx.pos, ctx.pos + 2) === ']]';
      return {
        from,
        filter: false,
        options: all
          .filter((f) => (embed ? isNote(f) || isImage(f) || isPdf(f) : isNote(f) || isPdf(f)))
          .flatMap((f) => {
            const unique = names.get(noteName(f).toLowerCase()) === 1;
            const insert = unique ? noteName(f) : isNote(f) ? f.slice(0, -3) : f;
            const hay = fold(f);
            const titleHay = fold(insert);
            if (query && !hay.includes(query)) return [];
            const matchBoost = !query ? 0 : titleHay.startsWith(query) ? 20 : titleHay.includes(query) ? 10 : 0;
            const boost = matchBoost + usageBoost('link', insert, 30);
            return [{
              label: insert,
              detail: f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : undefined,
              boost,
              type: isNote(f) ? 'text' : 'variable',
              apply: (view: EditorView, _c: unknown, a: number, b: number) => {
                recordUsage('link', insert);
                const text = closed ? insert : `${insert}]]`;
                view.dispatch({ changes: { from: a, to: b, insert: text }, selection: { anchor: a + text.length + (closed ? 2 : 0) } });
              },
            }];
          })
          .sort((a, b) => (b.boost ?? 0) - (a.boost ?? 0) || a.label.localeCompare(b.label)),
      };
    };

    let textTimer: number | undefined;
    let lastLine = -1;
    const state = EditorState.create({
      doc: ytext.toString(),
      extensions: [
        highlightSpecialChars(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        indentUnit.of('    '),
        bracketMatching(),
        rectangularSelection(),
        highlightSelectionMatches(),
        closeBrackets(),
        EditorView.lineWrapping,
        EditorState.readOnly.of(props.readOnly),
        EditorView.contentAttributes.of({ tabindex: '0', 'aria-label': `Note ${noteName(props.path)}`, spellcheck: 'true' }),
        markdown({ base: markdownLanguage, codeLanguages: [...latexCodeLanguages, ...languages], extensions: noteSyntax }),
        syntaxHighlighting(noteHighlight),
        livePreview(
          {
            resolve: (t) => cb.current.preview.resolve(t),
            assetUrl: (p) => cb.current.preview.assetUrl(p),
            relativeAsset: (h) => cb.current.preview.relativeAsset(h),
            render: (md) => cb.current.preview.render(md),
            renderVersion: () => cb.current.filesVersion,
            projectId: () => cb.current.preview.projectId?.() ?? null,
          },
          (link) => cb.current.onOpenLink(link),
        ),
        autocompletion({ override: [linkCompletion, slashTemplates(noteTemplates)], icons: false }),
        EditorView.domEventHandlers({
          paste(e, v) {
            if (v.state.readOnly || !cb.current.onPasteImages) return false;
            const imgs = extractPastedImages(e);
            if (!imgs.length) return false;
            e.preventDefault();
            void cb.current.onPasteImages(imgs).then((paths) => {
              if (viewRef.current !== v || !paths.length) return;
              const sel = v.state.selection.main;
              const insert = paths.map((p) => `![[${p}]]`).join('\n');
              v.dispatch({
                changes: { from: sel.from, to: sel.to, insert },
                selection: { anchor: sel.from + insert.length },
                scrollIntoView: true,
                userEvent: 'input.paste',
              });
            });
            return true;
          },
        }),
        keymap.of([
          { key: 'Mod-b', run: wrapMarkdown('**') },
          { key: 'Mod-i', run: wrapMarkdown('*') },
          { key: 'Mod-Shift-x', run: wrapMarkdown('~~') },
          { key: 'Mod-Shift-h', run: toggleHighlight },
          { key: 'Mod-k', run: insertMarkdownLink },
          ...yUndoManagerKeymap,
          ...closeBracketsKeymap,
          ...completionKeymap,
          ...searchKeymap,
          ...defaultKeymap,
          indentWithTab,
        ]),
        yCollab(ytext, provider.awareness, { undoManager }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            window.clearTimeout(textTimer);
            textTimer = window.setTimeout(() => cb.current.onText(update.state.doc.toString()), 250);
          }
          if (update.selectionSet || update.docChanged) {
            const line = update.state.doc.lineAt(update.state.selection.main.head).number;
            if (line !== lastLine) {
              lastLine = line;
              cb.current.onCursorLine(line);
            }
          }
        }),
      ],
    });
    crumb('note editor creating');
    const view = new EditorView({ state, parent: host.current! });
    crumb('note editor created');
    viewRef.current = view;
    props.handle.current = {
      focus: (where) => {
        if (where) view.dispatch({ selection: { anchor: where === 'start' ? 0 : view.state.doc.length }, scrollIntoView: true });
        view.focus();
      },
      view,
    };

    return () => {
      window.clearTimeout(textTimer);
      props.handle.current = null;
      viewRef.current = null;
      view.destroy();
      provider.destroy();
      ydoc.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.projectId, props.path, props.user.name, props.user.color, props.readOnly]);

  useEffect(() => {
    if (viewRef.current) refreshPreview(viewRef.current);
  }, [props.filesVersion, appearance]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !synced || !props.jump) return;
    const n = Math.min(Math.max(1, props.jump.line), view.state.doc.lines);
    const line = view.state.doc.line(n);
    view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 48 }) });
    view.focus();
  }, [props.jump, synced]);

  return (
    <div className="note-editor" ref={host}>
      {!synced && <div className="note-loading">Loading…</div>}
    </div>
  );
});
