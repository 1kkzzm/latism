import { useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import { EditorState } from '@codemirror/state';
import { EditorView, drawSelection, dropCursor, highlightSpecialChars, keymap, rectangularSelection } from '@codemirror/view';
import { defaultKeymap, indentWithTab } from '@codemirror/commands';
import { HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type CompletionContext } from '@codemirror/autocomplete';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { tags } from '@lezer/highlight';
import { wsUrl } from '../api';
import { noteTemplates, slashTemplates } from '../editor/templates';
import { displayName, type LocalUser } from '../user';
import { isImage, isNote, noteName } from './links';
import { livePreview, refreshPreview, type LinkClick, type LivePreviewOptions } from './livePreview';

export type SyncStatus = 'connecting' | 'synced' | 'offline' | 'gone';

export interface NoteEditorHandle {
  focus(where?: 'start' | 'end'): void;
}

/** Markdown marks and code inside fenced blocks, coloured from the theme's tokens. */
const noteHighlight = HighlightStyle.define([
  { tag: tags.processingInstruction, color: 'var(--text-3)' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: [tags.link, tags.url], color: 'var(--accent-text)' },
  { tag: tags.keyword, color: 'var(--syn-command)' },
  { tag: [tags.string, tags.number, tags.regexp], color: 'var(--syn-math)' },
  { tag: tags.comment, color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: [tags.definition(tags.variableName), tags.function(tags.variableName)], color: 'var(--syn-command)' },
  { tag: [tags.typeName, tags.className], color: 'var(--syn-math)' },
  { tag: tags.bracket, color: 'var(--syn-bracket)' },
]);

interface Props {
  projectId: string;
  path: string;
  user: LocalUser;
  readOnly: boolean;
  /** All file paths in the vault; read when links are drawn and completed. */
  files: () => string[];
  /** Bumped when the file list changes, so links redraw as resolved or not. */
  filesVersion: number;
  preview: Omit<LivePreviewOptions, 'resolve'> & { resolve: (target: string) => string | null };
  onOpenLink: (link: LinkClick) => void;
  onText: (text: string) => void;
  onCursorLine: (line: number) => void;
  onStatus: (status: SyncStatus) => void;
  /** Change `nonce` to move the cursor to `line` again. */
  jump: { line: number; nonce: number } | null;
  handle: { current: NoteEditorHandle | null };
}

export function NoteEditor(props: Props) {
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
    const provider = new WebsocketProvider(wsUrl('/api/collab'), room, ydoc, { disableBc: true });
    const undoManager = new Y.UndoManager(ytext);
    provider.awareness.setLocalStateField('user', {
      name: displayName(props.user),
      color: props.user.color,
      colorLight: props.user.color + '33',
    });

    cb.current.onStatus('connecting');
    provider.on('sync', (isSynced: boolean) => {
      if (!isSynced) return;
      setSynced(true);
      cb.current.onStatus('synced');
      cb.current.onText(ytext.toString());
    });
    provider.on('status', ({ status }: { status: string }) => {
      if (status === 'disconnected') cb.current.onStatus('offline');
    });
    provider.on('closed', () => cb.current.onStatus('gone'));

    // "[[" completes note names; "![[" any file, for embeds.
    const linkCompletion = (ctx: CompletionContext) => {
      const m = ctx.matchBefore(/!?\[\[[^[\]\n|#]*$/);
      if (!m) return null;
      const embed = m.text.startsWith('!');
      const from = m.from + (embed ? 3 : 2);
      const all = cb.current.files();
      const names = new Map<string, number>();
      for (const f of all) names.set(noteName(f).toLowerCase(), (names.get(noteName(f).toLowerCase()) ?? 0) + 1);
      const closed = ctx.state.sliceDoc(ctx.pos, ctx.pos + 2) === ']]';
      return {
        from,
        filter: true,
        options: all
          .filter((f) => (embed ? isNote(f) || isImage(f) : isNote(f)))
          .map((f) => {
            // Two notes with one name: link by path so the link is not ambiguous.
            const unique = names.get(noteName(f).toLowerCase()) === 1;
            const insert = unique ? noteName(f) : isNote(f) ? f.slice(0, -3) : f;
            return {
              label: insert,
              detail: f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : undefined,
              type: isNote(f) ? 'text' : 'variable',
              apply: (view: EditorView, _c: unknown, a: number, b: number) => {
                const text = closed ? insert : `${insert}]]`;
                view.dispatch({ changes: { from: a, to: b, insert: text }, selection: { anchor: a + text.length + (closed ? 2 : 0) } });
              },
            };
          }),
      };
    };

    let textTimer: number | undefined;
    const state = EditorState.create({
      doc: ytext.toString(),
      extensions: [
        highlightSpecialChars(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        indentUnit.of('    '),
        rectangularSelection(),
        highlightSelectionMatches(),
        closeBrackets(),
        EditorView.lineWrapping,
        EditorState.readOnly.of(props.readOnly),
        EditorView.contentAttributes.of({ 'aria-label': `Note ${noteName(props.path)}`, spellcheck: 'true' }),
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        syntaxHighlighting(noteHighlight),
        livePreview(
          {
            resolve: (t) => cb.current.preview.resolve(t),
            assetUrl: (p) => cb.current.preview.assetUrl(p),
            relativeAsset: (h) => cb.current.preview.relativeAsset(h),
            render: (md) => cb.current.preview.render(md),
          },
          (link) => cb.current.onOpenLink(link),
        ),
        autocompletion({ override: [linkCompletion, slashTemplates(noteTemplates)], icons: false }),
        keymap.of([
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
            cb.current.onCursorLine(update.state.doc.lineAt(update.state.selection.main.head).number);
          }
        }),
      ],
    });
    const view = new EditorView({ state, parent: host.current! });
    viewRef.current = view;
    props.handle.current = {
      focus: (where) => {
        if (where) view.dispatch({ selection: { anchor: where === 'start' ? 0 : view.state.doc.length }, scrollIntoView: true });
        view.focus();
      },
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

  // Links that now resolve (or no longer do) redraw.
  useEffect(() => {
    if (viewRef.current) refreshPreview(viewRef.current);
  }, [props.filesVersion]);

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
}
