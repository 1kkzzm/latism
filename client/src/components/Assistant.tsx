import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type AssistEvent, type CompileEntry } from '../api';
import { diffLines, type DiffLine } from '../diff';
import type { EditTarget } from './Editor';
import { Modal } from './Dialog';
import { Icon } from './Icon';

/** Same limit as the server: about 40k tokens. */
const MAX_CHARS = 150_000;

const PRESETS = [
  {
    label: 'Tidy formatting',
    instruction:
      'Tidy the LaTeX source without changing the text: indent environment bodies by two spaces, put each \\begin, \\end and sectioning command on its own line, keep one blank line between paragraphs, align the & columns of tables and remove trailing spaces.',
  },
  {
    label: 'Convert to LaTeX',
    instruction:
      'Turn this plain text or Markdown into well-structured LaTeX: sections, itemize/enumerate lists, \\textbf/\\emph, tabular tables and equation/align environments. Escape special characters such as %, &, _ and #.',
  },
];
const FIX_PRESET = {
  label: 'Fix compile errors',
  instruction: 'Fix the compile errors listed above, with the smallest change that solves each one.',
};

type Phase =
  | { name: 'compose' }
  | { name: 'running'; started: number; thinking: boolean; output: string; fallback?: string }
  | { name: 'review'; text: string; note: string; model: string | null }
  | { name: 'error'; message: string };

interface Props {
  projectId: string;
  file: string;
  target: EditTarget;
  /** Errors from the last compile in this file. */
  errors: CompileEntry[];
  /** Extra errors (e.g. from clicking Fix with AI on a log line without a mapped line number). */
  extraErrors?: CompileEntry[];
  /** Optional preset instruction (e.g. from "Fix with AI"). */
  initialInstruction?: string;
  /** Start rewriting immediately on open. */
  autoRun?: boolean;
  /** Writes the new text into the document; see EditorHandle.apply. */
  onApply: (text: string) => 'applied' | 'changed' | 'gone';
  onClose: () => void;
}

/** What the model has written so far, without the reply markup around the new text. */
function visibleOutput(raw: string): string {
  const start = raw.indexOf('<latex>');
  const body = start === -1 ? raw : raw.slice(start + '<latex>'.length).replace(/^\n/, '');
  const end = body.indexOf('</latex>');
  return end === -1 ? body : body.slice(0, end);
}

