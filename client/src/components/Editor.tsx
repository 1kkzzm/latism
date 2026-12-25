import { memo, useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import { ChangeSet, Compartment, EditorState, Transaction } from '@codemirror/state';
import {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars,
  drawSelection, dropCursor, rectangularSelection, crosshairCursor,
} from '@codemirror/view';
import { defaultKeymap, indentWithTab } from '@codemirror/commands';
import {
  bracketMatching, foldGutter, foldKeymap, indentOnInput, syntaxHighlighting, indentUnit,
} from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { forEachDiagnostic, lintGutter, lintKeymap, setDiagnostics, type Action, type Diagnostic } from '@codemirror/lint';
import type { CompileEntry } from '../api';
import { getProjectShareToken, wsUrl } from '../api';
import { latexCompletion, latexLanguage, latexLanguageData, formattingKeymap, type ProjectSymbols } from '../editor/latex';
import {
  bibLanguage,
  latexCodeLanguages,
  latexHighlight,
  latexMathDecorations,
  markdownSourceDecorations,
  noteHighlight,
} from '../editor/syntax';
import { latexHover } from '../editor/hover';
import { lintBib, lintLatex, type LiveDiagnostic, type QuickFix } from '../editor/lint';
import { extractPastedImages, extractPastedTableLatex } from '../editor/clipboard';
import { ensurePackages } from '../editor/templates';
import { diffLines, hunksOf } from '../diff';
import { useSettings } from '../settings';
import { displayName, personColor, type LocalUser } from '../user';
import { crumb } from '../clientLog';

export type SyncStatus = 'connecting' | 'synced' | 'offline' | 'gone';

/** The part of the document handed to the assistant. */
export interface EditTarget {
  /** Nothing was selected, so it is the whole file. */
  whole: boolean;
  from: number;
  to: number;
  text: string;
  fromLine: number;
  toLine: number;
  /** Lines in the file at the time. */
  lines: number;
}

export interface EditorHandle {
  /** The selected lines, or the whole file when nothing is selected. Edits are tracked from now on. */
  target(): EditTarget;
  /** Selects a specific line range [fromLine..toLine] as an edit target for "Fix with AI". */
  targetRange(fromLine: number, toLine: number): EditTarget;
  /**
   * Writes `text` over `target` as small edits, so collaborators' cursors elsewhere stay put. Refused
   * when someone changed that part in the meantime, or the editor was reopened since.
   */
  apply(target: EditTarget, text: string): 'applied' | 'changed' | 'gone';
  append(text: string): void;
  focus(): void;
}

/** Remembered cursor offset & vertical scroll position per `projectId:filePath` across file switches. */
const savedViewState = new Map<string, { pos: number; scrollTop: number }>();

function inVerbatimBlock(docText: string, pos: number): boolean {
  const before = docText.slice(0, pos);
  for (const env of ['verbatim', 'verbatim*', 'lstlisting', 'minted']) {
    const open = before.lastIndexOf(`\\begin{${env}}`);
    const close = before.lastIndexOf(`\\end{${env}}`);
    if (open !== -1 && open > close) return true;
  }
  return false;
}

const ERROR_TOKEN_PATTERNS = [
  /\\[a-zA-Z@]+(?:\[[^\]]*\])?\{[^{}\\]+\}$/,
  /\\(?:[a-zA-Z@]+|[^a-zA-Z\s])$/,
  /\{[^{}\\]+\}$/,
  /[^\s{}[\]\\]+$/,
];

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Narrows a diagnostic from a whole source line down to the offending TeX token when possible. */
function diagnosticSpan(
  line: { from: number; to: number; text: string },
  entry: CompileEntry,
): { from: number; to: number; exact: boolean } {
  const text = line.text;
  const firstNonWs = text.search(/\S/);
  if (firstNonWs === -1) return { from: line.from, to: line.from, exact: true };
  const trimEnd = text.trimEnd().length;

  if (entry.level === 'error') {
    // TeX's `l.<n> <prefix>` context line ends right at the failing token.
    const ctxMatch = entry.content.match(/^l\.\d+\s(.*)$/m);
    if (ctxMatch) {
      let raw = ctxMatch[1];
      const truncated = raw.startsWith('...');
      if (truncated) raw = raw.slice(3);
      let endCol = -1;
      if (!truncated && raw.length > 0 && text.startsWith(raw)) {
        endCol = raw.length;
      } else if (raw.trim()) {
        let idx = text.indexOf(raw);
        let len = raw.length;
        if (idx === -1) {
          const trimmed = raw.trimStart();
          idx = text.indexOf(trimmed);
          len = trimmed.length;
        }
        if (idx !== -1) endCol = idx + len;
      }
      if (endCol > 0) {
        const prefix = text.slice(0, endCol);
        for (const pat of ERROR_TOKEN_PATTERNS) {
          const m = prefix.match(pat);
          if (m && m[0].length > 0) {
            return { from: line.from + endCol - m[0].length, to: line.from + endCol, exact: true };
          }
        }
        if (/\S/.test(text[endCol - 1])) {
          return { from: line.from + endCol - 1, to: line.from + endCol, exact: true };
        }
      }
    }

    const candidates: string[] = [];
    const envMatch = entry.message.match(/Environment (\S+) undefined/);
    if (envMatch) candidates.push(`\\begin{${envMatch[1]}}`, envMatch[1]);
    const endMatch = entry.message.match(/ended by \\end\{([^}]+)\}/);
    if (endMatch) candidates.push(`\\end{${endMatch[1]}}`, endMatch[1]);
    const fileMatch = entry.message.match(/File `([^']+)' not found/);
    if (fileMatch) candidates.push(fileMatch[1]);

    for (const token of candidates) {
      const m = text.match(new RegExp(escapeRegex(token)));
      if (m && m.index !== undefined) {
        return { from: line.from + m.index, to: line.from + m.index + m[0].length, exact: true };
      }
    }
  }

  return {
    from: line.from + firstNonWs,
    to: line.from + trimEnd,
    exact: trimEnd - firstNonWs <= 48,
  };
}

interface TrackedCompile {
  from: number;
  to: number;
  exact: boolean;
  entry: CompileEntry;
  touched: boolean;
}

const LEVEL_RANK: Record<CompileEntry['level'], number> = { error: 3, warning: 2, typesetting: 1 };

function toQuickFixActions(fix: QuickFix | undefined, onReLint: (view: EditorView) => void): readonly Action[] | undefined {
  if (!fix) return undefined;
  return [
    {
      name: fix.label,
      apply(view, from, to) {
        if (view.state.readOnly) return;
        if (fix.addPackage) {
          ensurePackages(view, [fix.addPackage], from);
        } else if (fix.insert !== undefined) {
          const f = fix.from ?? from;
          const t = fix.to ?? to;
          if (f >= 0 && t <= view.state.doc.length && f <= t) {
            view.dispatch({
              changes: { from: f, to: t, insert: fix.insert },
              userEvent: 'input.quickfix',
            });
          }
        }
        onReLint(view);
      },
    },
  ];
}

const diagnosticKey = (from: number, to: number, d: Diagnostic) => `${from}:${to}:${d.severity}:${d.message}`;

/** True when the editor already shows exactly these diagnostics, so dispatching them again would only redraw. */
function showsDiagnostics(state: EditorState, next: Diagnostic[]): boolean {
  const shown: string[] = [];
  forEachDiagnostic(state, (d, from, to) => shown.push(diagnosticKey(from, to, d)));
  if (shown.length !== next.length) return false;
  const want = next.map((d) => diagnosticKey(d.from, d.to, d)).sort();
  shown.sort();
  return shown.every((k, i) => k === want[i]);
}

const entriesKey = (entries: CompileEntry[]) => entries.map((e) => `${e.level}|${e.file}|${e.line}|${e.message}`).join('\n');

function mergeDiagnostics(
  doc: EditorState['doc'],
  live: LiveDiagnostic[],
  compileTracked: TrackedCompile[],
  readOnly: boolean,
  onReLint: (view: EditorView) => void,
): { cm: Diagnostic[]; entries: CompileEntry[] } {
  const cm: Diagnostic[] = [];
  const entries: CompileEntry[] = [];
  const liveByLine = new Map<number, number>();

  for (const d of live) {
    if (d.line !== null) {
      liveByLine.set(d.line, Math.max(liveByLine.get(d.line) ?? 0, LEVEL_RANK[d.level]));
    }
    const actions = !readOnly ? toQuickFixActions(d.fix, onReLint) : undefined;
    cm.push({
      from: d.from,
      to: d.to,
      severity: d.level === 'error' ? 'error' : d.level === 'warning' ? 'warning' : 'info',
      markClass: !d.exact && d.level === 'error' ? 'cm-lintRange-line' : undefined,
      message: d.message,
      ...(actions ? { actions } : {}),
    });
    entries.push({ level: d.level, message: d.message, file: d.file, line: d.line, content: d.content });
  }

  for (const item of compileTracked) {
    if (item.touched || item.from < 0 || item.to > doc.length || item.from > item.to) continue;
    const curLine = doc.lineAt(item.from).number;
    if ((liveByLine.get(curLine) ?? 0) >= LEVEL_RANK[item.entry.level]) continue;
    cm.push({
      from: item.from,
      to: item.to,
      severity: item.entry.level === 'error' ? 'error' : item.entry.level === 'warning' ? 'warning' : 'info',
      markClass: !item.exact && item.entry.level === 'error' ? 'cm-lintRange-line' : undefined,
      message: item.entry.message,
    });
    entries.push({ ...item.entry, line: curLine });
  }

  const order: Record<CompileEntry['level'], number> = { error: 0, warning: 1, typesetting: 2 };
  entries.sort((a, b) => order[a.level] - order[b.level] || (a.line ?? 0) - (b.line ?? 0));
  return { cm, entries };
}

interface Props {
  projectId: string;
  filePath: string;
  user: LocalUser;
  diagnostics: CompileEntry[];
  /** Change `nonce` to move the cursor to `line` again. */
  jump: { line: number; nonce: number } | null;
  symbols: () => ProjectSymbols;
  /** Incremented whenever project symbols reload so live lint refreshes cross-file refs/citations. */
  symbolsVersion?: number;
  onLiveDiagnostics?: (entries: CompileEntry[]) => void;
  onCompile: () => void;
  onLocalEdit: () => void;
  onText: (text: string) => void;
  onCursor: (line: number, column: number) => void;
  onStatus: (status: SyncStatus) => void;
  /** View-only access: the document can be read, searched and selected but not changed. */
  readOnly?: boolean;
  /** Filled in while the editor is open. */
  handle?: { current: EditorHandle | null };
  /** Ctrl+K: open the assistant. */
  onAssistant?: () => void;
  /** Paste images from clipboard: uploads to images/ and returns saved paths. */
  onPasteImages?: (files: File[]) => Promise<string[]>;
  /** Called after a spreadsheet/HTML table is pasted and converted to booktabs LaTeX. */
  onTablePasted?: () => void;
  /** Jump to another project file and line (used by \ref / \cite hover cards). */
  onOpenFile?: (file: string, line: number) => void;
}

export const Editor = memo(function Editor(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const compileTrackedRef = useRef<TrackedCompile[]>([]);
  const prevDiagRef = useRef<{ diagnostics: CompileEntry[]; synced: boolean }>({ diagnostics: [], synced: false });
  const suppressedCursorRef = useRef<number | null>(null);
  // The issues last reported to the page: re-reporting the same list would re-render the whole workspace.
  const reportedEntriesRef = useRef<string | null>(null);
  const restoredKeyRef = useRef<string | null>(null);
  const [synced, setSynced] = useState(false);
  const settings = useSettings();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const wrapCompRef = useRef(new Compartment());
  const indentCompRef = useRef(new Compartment());
  // Callbacks change on every render; keep the latest in a ref so the editor is not rebuilt.
  const cb = useRef(props);
  cb.current = props;

  const runLiveLintRef = useRef<(view: EditorView) => void>(() => {});
  runLiveLintRef.current = (view: EditorView) => {
    const { doc, selection } = view.state;
    const text = doc.toString();
    const filePath = cb.current.filePath;
    const cursorPos = selection.main.head;
    let live: LiveDiagnostic[] = [];
    suppressedCursorRef.current = null;
    // A linter bug must only cost the squiggles, never the whole page.
    try {
      if (settingsRef.current.liveLint && /\.tex$/i.test(filePath)) {
        live = lintLatex(text, {
          filePath,
          symbols: cb.current.symbols(),
          symbolsLoaded: (cb.current.symbolsVersion ?? 0) > 0,
          cursorPos,
        });
        const sliceBefore = doc.sliceString(Math.max(0, cursorPos - 32), cursorPos);
        suppressedCursorRef.current = /\\[a-zA-Z@]+$/.test(sliceBefore) ? cursorPos : null;
      } else if (settingsRef.current.liveLint && /\.bib$/i.test(filePath)) {
        live = lintBib(text, filePath);
      }
    } catch (e) {
      console.error('Live lint failed', e);
      live = [];
    }
    const { cm, entries } = mergeDiagnostics(doc, live, compileTrackedRef.current, !!cb.current.readOnly, (v) =>
      runLiveLintRef.current(v),
    );
    if (!showsDiagnostics(view.state, cm)) view.dispatch(setDiagnostics(view.state, cm));
    const key = entriesKey(entries);
    if (key !== reportedEntriesRef.current) {
      reportedEntriesRef.current = key;
      cb.current.onLiveDiagnostics?.(entries);
    }
  };

  useEffect(() => {
    setSynced(false);
    compileTrackedRef.current = [];
    prevDiagRef.current = { diagnostics: [], synced: false };
    suppressedCursorRef.current = null;
    reportedEntriesRef.current = null;
    restoredKeyRef.current = null;
    const stateKey = `${props.projectId}:${props.filePath}`;
    const ydoc = new Y.Doc();
    const ytext = ydoc.getText('content');
    const room = `${props.projectId}/${encodeURIComponent(props.filePath)}`;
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
    // The file's text lands in the editor before 'sync' fires.
    const firstContent = () => {
      ydoc.off('beforeTransaction', firstContent);
      crumb('file content');
    };
    ydoc.on('beforeTransaction', firstContent);
    provider.on('sync', (isSynced: boolean) => {
      if (isSynced) {
        setSynced(true);
        cb.current.onStatus('synced');
        cb.current.onText(ytext.toString());
      }
    });
    provider.on('status', ({ status }: { status: string }) => {
      if (status === 'disconnected') cb.current.onStatus('offline');
    });
    // Emitted for 44xx close codes (file moved/deleted); the provider stops reconnecting by itself.
    provider.on('closed', () => cb.current.onStatus('gone'));

    let textTimer: number | undefined;
    // Everything that changed in the document since the assistant took its target.
    let tracked: { target: EditTarget; changes: ChangeSet } | null = null;
    const wrapComp = new Compartment();
    const indentComp = new Compartment();
    wrapCompRef.current = wrapComp;
    indentCompRef.current = indentComp;
    const curSettings = settingsRef.current;
    const isBib = /\.bib$/i.test(props.filePath);
    const isMd = /\.(md|markdown)$/i.test(props.filePath);
    const languageExtensions = isBib
      ? [bibLanguage, syntaxHighlighting(latexHighlight)]
      : isMd
        ? [
            markdown({ base: markdownLanguage, codeLanguages: [...latexCodeLanguages, ...languages] }),
            syntaxHighlighting(noteHighlight),
            markdownSourceDecorations(),
          ]
        : [latexLanguage, latexLanguageData, syntaxHighlighting(latexHighlight), latexMathDecorations()];
    const state = EditorState.create({
      doc: ytext.toString(),
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        foldGutter(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        indentComp.of(indentUnit.of(curSettings.editorTabSize === 4 ? '    ' : '  ')),
        bracketMatching(),
        closeBrackets(),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        lintGutter(),
        wrapComp.of(curSettings.editorWordWrap ? EditorView.lineWrapping : []),
        EditorState.readOnly.of(!!props.readOnly),
        EditorView.contentAttributes.of({ tabindex: '0', 'aria-label': `Source of ${props.filePath}` }),
        ...languageExtensions,
        latexCompletion(() => cb.current.symbols()),
        latexHover({
          projectId: props.projectId,
          currentFile: () => cb.current.filePath,
          getSymbols: () => cb.current.symbols(),
          onJump: (f, l) => cb.current.onOpenFile?.(f, l),
        }),
        EditorView.domEventHandlers({
          paste(e, v) {
            if (v.state.readOnly) return false;
            const imgs = cb.current.onPasteImages ? extractPastedImages(e) : [];
            if (!imgs.length) {
              if (/\.tex$/i.test(cb.current.filePath)) {
                const sel = v.state.selection.main;
                if (!inVerbatimBlock(v.state.doc.toString(), sel.from)) {
                  const tableTex = extractPastedTableLatex(e);
                  if (tableTex) {
                    e.preventDefault();
                    const shift = ensurePackages(v, ['booktabs'], sel.from);
                    const at = sel.from + shift;
                    const to = sel.to + shift;
                    v.dispatch({
                      changes: { from: at, to, insert: tableTex },
                      selection: { anchor: at + tableTex.length },
                      scrollIntoView: true,
                      userEvent: 'input.paste',
                    });
                    cb.current.onTablePasted?.();
                    return true;
                  }
                }
              }
              return false;
            }
            e.preventDefault();
            void cb.current.onPasteImages!(imgs).then((paths) => {
              if (viewRef.current !== v || !paths.length) return;
              const sel = v.state.selection.main;
              const curLine = v.state.doc.lineAt(sel.from);
              const beforeOnLine = curLine.text.slice(0, sel.from - curLine.from);
              const inInclude = /\\includegraphics(?:\[[^\]]*\])?\{[^}]*$/.test(beforeOnLine);
              const docText = v.state.doc.toString();
              const isBeamer = /\\documentclass(?:\[[^\]]*\])?\{beamer\}/.test(docText);
              const isMd = /\.md$/i.test(cb.current.filePath);

              if (isMd) {
                const insert = paths.map((p) => `![[${p}]]`).join('\n');
                v.dispatch({
                  changes: { from: sel.from, to: sel.to, insert },
                  selection: { anchor: sel.from + insert.length },
                  scrollIntoView: true,
                  userEvent: 'input.paste',
                });
                return;
              }
              if (inInclude) {
                const insert = paths[0];
                v.dispatch({
                  changes: { from: sel.from, to: sel.to, insert },
                  selection: { anchor: sel.from + insert.length },
                  scrollIntoView: true,
                  userEvent: 'input.paste',
                });
                return;
              }
              const shift = ensurePackages(v, ['graphicx'], sel.from);
              const at = sel.from + shift;
              const to = sel.to + shift;
              if (isBeamer) {
                const insert = paths
                  .map((p) => `\\begin{center}\n  \\includegraphics[width=0.75\\textwidth]{${p}}\n\\end{center}\n`)
                  .join('\n');
                v.dispatch({
                  changes: { from: at, to, insert },
                  selection: { anchor: at + insert.length },
                  scrollIntoView: true,
                  userEvent: 'input.paste',
                });
                return;
              }
              const blocks = paths.map((p) => {
                const slug = p.split('/').pop()!.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-');
                return `\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{${p}}\n  \\caption{Caption}\n  \\label{fig:${slug}}\n\\end{figure}\n`;
              });
              const insert = blocks.join('\n');
              const capToken = '\\caption{';
              const capIdx = insert.indexOf(capToken);
              const anchor = capIdx !== -1 ? at + capIdx + capToken.length : at + insert.length;
              const head = capIdx !== -1 ? anchor + 'Caption'.length : anchor;
              v.dispatch({
                changes: { from: at, to, insert },
                selection: { anchor, head },
                scrollIntoView: true,
                userEvent: 'input.paste',
              });
            });
            return true;
          },
        }),
        keymap.of([
          { key: 'Mod-s', preventDefault: true, run: () => (cb.current.onCompile(), true) },
          { key: 'Mod-Enter', preventDefault: true, run: () => (cb.current.onCompile(), true) },
          { key: 'Mod-k', run: () => (cb.current.onAssistant ? (cb.current.onAssistant(), true) : false) },
        ]),
        formattingKeymap,
        keymap.of([
          // Undo/redo of your own edits only (Yjs), not of what collaborators typed.
          ...yUndoManagerKeymap,
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...foldKeymap,
          ...completionKeymap,
          ...lintKeymap,
          indentWithTab,
        ]),
        yCollab(ytext, provider.awareness, { undoManager }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && tracked) tracked.changes = tracked.changes.compose(update.changes);
          if (update.docChanged) {
            // Map cached compile diagnostics across edits and drop any whose span was edited.
            const maxLen = update.startState.doc.length;
            for (const item of compileTrackedRef.current) {
              if (item.touched) continue;
              const touchFrom = Math.max(0, item.from - 1);
              const touchTo = Math.min(maxLen, item.to + 1);
              if (update.changes.touchesRange(touchFrom, touchTo)) {
                item.touched = true;
              } else {
                item.from = update.changes.mapPos(item.from, 1);
                item.to = update.changes.mapPos(item.to, -1);
              }
            }
            // Local edits carry a user event; changes from collaborators do not.
            if (update.transactions.some((tr) => tr.annotation(Transaction.userEvent) !== undefined)) {
              cb.current.onLocalEdit();
            }
            window.clearTimeout(textTimer);
            textTimer = window.setTimeout(() => {
              cb.current.onText(update.state.doc.toString());
              if (viewRef.current) runLiveLintRef.current(viewRef.current);
            }, 300);
          }
          if (update.selectionSet || update.docChanged) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            cb.current.onCursor(line.number, head - line.from);
            if (!update.docChanged && suppressedCursorRef.current !== null && head !== suppressedCursorRef.current) {
              if (viewRef.current) runLiveLintRef.current(viewRef.current);
            }
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host.current! });
    viewRef.current = view;

    const makeTarget = (from: number, to: number, whole: boolean): EditTarget => {
      const { doc } = view.state;
      const target: EditTarget = {
        whole,
        from,
        to,
        text: doc.sliceString(from, to),
        fromLine: doc.lineAt(from).number,
        toLine: doc.lineAt(to).number,
        lines: doc.lines,
      };
      tracked = { target, changes: ChangeSet.empty(doc.length) };
      return target;
    };

    const handle: EditorHandle = {
      target() {
        const { doc, selection } = view.state;
        const sel = selection.main;
        let from = 0;
        let to = doc.length;
        if (!sel.empty) {
          // Whole lines; a selection that ends at the very start of a line leaves that line out.
          const end = doc.lineAt(sel.to).from === sel.to ? sel.to - 1 : sel.to;
          from = doc.lineAt(sel.from).from;
          to = doc.lineAt(end).to;
        }
        return makeTarget(from, to, sel.empty);
      },
      targetRange(fromLine, toLine) {
        const { doc } = view.state;
        const a = Math.min(Math.max(1, fromLine), doc.lines);
        const b = Math.min(Math.max(a, toLine), doc.lines);
        return makeTarget(doc.line(a).from, doc.line(b).to, a === 1 && b === doc.lines);
      },
      apply(target, text) {
        if (!tracked || tracked.target !== target) return 'gone';
        const { changes } = tracked;
        if (changes.touchesRange(target.from, target.to)) return 'changed';
        tracked = null;
        // Nothing touched the target, so edits elsewhere only shifted it.
        const start = changes.mapPos(target.from);
        const hunks = hunksOf(diffLines(target.text, text));
        if (!hunks.length) return 'applied';
        let shift = 0;
        let first = -1;
        let last = start;
        for (const h of hunks) {
          if (first < 0) first = start + h.from;
          shift += h.insert.length - (h.to - h.from);
          last = start + h.to + shift;
        }
        view.dispatch({
          changes: hunks.map((h) => ({ from: start + h.from, to: start + h.to, insert: h.insert })),
          // Select what changed, so it is easy to find (and Ctrl+Z undoes it in one step).
          selection: { anchor: first, head: last },
          scrollIntoView: true,
          userEvent: 'input.assistant',
        });
        return 'applied';
      },
      append(text) {
        const doc = view.state.doc;
        const raw = doc.toString();
        const needsLead = raw.length > 0 ? (raw.endsWith('\n\n') ? '' : raw.endsWith('\n') ? '\n' : '\n\n') : '';
        const insert = needsLead + text.trimEnd() + '\n';
        const pos = doc.length;
        view.dispatch({
          changes: { from: pos, to: pos, insert },
          selection: { anchor: pos + needsLead.length },
          scrollIntoView: true,
          userEvent: 'input.bib',
        });
        view.focus();
      },
      focus: () => view.focus(),
    };
    if (props.handle) props.handle.current = handle;

    return () => {
      savedViewState.set(stateKey, {
        pos: view.state.selection.main.head,
        scrollTop: view.scrollDOM.scrollTop,
      });
      window.clearTimeout(textTimer);
      if (props.handle?.current === handle) props.handle.current = null;
      viewRef.current = null;
      view.destroy();
      provider.destroy();
      ydoc.destroy();
    };
    // The editor is rebuilt only when switching files (or user identity).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.projectId, props.filePath, props.user.name, props.user.color, props.readOnly]);

  // Show live syntax/project diagnostics merged with unedited compile errors/warnings.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !synced) return;
    if (prevDiagRef.current.diagnostics !== props.diagnostics || !prevDiagRef.current.synced) {
      prevDiagRef.current = { diagnostics: props.diagnostics, synced };
      const doc = view.state.doc;
      compileTrackedRef.current = props.diagnostics
        .filter((e) => e.line !== null && e.line >= 1 && e.line <= doc.lines)
        .map((e) => {
          const line = doc.line(e.line!);
          const span = diagnosticSpan(line, e);
          return { from: span.from, to: span.to, exact: span.exact, entry: e, touched: false };
        });
    }
    runLiveLintRef.current(view);
  }, [props.diagnostics, props.symbolsVersion, props.symbols, synced, settings.liveLint]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        wrapCompRef.current.reconfigure(settings.editorWordWrap ? EditorView.lineWrapping : []),
        indentCompRef.current.reconfigure(indentUnit.of(settings.editorTabSize === 4 ? '    ' : '  ')),
      ],
    });
  }, [settings.editorWordWrap, settings.editorTabSize]);

  // Jump to a line (from the log, outline or SyncTeX) or restore saved cursor/scroll once synced.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !synced) return;
    const stateKey = `${props.projectId}:${props.filePath}`;
    if (props.jump) {
      restoredKeyRef.current = stateKey;
      const n = Math.min(Math.max(1, props.jump.line), view.state.doc.lines);
      const line = view.state.doc.line(n);
      view.dispatch({
        selection: { anchor: line.from },
        effects: EditorView.scrollIntoView(line.from, { y: 'center' }),
      });
      view.focus();
      return;
    }
    if (restoredKeyRef.current !== stateKey) {
      restoredKeyRef.current = stateKey;
      const saved = savedViewState.get(stateKey);
      if (saved) {
        const pos = Math.min(saved.pos, view.state.doc.length);
        view.dispatch({ selection: { anchor: pos } });
        requestAnimationFrame(() => {
          if (viewRef.current === view) view.scrollDOM.scrollTop = saved.scrollTop;
        });
      }
    }
  }, [props.jump, synced, props.projectId, props.filePath]);

  return (
    <div className="editor-host" ref={host}>
      {!synced && <div className="editor-loading">Loading…</div>}
    </div>
  );
});
