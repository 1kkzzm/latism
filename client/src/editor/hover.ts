/**
 * Hover preview tooltips in the LaTeX editor:
 * - \ref{...} / \eqref{...}: shows the target file, line, context snippet and equation preview
 * - \cite{...}: shows paper title, authors, year and venue from .bib / \bibitem
 * - \includegraphics{...}: shows a thumbnail preview of the referenced image
 * - $...$, $$...$$, \[...\], equation/align blocks: renders live KaTeX math preview
 */
import type { Extension } from '@codemirror/state';
import { hoverTooltip, type EditorView, type Tooltip } from '@codemirror/view';
import 'katex/dist/katex.min.css';
import { rawUrl } from '../api';
import { renderPdfPageToCanvas } from '../pdfThumb';
import type { ProjectSymbols } from './latex';

type KatexModule = typeof import('katex');
let katexMod: KatexModule | null = null;
let katexLoading: Promise<KatexModule> | null = null;

async function loadKatex(): Promise<KatexModule> {
  if (katexMod) return katexMod;
  katexLoading ??= import('katex').then((m) => (katexMod = (m as unknown as { default?: KatexModule }).default ?? m));
  return katexLoading;
}

const MAX_SCAN_RADIUS = 2500;
const WEB_IMAGE_RE = /\.(png|jpe?g|gif|webp|svg)$/i;
const PREVIEWABLE_ASSET_RE = /\.(png|jpe?g|gif|webp|svg|pdf)$/i;
const IMAGE_CANDIDATE_EXTS = ['', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.pdf'];

function inComment(view: EditorView, pos: number): boolean {
  const line = view.state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  return /(^|[^\\])%/.test(before);
}

function matchSpanAround(lineText: string, lineFrom: number, pos: number, re: RegExp): { match: RegExpExecArray; from: number; to: number } | null {
  const offset = pos - lineFrom;
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(lineText)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (offset >= start && offset <= end) return { match: m, from: lineFrom + start, to: lineFrom + end };
  }
  return null;
}

function resolvePreviewAsset(target: string, files: string[]): string | null {
  const clean = target.trim().replace(/^\.\//, '');
  if (!clean) return null;
  const set = new Map(files.map((f) => [f.toLowerCase(), f]));
  for (const ext of IMAGE_CANDIDATE_EXTS) {
    const exact = set.get((clean + ext).toLowerCase());
    if (exact && PREVIEWABLE_ASSET_RE.test(exact)) return exact;
    const inImages = set.get((`images/${clean}${ext}`).toLowerCase());
    if (inImages && PREVIEWABLE_ASSET_RE.test(inImages)) return inImages;
  }
  const base = clean.split('/').pop()!.toLowerCase();
  return (
    files.find(
      (f) =>
        PREVIEWABLE_ASSET_RE.test(f) &&
        (f.toLowerCase().endsWith(`/${base}`) || f.toLowerCase().replace(/\.[^.]+$/, '').endsWith(`/${base}`)),
    ) ?? null
  );
}

function cleanMathForKatex(raw: string): { expr: string; displayMode: boolean } | null {
  let s = raw.trim();
  let displayMode = false;
  if (s.startsWith('$$') && s.endsWith('$$')) {
    displayMode = true;
    s = s.slice(2, -2);
  } else if (s.startsWith('\\[') && s.endsWith('\\]')) {
    displayMode = true;
    s = s.slice(2, -2);
  } else if (s.startsWith('\\(') && s.endsWith('\\)')) {
    s = s.slice(2, -2);
  } else if (s.startsWith('$') && s.endsWith('$')) {
    s = s.slice(1, -1);
  } else {
    const envM = /^\\begin\{(equation\*?|align\*?|gather\*?|multline\*?|cases|pmatrix|bmatrix|vmatrix)\}([\s\S]*)\\end\{\1\}$/.exec(s);
    if (!envM) return null;
    displayMode = true;
    const env = envM[1];
    const inner = envM[2];
    if (env === 'equation' || env === 'equation*') s = inner;
    else if (env === 'align' || env === 'align*') s = `\\begin{aligned}${inner}\\end{aligned}`;
    else if (env === 'gather' || env === 'gather*' || env === 'multline' || env === 'multline*') s = `\\begin{gathered}${inner}\\end{gathered}`;
    else s = `\\begin{${env}}${inner}\\end{${env}}`;
  }
  s = s.replace(/\\label\{[^}]*\}/g, '').replace(/\\nonumber/g, '').replace(/\\notag/g, '').trim();
  return s ? { expr: s, displayMode } : null;
}