export function AssistantDialog({
  projectId,
  file,
  target,
  errors,
  extraErrors,
  initialInstruction,
  autoRun,
  onApply,
  onClose,
}: Props) {
  const [instruction, setInstruction] = useState(initialInstruction ?? '');
  const [phase, setPhase] = useState<Phase>({ name: 'compose' });
  const [applyError, setApplyError] = useState<string | null>(null);
  const [, tick] = useState(0);
  const abort = useRef<AbortController | null>(null);
  const stream = useRef<HTMLPreElement>(null);

  // Errors inside the target only; plus any explicit error picked from the compile log.
  const relevant = useMemo(() => {
    const inside = errors.filter(
      (e) => e.level === 'error' && (target.whole || (e.line !== null && e.line >= target.fromLine && e.line <= target.toLine)),
    );
    const seen = new Set(inside.map((e) => `${e.line ?? ''}:${e.message}`));
    for (const extra of extraErrors ?? []) {
      const k = `${extra.line ?? ''}:${extra.message}`;
      if (!seen.has(k)) {
        seen.add(k);
        inside.push(extra);
      }
    }
    return inside;
  }, [errors, extraErrors, target]);
  const presets = relevant.length ? [...PRESETS, FIX_PRESET] : PRESETS;
  const tooLong = target.text.length > MAX_CHARS;

  useEffect(() => () => abort.current?.abort(), []);

  // Elapsed time while the model works; the live output follows its end.
  const running = phase.name === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const output = phase.name === 'running' ? phase.output : '';
  useEffect(() => {
    const el = stream.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [output]);

  const run = async (override?: string) => {
    const textPrompt = (override ?? instruction).trim();
    if (!textPrompt || tooLong || running) return;
    const controller = new AbortController();
    abort.current = controller;
    setApplyError(null);
    setPhase({ name: 'running', started: Date.now(), thinking: false, output: '' });
    const onEvent = (e: AssistEvent) => {
      if (e.type === 'thinking') setPhase((p) => (p.name === 'running' ? { ...p, thinking: true } : p));
      else if (e.type === 'fallback') setPhase((p) => (p.name === 'running' ? { ...p, thinking: false, fallback: e.model } : p));
      else if (e.type === 'delta') setPhase((p) => (p.name === 'running' ? { ...p, output: p.output + e.text } : p));
      else if (e.type === 'done') setPhase({ name: 'review', text: e.text, note: e.note, model: e.model });
      else setPhase({ name: 'error', message: e.message });
    };
    try {
      await api.assist(
        projectId,
        {
          instruction: textPrompt,
          file,
          text: target.text,
          lines: target.whole ? undefined : { from: target.fromLine, to: target.toLine, total: target.lines },
          errors: relevant.map((e) => ({ line: e.line, message: e.message })),
        },
        onEvent,
        controller.signal,
      );
    } catch (err) {
      if (!controller.signal.aborted) setPhase({ name: 'error', message: (err as Error).message });
    }
  };

  useEffect(() => {
    if (autoRun && initialInstruction) void run(initialInstruction);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stop = () => {
    abort.current?.abort();
    setPhase({ name: 'compose' });
  };

  const apply = (text: string) => {
    const result = onApply(text);
    if (result === 'applied') return onClose();
    setApplyError(
      result === 'changed'
        ? 'Someone edited this part while the assistant was working, so this version is out of date. Run it again.'
        : 'The file was reopened in the meantime. Run the assistant again.',
    );
  };

  const scope =
    target.whole && target.lines > 1
      ? `All ${target.lines} lines`
      : target.fromLine === target.toLine
        ? `Line ${target.fromLine}`
        : `Lines ${target.fromLine}–${target.toLine}`;

  return (
    <Modal title="Assistant" onClose={onClose} wide>
      <p className="assist-scope">
        {scope} of <span className="assist-file">{file}</span>
        {target.whole && <span className="muted"> · select text first to work on part of it</span>}
      </p>

      {phase.name === 'compose' && (
        <>
          <label className="field-label" htmlFor="assist-instruction">What should change</label>
          <div className="assist-presets">
            {presets.map((p) => (
              <button
                key={p.label}
                type="button"
                className={`btn-small ${instruction === p.instruction ? 'active' : ''}`}
                aria-pressed={instruction === p.instruction}
                onClick={() => setInstruction(p.instruction)}
              >
                {p.label}
                {p === FIX_PRESET && <span className="tabular">({relevant.length})</span>}
              </button>
            ))}
          </div>
          <textarea
            id="assist-instruction"
            className="text-input assist-instruction"
            rows={3}
            autoFocus
            placeholder="Describe the change, e.g. “Turn this list into a table with booktabs” or “Dịch đoạn này sang tiếng Anh”"
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void run();
              }
            }}
          />
          {tooLong ? (
            <p className="error-text small" role="alert">
              This is too long for the assistant ({Math.round(target.text.length / 1000)}k characters, at most{' '}
              {MAX_CHARS / 1000}k). Select a smaller part of the file.
            </p>
          ) : (
            <p className="muted small assist-note">
              The assistant sees only this part and the preamble. Nothing changes until you apply its version.
            </p>
          )}
          <div className="dialog-actions">
            <button className="btn" onClick={onClose}>Cancel</button>
            <button className="btn btn-primary" onClick={() => void run()} disabled={!instruction.trim() || tooLong} title="Enter (Shift+Enter for new line)">
              <Icon name="sparkle" />
              Rewrite
            </button>
          </div>
        </>
      )}

      {phase.name === 'running' && (
        <>
          <div className="assist-status" role="status">
            <span className="spinner" aria-hidden="true" />
            <span>
              {phase.output
                ? 'Writing…'
                : phase.thinking
                  ? 'Thinking…'
                  : phase.fallback
                    ? `The model is busy, trying ${phase.fallback}…`
                    : 'Starting…'}
            </span>
            <span className="tabular">{Math.floor((Date.now() - phase.started) / 1000)} s</span>
            {phase.output && <span className="tabular">{(visibleOutput(phase.output).length / 1000).toFixed(1)}k characters</span>}
          </div>
          <pre ref={stream} className="assist-stream" aria-label="The assistant's text so far">
            {visibleOutput(phase.output)}
          </pre>
          <div className="dialog-actions">
            <button className="btn" onClick={stop}>Stop</button>
          </div>
        </>
      )}

      {phase.name === 'review' && (
        <Review
          original={target.text}
          firstLine={target.fromLine}
          text={phase.text}
          note={phase.note}
          model={phase.model}
          applyError={applyError}
          onBack={() => setPhase({ name: 'compose' })}
          onDiscard={onClose}
          onApply={() => apply(phase.text)}
        />
      )}

      {phase.name === 'error' && (
        <>
          <p className="error-text" role="alert">{phase.message}</p>
          <div className="dialog-actions">
            <button className="btn" onClick={onClose}>Close</button>
            <button className="btn btn-primary" onClick={() => setPhase({ name: 'compose' })}>Try again</button>
          </div>
        </>
      )}
    </Modal>
  );
}

