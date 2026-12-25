import { useState } from 'react';
import type { CompileEntry, CompileResult } from '../api';
import { Icon } from './Icon';
import { Slug } from './Marks';
import { copyText } from './Share';
import { useTabs } from './tabKeys';

interface Props {
  result: CompileResult | null;
  /** Merged live + compile entries when available; falls back to `result.entries`. */
  entries?: CompileEntry[];
  onJump: (file: string, line: number) => void;
  onClose: () => void;
  /** Omitted for viewers, who cannot rebuild. */
  onClearCache?: () => void;
  /** Opens the AI assistant pre-loaded to fix this error. */
  onFixWithAi?: (entry: CompileEntry) => void;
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

export function LogPanel({ result, entries: propEntries, onJump, onClose, onClearCache, onFixWithAi }: Props) {
  const [tab, setTab] = useState<'issues' | 'raw'>('issues');
  const [showTypesetting, setShowTypesetting] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const tabs = useTabs(['issues', 'raw'] as const, tab, setTab);
  const entries = propEntries ?? result?.entries ?? [];
  const copyWithBadge = async (id: string, text: string) => {
    await copyText(text);
    setCopiedId(id);
    window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
  };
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
    <div className="log-panel" role="region" aria-label="Compile log">
      <div className="panel-header">
        <div className="log-tabs" role="tablist" aria-label="Compile log">
          <button {...tabs.tab('issues')} className={`tab ${tab === 'issues' ? 'active' : ''}`}>
            Errors & warnings
            {counts.error > 0 && (
              <span className="count count-error" aria-label={`${counts.error} errors`}>
                <Slug level="error" />
                {counts.error}
              </span>
            )}
            {counts.warning > 0 && (
              <span className="count" aria-label={`${counts.warning} warnings`}>
                <Slug level="warning" />
                {counts.warning}
              </span>
            )}
          </button>
          <button {...tabs.tab('raw')} className={`tab ${tab === 'raw' ? 'active' : ''}`}>Raw log</button>
        </div>
        <span className="spacer" />
        {result && <span className="muted small tabular">{(result.durationMs / 1000).toFixed(1)}s</span>}
        {tab === 'raw' && result && (
          <button
            type="button"
            className="btn-small"
            onClick={() => void copyWithBadge('raw', result.log || result.output)}
            title="Copy raw TeX log"
          >
            <Icon name={copiedId === 'raw' ? 'check' : 'copy'} size={12} />
            {copiedId === 'raw' ? 'Copied' : 'Copy log'}
          </button>
        )}
        {onClearCache && (
          <button className="btn-small" onClick={onClearCache} title="Delete auxiliary files (.aux, .toc…) and recompile from scratch">Clear cache</button>
        )}
        <button className="icon-btn" onClick={onClose} aria-label="Close log">
          <Icon name="close" />
        </button>
      </div>
      {/* The raw log has nothing to focus, so the panel itself takes the focus to be scrolled. */}
      <div className="log-body" {...tabs.panel} tabIndex={tab === 'raw' ? 0 : undefined}>
        {!result && entries.length === 0 && tab === 'issues' && (
          <div className="muted pad">No syntax errors detected. Compile to build the PDF and check full TeX output.</div>
        )}
        {(result || entries.length > 0) && tab === 'issues' && (
          <>
            {visible.length === 0 && (
              <div className="log-ok">
                <Icon name="check" /> No errors or warnings.
              </div>
            )}
            {visible.map((e, i) => {
              const hint = e.level === 'error' ? hintFor(e.message) : null;
              const canJump = e.file !== null && e.line !== null;
              return (
                <div
                  key={i}
                  role={canJump ? 'button' : undefined}
                  tabIndex={canJump ? 0 : undefined}
                  className={`log-entry log-${e.level} ${canJump ? 'clickable' : ''}`}
                  onClick={canJump ? () => onJump(e.file!, e.line!) : undefined}
                  onKeyDown={
                    canJump
                      ? (ev) => {
                          if (ev.key === 'Enter' || ev.key === ' ') {
                            ev.preventDefault();
                            onJump(e.file!, e.line!);
                          }
                        }
                      : undefined
                  }
                >
                  <span className="log-entry-head">
                    <Slug level={e.level} />
                    <span className="log-level">{LEVEL_LABEL[e.level]}</span>
                    {e.file && (
                      <span className="log-loc">
                        {e.file}
                        {e.line !== null && `:${e.line}`}
                      </span>
                    )}
                    {canJump && <span className="log-jump">Go to line</span>}
                    <button
                      type="button"
                      className="icon-btn log-copy-btn"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        const loc = e.file ? `${e.file}${e.line !== null ? `:${e.line}` : ''}: ` : '';
                        void copyWithBadge(`e:${i}`, `${loc}${e.message}${e.content ? `\n${e.content}` : ''}`);
                      }}
                      aria-label="Copy message"
                      title="Copy error message"
                    >
                      <Icon name={copiedId === `e:${i}` ? 'check' : 'copy'} size={12} />
                    </button>
                    {e.level === 'error' && onFixWithAi && (
                      <button
                        type="button"
                        className="btn-small log-fix-btn"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          onFixWithAi(e);
                        }}
                        title="Ask the AI assistant to fix this error"
                      >
                        <Icon name="sparkle" size={12} />
                        Fix with AI
                      </button>
                    )}
                  </span>
                  <span className="log-message">{e.message}</span>
                  {hint && (
                    <span className="log-hint">
                      <Icon name="bulb" size={14} /> {hint}
                    </span>
                  )}
                  {e.content && <span className="log-context">{e.content}</span>}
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
        {tab === 'raw' && (
          result
            ? <pre className="log-raw">{result.log || result.output}</pre>
            : <div className="muted pad">Compile to see the raw TeX log.</div>
        )}
      </div>
    </div>
  );
}