function findEnclosingMath(view: EditorView, pos: number): { from: number; to: number; expr: string; displayMode: boolean } | null {
  const doc = view.state.doc;
  const start = Math.max(0, pos - MAX_SCAN_RADIUS);
  const end = Math.min(doc.length, pos + MAX_SCAN_RADIUS);
  const slice = doc.sliceString(start, end);
  const rel = pos - start;

  // Multi-line display environments & $$...$$ / \[...\] / \(...\) / $...$
  const patterns = [
    /\\begin\{(equation\*?|align\*?|gather\*?|multline\*?|cases|pmatrix|bmatrix|vmatrix)\}[\s\S]*?\\end\{\1\}/g,
    /\$\$[\s\S]*?\$\$/g,
    /\\\[[\s\S]*?\\\]/g,
    /\\\([\s\S]*?\\\)/g,
    /(?<!\\)\$(?!\$)([^$\n]+?)(?<!\\)\$/g,
  ];
  for (const re of patterns) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(slice)) !== null) {
      if (rel >= m.index && rel <= m.index + m[0].length) {
        const parsed = cleanMathForKatex(m[0]);
        if (parsed) return { from: start + m.index, to: start + m.index + m[0].length, ...parsed };
      }
    }
  }
  return null;
}

function cardHeader(titleText: string, actionLabel?: string, onAction?: () => void): HTMLElement {
  const head = document.createElement('div');
  head.className = 'cm-latex-hover-head';
  const title = document.createElement('span');
  title.className = 'cm-latex-hover-loc';
  title.textContent = titleText;
  head.appendChild(title);
  if (actionLabel && onAction) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cm-latex-hover-btn';
    btn.textContent = actionLabel;
    btn.onclick = onAction;
    head.appendChild(btn);
  }
  return head;
}