function Review(props: {
  original: string;
  firstLine: number;
  text: string;
  note: string;
  model: string | null;
  applyError: string | null;
  onBack: () => void;
  onDiscard: () => void;
  onApply: () => void;
}) {
  const diff = useMemo(() => diffLines(props.original, props.text), [props.original, props.text]);
  const added = diff.filter((l) => l.kind === 'add').length;
  const removed = diff.filter((l) => l.kind === 'del').length;
  const changed = added + removed > 0;
  return (
    <>
      {props.note && <p className="dialog-message">{props.note}</p>}
      <div className="assist-stats small">
        {changed ? (
          <span className="tabular">
            +{added} −{removed} {added + removed === 1 ? 'line' : 'lines'}
          </span>
        ) : (
          <span>No changes: the assistant left this part as it was.</span>
        )}
        {props.model && <span className="muted">{props.model}</span>}
      </div>
      {changed && <DiffView diff={diff} firstLine={props.firstLine} />}
      {props.applyError && <p className="error-text small" role="alert">{props.applyError}</p>}
      <div className="dialog-actions">
        <button className="link-btn assist-back" onClick={props.onBack}>Change the instruction</button>
        <span className="spacer" />
        <button className="btn" onClick={props.onDiscard}>Discard</button>
        <button className="btn btn-primary" onClick={props.onApply} disabled={!changed || !!props.applyError}>
          <Icon name="check" />
          Apply
        </button>
      </div>
    </>
  );
}

/** Unchanged lines kept around each change; longer unchanged runs fold into one row. */
const CONTEXT = 3;

type Row = { kind: DiffLine['kind']; text: string; no: number } | { kind: 'gap'; count: number };

function DiffView({ diff, firstLine }: { diff: DiffLine[]; firstLine: number }) {
  const rows = useMemo(() => {
    // Line numbers as in the file: removed lines by their old number, the others by their new one.
    const numbered: Row[] = [];
    let oldNo = firstLine;
    let newNo = firstLine;
    for (const l of diff) {
      numbered.push({ kind: l.kind, text: l.text.replace(/\n$/, ''), no: l.kind === 'del' ? oldNo : newNo });
      if (l.kind !== 'add') oldNo++;
      if (l.kind !== 'del') newNo++;
    }
    const out: Row[] = [];
    for (let i = 0; i < numbered.length; ) {
      if (numbered[i].kind !== 'same') {
        out.push(numbered[i++]);
        continue;
      }
      let j = i;
      while (j < numbered.length && numbered[j].kind === 'same') j++;
      const keepStart = i === 0 ? 0 : CONTEXT;
      const keepEnd = j === numbered.length ? 0 : CONTEXT;
      if (j - i > keepStart + keepEnd + 1) {
        out.push(...numbered.slice(i, i + keepStart), { kind: 'gap', count: j - i - keepStart - keepEnd }, ...numbered.slice(j - keepEnd, j));
      } else {
        out.push(...numbered.slice(i, j));
      }
      i = j;
    }
    return out;
  }, [diff, firstLine]);

  return (
    <div className="diff" role="region" aria-label="Changes" tabIndex={0}>
      {rows.map((r, i) =>
        r.kind === 'gap' ? (
          <div key={i} className="diff-gap">
            {r.count} unchanged {r.count === 1 ? 'line' : 'lines'}
          </div>
        ) : (
          <div key={i} className={`diff-row diff-${r.kind}`}>
            <span className="diff-no">{r.no}</span>
            <span className="diff-sign" aria-hidden="true">{r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : ''}</span>
            <span className="diff-text">
              {r.kind !== 'same' && <span className="sr-only">{r.kind === 'add' ? 'Added: ' : 'Removed: '}</span>}
              {r.text || ' '}
            </span>
          </div>
        ),
      )}
    </div>
  );
}
