import { useState } from 'react';
import type { CompileEntry, CompileResult } from '../api';

interface Props {
  result: CompileResult | null;
  onJump: (file: string, line: number) => void;
  onClose: () => void;
  onClearCache: () => void;
}

const LEVEL_LABEL: Record<CompileEntry['level'], string> = {
  error: 'Error',
  warning: 'Warning',
  typesetting: 'Typesetting',
};

/** Short hints for the most common errors. */
function hintFor(message: string): string | null {
  if (/Undefined control sequence/i.test(message)) return 'Unknown command: check the spelling or a missing \\usepackage.';
  if (/File `.*' not found/i.test(message)) return 'File not found: check the name/path or upload the file to the project.';
  if (/Missing \$ inserted/i.test(message)) return 'Math symbol outside math mode: wrap it in $...$, or escape _ ^ as \\_ \\^.';
  if (/Environment .* undefined/i.test(message)) return 'Unknown environment: is a package missing?';
  if (/\\begin\{.*\} on input line .* ended by \\end/i.test(message)) return '\\begin and \\end do not match.';
  if (/Missing } inserted|Extra }|Missing \{ inserted/i.test(message)) return 'Unbalanced braces { }.';
  if (/Citation .* undefined/i.test(message)) return 'Citation key not found in the .bib file (or a recompile is needed).';
  if (/Reference .* undefined/i.test(message)) return 'The \\label does not exist (or a recompile is needed).';
  if (/Misplaced alignment tab character &/i.test(message)) return '& is only valid in tables/align; elsewhere write \\&.';
  if (/fontspec.*(cannot be found|not found)/i.test(message)) return 'This font is not installed. Pick another font or use pdfLaTeX.';
  if (/Font .* not loadable|fontspec error/i.test(message)) return 'fontspec requires XeLaTeX or LuaLaTeX: switch the compiler.';
  return null;
}

export function LogPanel({ result, onJump, onClose, onClearCache }: Props) {
  const [tab, setTab] = useState<'issues' | 'raw'>('issues');
  const [showTypesetting, setShowTypesetting] = useState(false);
  const entries = result?.entries ?? [];
  const counts = {
    error: entries.filter((e) => e.level === 'error').length,
    warning: entries.filter((e) => e.level === 'warning').length,
    typesetting: entries.filter((e) => e.level === 'typesetting').length,
  };
  const order = { error: 0, warning: 1, typesetting: 2 };
  const visible = entries
    .filter((e) => e.level !== 'typesetting' || showTypesetting)
    .sort((a, b) => order[a.level] - order[b.level]);

  return (
    <div className="log-panel">
      <div className="panel-header">
        <button className={`tab ${tab === 'issues' ? 'active' : ''}`} onClick={() => setTab('issues')}>
          Errors & warnings
          {counts.error > 0 && <span className="badge badge-error">{counts.error}</span>}
          {counts.warning > 0 && <span className="badge badge-warning">{counts.warning}</span>}
        </button>
        <button className={`tab ${tab === 'raw' ? 'active' : ''}`} onClick={() => setTab('raw')}>Raw log</button>
        <span className="spacer" />
        {result && <span className="muted">{(result.durationMs / 1000).toFixed(1)}s</span>}
        <button className="btn-small" onClick={onClearCache} title="Delete auxiliary files (.aux, .toc…) and recompile from scratch">Clear cache</button>
        <button className="icon-btn" onClick={onClose} aria-label="Close">×</button>
      </div>
      <div className="log-body">
        {!result && <div className="muted pad">Not compiled yet.</div>}
        {result && tab === 'issues' && (
          <>
            {visible.length === 0 && <div className="log-ok">✓ No errors or warnings.</div>}
            {visible.map((e, i) => {
              const hint = e.level === 'error' ? hintFor(e.message) : null;
              const canJump = e.file !== null && e.line !== null;
              return (
                <div
                  key={i}
                  className={`log-entry log-${e.level} ${canJump ? 'clickable' : ''}`}
                  onClick={() => canJump && onJump(e.file!, e.line!)}
                >
                  <div className="log-entry-head">
                    <span className="log-level">{LEVEL_LABEL[e.level]}</span>
                    {e.file && (
                      <span className="log-loc">
                        {e.file}
                        {e.line !== null && `:${e.line}`}
                      </span>
                    )}
                  </div>
                  <div className="log-message">{e.message}</div>
                  {hint && <div className="log-hint">💡 {hint}</div>}
                  {e.content && <pre className="log-context">{e.content}</pre>}
                </div>
              );
            })}
            {counts.typesetting > 0 && (
              <button className="btn-small log-toggle" onClick={() => setShowTypesetting((v) => !v)}>
                {showTypesetting ? 'Hide' : 'Show'} {counts.typesetting} typesetting warnings (Overfull/Underfull)
              </button>
            )}
          </>
        )}
        {result && tab === 'raw' && <pre className="log-raw">{result.log || result.output}</pre>}
      </div>
    </div>
  );
}