export function latexHover(opts: {
  projectId: string;
  currentFile: () => string;
  getSymbols: () => ProjectSymbols;
  onJump?: (file: string, line: number) => void;
}): Extension {
  return hoverTooltip(
    async (view, pos): Promise<Tooltip | null> => {
      if (inComment(view, pos)) return null;
      const line = view.state.doc.lineAt(pos);
      const symbols = opts.getSymbols();

      // 1. \ref{...} / \eqref{...} / ...
      const refHit = matchSpanAround(line.text, line.from, pos, /\\(?:ref|eqref|autoref|cref|Cref|pageref|nameref)\{([^}\s]+)\}/g);
      if (refHit) {
        const key = refHit.match[1];
        let detail = symbols.labelDetails?.[key];
        if (!detail) {
          const localText = view.state.doc.toString();
          const lm = new RegExp(`\\\\label\\{${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\}`).exec(localText);
          if (lm) {
            const targetLine = view.state.doc.lineAt(lm.index);
            const lines: string[] = [];
            for (let n = Math.max(1, targetLine.number - 2); n <= Math.min(view.state.doc.lines, targetLine.number + 2); n++) {
              lines.push(view.state.doc.line(n).text);
            }
            detail = { file: opts.currentFile(), line: targetLine.number, context: lines.join('\n').trim() };
          }
        }
        return {
          pos: refHit.from,
          end: refHit.to,
          above: true,
          create() {
            const dom = document.createElement('div');
            dom.className = 'cm-latex-hover';
            if (!detail) {
              dom.appendChild(cardHeader(`\\label{${key}} not found`));
              return { dom };
            }
            dom.appendChild(
              cardHeader(
                `${detail.file}:${detail.line}`,
                opts.onJump ? 'Go to label' : undefined,
                opts.onJump ? () => opts.onJump!(detail!.file, detail!.line) : undefined,
              ),
            );
            const pre = document.createElement('pre');
            pre.className = 'cm-latex-hover-code';
            pre.textContent = detail.context;
            dom.appendChild(pre);
            return { dom };
          },
        };
      }

      // 2. \cite{a, b}
      const citeHit = matchSpanAround(line.text, line.from, pos, /\\(?:cite|citep|citet|parencite|textcite|autocite|nocite)(?:\[[^\]]*\])*\{([^}]+)\}/g);
      if (citeHit) {
        const insideStart = citeHit.from + citeHit.match[0].indexOf('{') + 1;
        const inner = citeHit.match[1];
        let key: string | null = null;
        let curStart = 0;
        for (const part of inner.split(',')) {
          const partEnd = curStart + part.length;
          if (pos >= insideStart + curStart && pos <= insideStart + partEnd) {
            key = part.trim();
            break;
          }
          curStart = partEnd + 1;
        }
        if (key) {
          const detail = symbols.citationDetails?.[key];
          const k = key;
          return {
            pos: citeHit.from,
            end: citeHit.to,
            above: true,
            create() {
              const dom = document.createElement('div');
              dom.className = 'cm-latex-hover';
              if (!detail) {
                dom.appendChild(cardHeader(`@${k} — not found in .bib`));
                return { dom };
              }
              dom.appendChild(
                cardHeader(
                  `${detail.file}:${detail.line}${detail.type ? ` · @${detail.type}` : ''}`,
                  opts.onJump ? 'Open in .bib' : undefined,
                  opts.onJump ? () => opts.onJump!(detail.file, detail.line) : undefined,
                ),
              );
              if (detail.title) {
                const t = document.createElement('div');
                t.className = 'cm-latex-hover-title';
                t.textContent = detail.title;
                dom.appendChild(t);
              }
              if (detail.author || detail.year) {
                const a = document.createElement('div');
                a.className = 'cm-latex-hover-meta';
                a.textContent = [detail.author, detail.year].filter(Boolean).join(' · ');
                dom.appendChild(a);
              }
              if (detail.venue) {
                const v = document.createElement('div');
                v.className = 'cm-latex-hover-venue';
                v.textContent = detail.venue;
                dom.appendChild(v);
              }
              return { dom };
            },
          };
        }
      }

      // 3. \includegraphics[...]{image|pdf} / \includepdf[...]{pdf}
      const imgHit = matchSpanAround(line.text, line.from, pos, /\\(?:includegraphics|includepdf)(?:\[[^\]]*\])?\{([^}\s]+)\}/g);
      if (imgHit) {
        const resolved = resolvePreviewAsset(imgHit.match[1], symbols.files);
        if (resolved) {
          if (!WEB_IMAGE_RE.test(resolved)) {
            return {
              pos: imgHit.from,
              end: imgHit.to,
              above: true,
              create() {
                const ac = new AbortController();
                const dom = document.createElement('div');
                dom.className = 'cm-latex-hover';
                dom.appendChild(
                  cardHeader(
                    resolved,
                    opts.onJump ? 'Open PDF' : undefined,
                    opts.onJump ? () => opts.onJump!(resolved, 0) : undefined,
                  ),
                );
                const canvas = document.createElement('canvas');
                canvas.className = 'cm-latex-hover-pdf';
                canvas.hidden = true;
                const status = document.createElement('div');
                status.className = 'cm-latex-hover-pdf-meta';
                status.textContent = 'Loading preview…';
                dom.appendChild(canvas);
                dom.appendChild(status);

                void renderPdfPageToCanvas(rawUrl(opts.projectId, resolved), canvas, {
                  page: 1,
                  maxWidth: 260,
                  maxHeight: 200,
                  signal: ac.signal,
                })
                  .then(({ numPages }) => {
                    if (ac.signal.aborted) return;
                    canvas.hidden = false;
                    if (numPages > 1) status.textContent = `Page 1 of ${numPages}`;
                    else status.remove();
                  })
                  .catch(() => {
                    if (ac.signal.aborted) return;
                    status.textContent = 'Click Open PDF to view';
                  });

                return { dom, destroy: () => ac.abort() };
              },
            };
          }
          return {
            pos: imgHit.from,
            end: imgHit.to,
            above: true,
            create() {
              const dom = document.createElement('div');
              dom.className = 'cm-latex-hover';
              dom.appendChild(cardHeader(resolved));
              const img = document.createElement('img');
              img.className = 'cm-latex-hover-img';
              img.src = rawUrl(opts.projectId, resolved);
              img.alt = resolved;
              dom.appendChild(img);
              return { dom };
            },
          };
        }
      }

      // 4. Math preview ($...$, $$...$$, \[...\], equation/align)
      const mathHit = findEnclosingMath(view, pos);
      if (mathHit) {
        const katex = await loadKatex();
        const html = katex.renderToString(mathHit.expr, {
          displayMode: mathHit.displayMode,
          throwOnError: false,
          strict: false,
        });
        return {
          pos: mathHit.from,
          end: mathHit.to,
          above: true,
          create() {
            const dom = document.createElement('div');
            dom.className = 'cm-latex-hover cm-latex-hover-math-card';
            const math = document.createElement('div');
            math.className = 'cm-latex-hover-math';
            math.innerHTML = html;
            dom.appendChild(math);
            return { dom };
          },
        };
      }

      return null;
    },
    { hoverTime: 280 },
  );
}
