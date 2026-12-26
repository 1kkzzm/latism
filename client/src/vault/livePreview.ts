import { EditorState, Prec, StateEffect, StateField, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap, type DecorationSet } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import katex from 'katex';
import { tokenizeLatexMath, tokenizeWikilink } from '../editor/syntax';
import { parseCallout } from './callouts';
import { INLINE_DISPLAY_MATH, INLINE_MATH, WIKILINK } from './inlineSyntax';
import { isImage, isPdf, linkLabel, noteName, parsePdfPageHeading, parseWikilink } from './links';
import {
  currentMermaidTheme,
  formatMermaidError,
  getCachedMermaidSvg,
  hydrateMermaidBlocks,
  renderMermaidSvg,
  type MermaidTheme,
} from './mermaid';
import { cachedTikzSvg, hydrateTikzBlocks, renderTikzSvg, tikzErrorText, tikzImage } from './tikz';
import { crumbOnce } from '../clientLog';
import { renderPdfPageToCanvas } from '../pdfThumb';

/**
 * Live preview: Markdown shows formatted while you write. Marks (#, **, [[ ]], `...`) are hidden
 * on every line the cursor is not on, and come back as soon as the cursor enters that line.
 *
 * Pure cursor movements across lines update ONLY the affected lines / blocks in O(1) instead of
 * rebuilding decorations for the entire note.
 */

export interface LivePreviewOptions {
  resolve: (target: string) => string | null;
  assetUrl: (path: string) => string;
  relativeAsset: (href: string) => string | null;
  render: (markdown: string) => string;
  /** Changes when `render` would draw the same text differently: it has finished loading, or the files links point to changed. */
  renderVersion?: () => number;
  /** The vault, for drawing ```tikz blocks on the server; without it they stay code. */
  projectId?: () => string | null;
}

// ------------------------------------------------------------ widgets

class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string, readonly width: number | null = null) {
    super();
  }
  eq(other: ImageWidget) {
    return other.src === this.src && other.width === this.width;
  }
  toDOM() {
    crumbOnce('draw image');
    const img = document.createElement('img');
    img.className = 'cm-md-img';
    img.src = this.src;
    img.alt = this.alt;
    if (this.width) img.width = this.width;
    return img;
  }
}

const pdfEmbedAborts = new WeakMap<HTMLElement, AbortController>();

class PdfEmbedWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly target: string,
    readonly heading: string | null,
    readonly page: number | null,
  ) {
    super();
  }
  eq(other: PdfEmbedWidget) {
    return other.src === this.src && other.target === this.target && other.heading === this.heading && other.page === this.page;
  }
  toDOM() {
    crumbOnce('draw pdf embed');
    const wrap = document.createElement('div');
    wrap.className = 'cm-md-pdf';

    const bar = document.createElement('div');
    bar.className = 'cm-md-pdf-bar';

    const badge = document.createElement('span');
    badge.className = 'cm-md-pdf-badge';
    badge.textContent = 'PDF';
    bar.appendChild(badge);

    const title = document.createElement('span');
    title.className = 'cm-md-pdf-title';
    title.textContent = noteName(this.target);
    title.title = this.target;
    bar.appendChild(title);

    const meta = document.createElement('span');
    meta.className = 'cm-md-pdf-meta';
    meta.textContent = this.page ? `Page ${this.page}` : '';
    bar.appendChild(meta);

    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'cm-md-pdf-open cm-wikilink';
    open.textContent = 'Open PDF';
    open.dataset.wikilink = this.target;
    if (this.heading) open.dataset.heading = this.heading;
    bar.appendChild(open);
    wrap.appendChild(bar);

    const body = document.createElement('div');
    body.className = 'cm-md-pdf-body';
    const status = document.createElement('span');
    status.className = 'cm-md-pdf-status';
    status.textContent = 'Loading PDF preview…';
    const canvas = document.createElement('canvas');
    canvas.className = 'cm-md-pdf-canvas';
    canvas.hidden = true;
    body.appendChild(status);
    body.appendChild(canvas);
    wrap.appendChild(body);

    const ac = new AbortController();
    pdfEmbedAborts.set(wrap, ac);
    void renderPdfPageToCanvas(this.src, canvas, {
      page: this.page ?? 1,
      maxWidth: 640,
      maxHeight: 520,
      signal: ac.signal,
    })
      .then(({ numPages, page }) => {
        if (ac.signal.aborted) return;
        status.remove();
        canvas.hidden = false;
        meta.textContent = `Page ${page} / ${numPages}`;
      })
      .catch(() => {
        if (ac.signal.aborted) return;
        status.textContent = 'Preview unavailable — click Open PDF to view.';
      });

    return wrap;
  }
  destroy(dom: HTMLElement) {
    pdfEmbedAborts.get(dom)?.abort();
    pdfEmbedAborts.delete(dom);
  }
}

class MathWidget extends WidgetType {
  constructor(readonly tex: string, readonly display: boolean) {
    super();
  }
  eq(other: MathWidget) {
    return other.tex === this.tex && other.display === this.display;
  }
  toDOM() {
    crumbOnce('draw math');
    const el = document.createElement(this.display ? 'div' : 'span');
    el.className = this.display ? 'cm-md-math-block' : 'cm-md-math';
    katex.render(this.tex, el, { displayMode: this.display, throwOnError: false, trust: false });
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

class TableWidget extends WidgetType {
  constructor(readonly source: string, readonly render: (markdown: string) => string, readonly version: number) {
    super();
  }
  eq(other: TableWidget) {
    return other.source === this.source && other.version === this.version;
  }
  toDOM() {
    crumbOnce('draw table');
    const el = document.createElement('div');
    el.className = 'cm-md-table';
    el.innerHTML = this.render(this.source);
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

/** A callout ("> [!tip] Title") as the reading view shows it. Clicking it goes to its source. */
class CalloutWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly render: (markdown: string) => string,
    readonly version: number,
    readonly projectId: string | null,
    readonly theme: MermaidTheme,
  ) {
    super();
  }
  eq(other: CalloutWidget) {
    return other.source === this.source && other.version === this.version && other.projectId === this.projectId && other.theme === this.theme;
  }
  toDOM(view: EditorView) {
    crumbOnce('draw callout');
    const el = document.createElement('div');
    el.className = 'cm-md-callout note-reading';
    el.innerHTML = this.render(this.source);
    // Folding and images that load change its height. Neither event bubbles.
    for (const type of ['toggle', 'load']) el.addEventListener(type, () => view.requestMeasure(), true);
    const ac = new AbortController();
    mermaidAborts.set(el, ac);
    const drawn = () => !ac.signal.aborted && view.requestMeasure();
    // Diagrams are drawn into elements that are on the page already.
    requestAnimationFrame(() => {
      void hydrateMermaidBlocks(el, this.theme, ac.signal).then(drawn);
      if (this.projectId) void hydrateTikzBlocks(el, this.projectId, ac.signal).then(drawn);
    });
    return el;
  }
  destroy(dom: HTMLElement) {
    mermaidAborts.get(dom)?.abort();
    mermaidAborts.delete(dom);
  }
  ignoreEvent() {
    return false;
  }
}

const mermaidAborts = new WeakMap<HTMLElement, AbortController>();

class MermaidWidget extends WidgetType {
  constructor(readonly source: string, readonly theme: MermaidTheme) {
    super();
  }
  eq(other: MermaidWidget) {
    return other.source === this.source && other.theme === this.theme;
  }
  toDOM(view: EditorView) {
    crumbOnce('draw mermaid');
    const wrap = document.createElement('div');
    wrap.className = 'cm-md-mermaid';
    if (!view.state.readOnly) {
      wrap.dataset.editable = '1';
      const hint = document.createElement('span');
      hint.className = 'cm-md-mermaid-hint';
      hint.textContent = 'Click to edit';
      hint.setAttribute('aria-hidden', 'true');
      wrap.appendChild(hint);
    }

    const cached = getCachedMermaidSvg(this.source, this.theme);
    if (cached !== undefined) {
      const diag = document.createElement('div');
      diag.className = 'mermaid-diagram';
      diag.innerHTML = cached;
      wrap.appendChild(diag);
      return wrap;
    }

    const status = document.createElement('div');
    status.className = 'mermaid-status';
    status.textContent = 'Rendering diagram…';
    wrap.appendChild(status);

    const ac = new AbortController();
    mermaidAborts.set(wrap, ac);
    void renderMermaidSvg(this.source, this.theme)
      .then((svg) => {
        if (ac.signal.aborted) return;
        status.remove();
        const diag = document.createElement('div');
        diag.className = 'mermaid-diagram';
        diag.innerHTML = svg;
        wrap.appendChild(diag);
        view.requestMeasure();
      })
      .catch((err) => {
        if (ac.signal.aborted) return;
        status.remove();
        const errEl = document.createElement('div');
        errEl.className = 'mermaid-error';
        errEl.textContent = `Mermaid syntax error: ${formatMermaidError(err)}`;
        const pre = document.createElement('pre');
        pre.className = 'mermaid-source';
        const codeEl = document.createElement('code');
        codeEl.textContent = this.source;
        pre.appendChild(codeEl);
        wrap.append(errEl, pre);
        view.requestMeasure();
      });

    return wrap;
  }
  destroy(dom: HTMLElement) {
    mermaidAborts.get(dom)?.abort();
    mermaidAborts.delete(dom);
  }
  ignoreEvent() {
    return false;
  }
}

class TikzWidget extends WidgetType {
  constructor(readonly source: string, readonly projectId: string, readonly theme: MermaidTheme) {
    super();
  }
  eq(other: TikzWidget) {
    return other.source === this.source && other.projectId === this.projectId && other.theme === this.theme;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement('div');
    wrap.className = 'cm-md-mermaid cm-md-tikz';
    if (!view.state.readOnly) {
      wrap.dataset.editable = '1';
      const hint = document.createElement('span');
      hint.className = 'cm-md-mermaid-hint';
      hint.textContent = 'Click to edit';
      hint.setAttribute('aria-hidden', 'true');
      wrap.appendChild(hint);
    }
    const color = getComputedStyle(view.contentDOM).color;
    const showSvg = (svg: string) => {
      const diag = document.createElement('div');
      diag.className = 'mermaid-diagram';
      const img = tikzImage(svg, color);
      img.addEventListener('load', () => view.requestMeasure(), { once: true });
      diag.appendChild(img);
      wrap.appendChild(diag);
    };
    const cached = cachedTikzSvg(this.projectId, this.source);
    if (cached !== undefined) {
      showSvg(cached);
      return wrap;
    }

    const status = document.createElement('div');
    status.className = 'mermaid-status';
    status.textContent = 'Drawing picture…';
    wrap.appendChild(status);
    const ac = new AbortController();
    mermaidAborts.set(wrap, ac);
    void renderTikzSvg(this.projectId, this.source)
      .then((svg) => {
        if (ac.signal.aborted) return;
        status.remove();
        showSvg(svg);
        view.requestMeasure();
      })
      .catch((err) => {
        if (ac.signal.aborted) return;
        status.remove();
        const errEl = document.createElement('div');
        errEl.className = 'mermaid-error';
        errEl.textContent = tikzErrorText(err);
        const pre = document.createElement('pre');
        pre.className = 'mermaid-source';
        const codeEl = document.createElement('code');
        codeEl.textContent = this.source;
        pre.appendChild(codeEl);
        wrap.append(errEl, pre);
        view.requestMeasure();
      });
    return wrap;
  }
  destroy(dom: HTMLElement) {
    mermaidAborts.get(dom)?.abort();
    mermaidAborts.delete(dom);
  }
  ignoreEvent() {
    return false;
  }
}

class BulletWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-md-bullet';
    el.setAttribute('aria-hidden', 'true');
    return el;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly pos: number) {
    super();
  }
  eq(other: CheckboxWidget) {
    return other.checked === this.checked && other.pos === this.pos;
  }
  toDOM(view: EditorView) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'cm-md-task';
    box.checked = this.checked;
    box.disabled = view.state.readOnly;
    box.setAttribute('aria-label', this.checked ? 'Done' : 'To do');
    box.addEventListener('mousedown', (e) => {
      e.preventDefault();
      if (view.state.readOnly) return;
      view.dispatch({ changes: { from: this.pos + 1, to: this.pos + 2, insert: this.checked ? ' ' : 'x' }, userEvent: 'input' });
    });
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

const hide = Decoration.replace({});
const bullet = Decoration.replace({ widget: new BulletWidget() });

// ------------------------------------------------------------ building decorations

const CODE_NODES = new Set(['FencedCode', 'CodeBlock', 'InlineCode']);

function overlaps(ranges: { from: number; to: number }[], from: number, to: number) {
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    if (r.from >= to) break;
    if (from < r.to && to > r.from) return true;
  }
  return false;
}
function inside(ranges: { from: number; to: number }[], from: number, to: number) {
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    if (r.from > from) break;
    if (from >= r.from && to <= r.to) return true;
  }
  return false;
}

const setFocus = StateEffect.define<boolean>();
const focused = StateField.define<boolean>({
  create: () => false,
  update: (v, tr) => tr.effects.reduce((acc, e) => (e.is(setFocus) ? e.value : acc), v),
});

function activeLines(state: EditorState): Set<number> {
  const lines = new Set<number>();
  if (!state.field(focused, false)) return lines;
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) lines.add(n);
  }
  return lines;
}

interface MultiBlock {
  from: number;
  to: number;
  startLine: number;
  endLine: number;
}

interface PreviewState {
  deco: DecorationSet;
  active: Set<number>;
  /** Multi-line blocks (tables, fenced code, $$ math) so cursor entry/exit updates the whole block. */
  blocks: MultiBlock[];
}

/** The callout a quote starting at `from` is, with where its "[!type]" stands; null for an ordinary quote or one inside another. */
function calloutAt(doc: EditorState['doc'], from: number) {
  const line = doc.lineAt(from);
  if (line.text.slice(0, from - line.from).trim()) return null;
  const mark = /^>[ \t]*/.exec(line.text.slice(from - line.from));
  if (!mark) return null;
  const tagFrom = from + mark[0].length;
  const callout = parseCallout(line.text.slice(tagFrom - line.from));
  return callout && { color: callout.color, tagFrom, tagTo: tagFrom + callout.tagLength };
}

/**
 * Builds decorations within `[rangeFrom, rangeTo]`. When `collectBlocks` is true (full build), also
 * records multi-line blocks so subsequent cursor moves can update incrementally in O(1).
 */
function buildRange(
  state: EditorState,
  opts: LivePreviewOptions,
  active: Set<number>,
  rangeFrom: number,
  rangeTo: number,
  blocksOut?: MultiBlock[],
): Range<Decoration>[] {
  const doc = state.doc;
  const isActive = (from: number, to: number) => {
    const a = doc.lineAt(from).number;
    const b = doc.lineAt(to).number;
    for (let n = a; n <= b; n++) if (active.has(n)) return true;
    return false;
  };
  const out: Range<Decoration>[] = [];
  const tree = syntaxTree(state);

  const code: { from: number; to: number }[] = [];
  const replaced: { from: number; to: number }[] = [];
  tree.iterate({
    from: rangeFrom,
    to: rangeTo,
    enter: (node) => {
      if (CODE_NODES.has(node.name)) {
        if (node.name === 'FencedCode') {
          const sl = doc.lineAt(node.from).number;
          const el = doc.lineAt(node.to).number;
          const from = doc.line(sl).from;
          const to = doc.line(el).to;
          if (blocksOut && el > sl) blocksOut.push({ from, to, startLine: sl, endLine: el });
          const info = node.node.getChild('CodeInfo');
          const lang = info ? doc.sliceString(info.from, info.to).trim().split(/\s+/)[0]?.toLowerCase() : '';
          const marks = node.node.getChildren('CodeMark');
          const tikzProject = lang === 'tikz' ? (opts.projectId?.() ?? null) : null;
          if (
            (lang === 'mermaid' || tikzProject) &&
            marks.length >= 2 &&
            el > sl + 1 &&
            doc.sliceString(from, node.from).trim() === ''
          ) {
            const source = doc.sliceString(doc.line(sl + 1).from, doc.line(el - 1).to);
            if (from >= rangeFrom && to <= rangeTo && !isActive(from, to) && source.trim()) {
              replaced.push({ from, to });
              code.push({ from, to });
              out.push(
                Decoration.replace({
                  widget: tikzProject
                    ? new TikzWidget(source, tikzProject, currentMermaidTheme())
                    : new MermaidWidget(source, currentMermaidTheme()),
                  block: true,
                }).range(from, to),
              );
              return false;
            }
          }
          code.push({ from: node.from, to: node.to });
          return false;
        }
        code.push({ from: node.from, to: node.to });
        if (blocksOut && node.name !== 'InlineCode') {
          const sl = doc.lineAt(node.from).number;
          const el = doc.lineAt(node.to).number;
          if (el > sl) blocksOut.push({ from: doc.line(sl).from, to: doc.line(el).to, startLine: sl, endLine: el });
        }
        return false;
      }
      if (node.name === 'Blockquote') {
        const callout = calloutAt(doc, node.from);
        if (!callout) return;
        const sl = doc.lineAt(node.from).number;
        const el = doc.lineAt(node.to).number;
        const from = doc.line(sl).from;
        const to = doc.line(el).to;
        if (blocksOut && el > sl) blocksOut.push({ from, to, startLine: sl, endLine: el });
        if (from < rangeFrom || to > rangeTo || isActive(from, to)) return;
        // In a list item the quote is indented; on its own that would make it code.
        const indent = node.from - from;
        const source = doc.sliceString(from, to).split('\n').map((l) => l.slice(Math.min(indent, l.length - l.trimStart().length))).join('\n');
        replaced.push({ from, to });
        code.push({ from, to });
        const widget = new CalloutWidget(source, opts.render, opts.renderVersion?.() ?? 0, opts.projectId?.() ?? null, currentMermaidTheme());
        out.push(Decoration.replace({ widget, block: true }).range(from, to));
        return false;
      }
      if (node.name === 'Table') {
        const sl = doc.lineAt(node.from).number;
        const el = doc.lineAt(node.to).number;
        const from = doc.line(sl).from;
        const to = doc.line(el).to;
        if (blocksOut && el > sl) blocksOut.push({ from, to, startLine: sl, endLine: el });
        if (from >= rangeFrom && to <= rangeTo && !isActive(from, to)) {
          replaced.push({ from, to });
          code.push({ from, to });
          const widget = new TableWidget(doc.sliceString(from, to), opts.render, opts.renderVersion?.() ?? 0);
          out.push(Decoration.replace({ widget, block: true }).range(from, to));
        }
        return false;
      }
    },
  });
  code.sort((a, b) => a.from - b.from);
  replaced.sort((a, b) => a.from - b.from);

  const taken: { from: number; to: number }[] = [...replaced];
  const firstLine = doc.lineAt(rangeFrom).number;
  const lastLine = doc.lineAt(rangeTo).number;

  // Display math ($$ ... $$) and line-level inline math / wikilinks
  for (let n = firstLine; n <= lastLine; n++) {
    const line = doc.line(n);
    if (line.text.trimStart().startsWith('$$') && !overlaps(code, line.from, line.to)) {
      const startTrim = line.from + (line.text.length - line.text.trimStart().length);
      const rest = line.text.trim().slice(2);
      const singleBlockEnd = rest.endsWith('$$') && !/(?<!\\)\$\$/.test(rest.slice(0, -2));
      let endLine: typeof line | null = singleBlockEnd ? line : null;
      if (!endLine && !/(?<!\\)\$\$/.test(rest)) {
        for (let m = n + 1; m <= doc.lines; m++) {
          const nextLine = doc.line(m);
          const trimmed = nextLine.text.trim();
          if (!trimmed || overlaps(code, nextLine.from, nextLine.to) || /^ {0,3}(?:#{1,6}(?:\s|$)|>|```|~~~)/.test(nextLine.text)) {
            break;
          }
          if (trimmed.endsWith('$$')) {
            endLine = nextLine;
            break;
          }
        }
      }
      if (endLine) {
        const from = line.from;
        const to = endLine.to;
        if (blocksOut && endLine.number > line.number) {
          blocksOut.push({ from, to, startLine: line.number, endLine: endLine.number });
        }
        if (from >= rangeFrom && to <= rangeTo) {
          const body = doc.sliceString(startTrim + 2, endLine.from + endLine.text.trimEnd().length - 2);
          taken.push({ from, to });
          if (!isActive(from, to) && body.trim()) {
            out.push(Decoration.replace({ widget: new MathWidget(body, true), block: true }).range(from, to));
          } else {
            for (let k = line.number; k <= endLine.number; k++) {
              out.push(Decoration.line({ class: 'cm-md-mathsrc' }).range(doc.line(k).from));
            }
            const blockEnd = endLine.from + endLine.text.trimEnd().length;
            const tokens = tokenizeLatexMath(doc.sliceString(startTrim, blockEnd));
            for (const tok of tokens) {
              const absFrom = startTrim + tok.from;
              const absTo = startTrim + tok.to;
              if (absFrom >= rangeFrom && absTo <= rangeTo && absTo > absFrom) {
                out.push(Decoration.mark({ class: tok.cls }).range(absFrom, absTo));
              }
            }
          }
        }
        n = endLine.number;
        continue;
      }
      if (!/(?<!\\)\$\$/.test(rest) && active.has(n) && line.from >= rangeFrom && line.to <= rangeTo) {
        taken.push({ from: startTrim, to: line.to });
        out.push(Decoration.line({ class: 'cm-md-mathsrc' }).range(line.from));
        for (const tok of tokenizeLatexMath(doc.sliceString(startTrim, line.to))) {
          const absFrom = startTrim + tok.from;
          const absTo = startTrim + tok.to;
          if (absFrom >= rangeFrom && absTo <= rangeTo && absTo > absFrom) {
            out.push(Decoration.mark({ class: tok.cls }).range(absFrom, absTo));
          }
        }
        continue;
      }
    }

    // Fast path: skip regex matching on lines without `[[` or `$`
    if (line.text.includes('[[')) {
      for (const m of line.text.matchAll(WIKILINK)) {
        const from = line.from + m.index!;
        const to = from + m[0].length;
        if (overlaps(code, from, to) || overlaps(taken, from, to)) continue;
        taken.push({ from, to });
        const link = parseWikilink(m[2]);
        const resolved = link.target ? opts.resolve(link.target) : null;
        const embed = m[1] === '!';
        if (active.has(n)) {
          out.push(Decoration.mark({ class: 'cm-wikilink-src', attributes: { 'data-wikilink': link.target } }).range(from, to));
          for (const tok of tokenizeWikilink(from, to, embed, m[2])) {
            if (tok.from >= rangeFrom && tok.to <= rangeTo && tok.to > tok.from) {
              out.push(Decoration.mark({ class: tok.cls }).range(tok.from, tok.to));
            }
          }
          continue;
        }
        if (embed && resolved && isImage(resolved)) {
          const width = link.alias && /^\d+$/.test(link.alias) ? Number(link.alias) : null;
          out.push(Decoration.replace({ widget: new ImageWidget(opts.assetUrl(resolved), link.target, width) }).range(from, to));
          continue;
        }
        if (embed && resolved && isPdf(resolved)) {
          out.push(
            Decoration.replace({
              widget: new PdfEmbedWidget(opts.assetUrl(resolved), link.target, link.heading, parsePdfPageHeading(link.heading)),
            }).range(from, to),
          );
          continue;
        }
        const label = linkLabel(link);
        const inner = m[2];
        const labelStart = link.alias !== null ? from + m[1].length + 2 + inner.lastIndexOf('|') + 1 : from + m[1].length + 2;
        const labelEnd = to - 2;
        const attrs = { 'data-wikilink': link.target, ...(link.heading ? { 'data-heading': link.heading } : {}) };
        out.push(hide.range(from, labelStart));
        if (link.alias === null && link.heading && !link.target) {
          out.push(Decoration.mark({ class: 'cm-wikilink', attributes: attrs }).range(labelStart, labelEnd));
        } else if (labelEnd > labelStart) {
          const cls = resolved ? 'cm-wikilink' : 'cm-wikilink unresolved';
          if (link.alias === null && (link.heading || link.target !== label)) {
            const shownAt = inner.indexOf(label);
            if (shownAt > 0) out.push(hide.range(labelStart, labelStart + shownAt));
            const shownFrom = labelStart + Math.max(0, shownAt);
            out.push(Decoration.mark({ class: cls, attributes: attrs }).range(shownFrom, shownFrom + label.length));
            if (shownFrom + label.length < labelEnd) out.push(hide.range(shownFrom + label.length, labelEnd));
          } else {
            out.push(Decoration.mark({ class: cls, attributes: attrs }).range(labelStart, labelEnd));
          }
        }
        out.push(hide.range(labelEnd, to));
      }
    }

    if (line.text.includes('$$')) {
      for (const m of line.text.matchAll(INLINE_DISPLAY_MATH)) {
        const from = line.from + m.index!;
        const to = from + m[0].length;
        if (overlaps(code, from, to) || overlaps(taken, from, to)) continue;
        taken.push({ from, to });
        if (active.has(n)) {
          out.push(Decoration.mark({ class: 'cm-md-mathsrc' }).range(from, to));
          for (const tok of tokenizeLatexMath(m[0])) {
            const absFrom = from + tok.from;
            const absTo = from + tok.to;
            if (absFrom >= rangeFrom && absTo <= rangeTo && absTo > absFrom) {
              out.push(Decoration.mark({ class: tok.cls }).range(absFrom, absTo));
            }
          }
        } else if (m[1].trim()) {
          out.push(Decoration.replace({ widget: new MathWidget(m[1], false) }).range(from, to));
        }
      }
    }

    if (line.text.includes('$')) {
      for (const m of line.text.matchAll(INLINE_MATH)) {
        const from = line.from + m.index!;
        const to = from + m[0].length;
        if (overlaps(code, from, to) || overlaps(taken, from, to)) continue;
        taken.push({ from, to });
        if (active.has(n)) {
          out.push(Decoration.mark({ class: 'cm-md-mathsrc' }).range(from, to));
          for (const tok of tokenizeLatexMath(m[0])) {
            const absFrom = from + tok.from;
            const absTo = from + tok.to;
            if (absFrom >= rangeFrom && absTo <= rangeTo && absTo > absFrom) {
              out.push(Decoration.mark({ class: tok.cls }).range(absFrom, absTo));
            }
          }
        } else {
          out.push(Decoration.replace({ widget: new MathWidget(m[1], false) }).range(from, to));
        }
      }

      if (active.has(n) && line.from >= rangeFrom && line.to <= rangeTo) {
        for (const m of line.text.matchAll(/(?<!\\)(\$\$|\$)/g)) {
          const from = line.from + m.index!;
          const delim = m[1];
          const after = line.text.slice(m.index! + delim.length);
          if (delim === '$' && !/^[\\a-zA-Z({[]/.test(after)) continue;
          if (overlaps(code, from, line.to) || overlaps(taken, from, line.to)) continue;
          taken.push({ from, to: line.to });
          out.push(Decoration.mark({ class: 'cm-md-mathsrc' }).range(from, line.to));
          for (const tok of tokenizeLatexMath(line.text.slice(m.index!))) {
            const absFrom = from + tok.from;
            const absTo = from + tok.to;
            if (absFrom >= rangeFrom && absTo <= rangeTo && absTo > absFrom) {
              out.push(Decoration.mark({ class: tok.cls }).range(absFrom, absTo));
            }
          }
          break;
        }
      }
    }
  }
  taken.sort((a, b) => a.from - b.from);

  /** Line by line, so that a cursor move that draws one line again keeps the rest. */
  const style = (cls: string, from: number, to: number) => {
    for (let n = Math.max(firstLine, doc.lineAt(from).number); n <= lastLine && doc.line(n).from < to; n++) {
      const line = doc.line(n);
      const [a, b] = [Math.max(from, line.from), Math.min(to, line.to)];
      if (a < b) out.push(Decoration.mark({ class: cls }).range(a, b));
    }
  };

  tree.iterate({
    from: rangeFrom,
    to: rangeTo,
    enter: (node) => {
      const { from, to, name } = node;
      if (name !== 'Document' && inside(taken, from, to)) return false;
      const lineActive = () => isActive(from, to);
      const heading = /^ATXHeading(\d)$/.exec(name) ?? /^SetextHeading(\d)$/.exec(name);
      if (heading) {
        const lineFrom = doc.lineAt(from).from;
        if (lineFrom >= rangeFrom && lineFrom <= rangeTo) {
          out.push(Decoration.line({ class: `cm-md-h cm-md-h${heading[1]}` }).range(lineFrom));
        }
        return;
      }
      switch (name) {
        case 'HeaderMark': {
          if (from < rangeFrom || to > rangeTo) return;
          if (lineActive()) {
            out.push(Decoration.mark({ class: 'cm-md-mark' }).range(from, to));
            return;
          }
          const end = doc.sliceString(to, to + 1) === ' ' ? to + 1 : to;
          out.push(hide.range(from, end));
          return;
        }
        case 'Emphasis':
          style('cm-md-em', from, to);
          return;
        case 'StrongEmphasis':
          style('cm-md-strong', from, to);
          return;
        case 'Strikethrough':
          style('cm-md-strike', from, to);
          return;
        case 'Highlight':
          style('cm-md-highlight', from, to);
          return;
        case 'HighlightMark':
        case 'EmphasisMark':
        case 'StrikethroughMark':
          if (from >= rangeFrom && to <= rangeTo) {
            out.push(lineActive() ? Decoration.mark({ class: 'cm-md-mark' }).range(from, to) : hide.range(from, to));
          }
          return;
        case 'InlineCode': {
          if (from < rangeFrom || to > rangeTo) return false;
          out.push(Decoration.mark({ class: 'cm-md-code' }).range(from, to));
          const c = node.node;
          if (lineActive()) {
            for (let ch = c.firstChild; ch; ch = ch.nextSibling) {
              if (ch.name === 'CodeMark') out.push(Decoration.mark({ class: 'cm-md-mark' }).range(ch.from, ch.to));
            }
          } else {
            for (let ch = c.firstChild; ch; ch = ch.nextSibling) if (ch.name === 'CodeMark') out.push(hide.range(ch.from, ch.to));
          }
          return false;
        }
        case 'FencedCode':
        case 'CodeBlock': {
          const first = doc.lineAt(from).number;
          const last = doc.lineAt(to).number;
          const startL = Math.max(first, firstLine);
          const endL = Math.min(last, lastLine);
          if (name === 'FencedCode') {
            const activeBlock = isActive(from, to);
            for (let ch = node.node.firstChild; ch; ch = ch.nextSibling) {
              if (ch.from < rangeFrom || ch.to > rangeTo) continue;
              if (ch.name === 'CodeMark') {
                out.push(activeBlock ? Decoration.mark({ class: 'cm-md-mark' }).range(ch.from, ch.to) : hide.range(ch.from, ch.to));
              } else if (ch.name === 'CodeInfo' && activeBlock) {
                out.push(Decoration.mark({ class: 'cm-md-codeinfo' }).range(ch.from, ch.to));
              }
            }
          }
          for (let n = startL; n <= endL; n++) {
            const cls = ['cm-md-codeblock', n === first && 'first', n === last && 'last', name === 'FencedCode' && (n === first || n === last) && 'fence']
              .filter(Boolean)
              .join(' ');
            out.push(Decoration.line({ class: cls }).range(doc.line(n).from));
          }
          return false;
        }
        case 'Blockquote': {
          const firstLineNum = doc.lineAt(from).number;
          const lastLineNum = doc.lineAt(to).number;
          const first = Math.max(firstLineNum, firstLine);
          const last = Math.min(lastLineNum, lastLine);
          // While a callout is being edited its lines keep its colour.
          const callout = calloutAt(doc, from);
          for (let n = first; n <= last; n++) {
            const cls = ['cm-md-quote', callout && 'cm-md-callout-src', callout && n === firstLineNum && 'first', callout && n === lastLineNum && 'last']
              .filter(Boolean)
              .join(' ');
            const attributes = callout ? { 'data-color': callout.color } : undefined;
            out.push(Decoration.line({ class: cls, attributes }).range(doc.line(n).from));
          }
          if (callout && callout.tagFrom >= rangeFrom && callout.tagTo <= rangeTo) {
            out.push(Decoration.mark({ class: 'cm-md-callout-tag' }).range(callout.tagFrom, callout.tagTo));
          }
          return;
        }
        case 'QuoteMark': {
          if (from < rangeFrom || to > rangeTo) return;
          if (lineActive()) out.push(Decoration.mark({ class: 'cm-md-mark' }).range(from, to));
          else out.push(hide.range(from, doc.sliceString(to, to + 1) === ' ' ? to + 1 : to));
          return;
        }
        case 'ListMark': {
          if (from < rangeFrom || to > rangeTo) return;
          const mark = doc.sliceString(from, to);
          const line = doc.lineAt(from);
          const lead = from - line.from;
          const hang = (to - from + 1) * 0.55;
          out.push(
            Decoration.line({ attributes: { style: `padding-left: ${(lead * 0.3 + hang).toFixed(2)}em; text-indent: -${hang.toFixed(2)}em` } }).range(line.from),
          );
          const item = node.node.parent;
          const task = item?.getChild('Task');
          if (/^[-*+]$/.test(mark) && !task && !lineActive()) out.push(bullet.range(from, to));
          else out.push(Decoration.mark({ class: 'cm-md-listmark' }).range(from, to));
          return;
        }
        case 'Task': {
          if (from < rangeFrom || to > rangeTo) return false;
          const marker = node.node.getChild('TaskMarker');
          if (!marker) return;
          const checked = /x/i.test(doc.sliceString(marker.from, marker.to));
          if (checked) out.push(Decoration.mark({ class: 'cm-md-done' }).range(marker.to, to));
          if (lineActive()) {
            out.push(Decoration.mark({ class: 'cm-md-bracket' }).range(marker.from, marker.to));
          } else {
            const listMark = node.node.parent?.getChild('ListMark');
            if (listMark) out.push(hide.range(listMark.from, marker.from));
            out.push(Decoration.replace({ widget: new CheckboxWidget(checked, marker.from) }).range(marker.from, marker.to));
          }
          return false;
        }
        case 'HorizontalRule':
          if (from < rangeFrom || to > rangeTo) return;
          if (lineActive()) out.push(Decoration.mark({ class: 'cm-md-mark' }).range(from, to));
          else {
            out.push(Decoration.line({ class: 'cm-md-hr' }).range(doc.lineAt(from).from));
            out.push(hide.range(from, to));
          }
          return;
        case 'Image': {
          if (from < rangeFrom || to > rangeTo || lineActive()) return false;
          const url = node.node.getChild('URL');
          const href = url ? doc.sliceString(url.from, url.to) : '';
          const local = opts.relativeAsset(href);
          const src = local ? opts.assetUrl(local) : /^https?:\/\//i.test(href) ? href : null;
          if (src) out.push(Decoration.replace({ widget: new ImageWidget(src, '') }).range(from, to));
          return false;
        }
        case 'Link': {
          if (from < rangeFrom || to > rangeTo) return false;
          const url = node.node.getChild('URL');
          const marks = node.node.getChildren('LinkMark');
          if (!url || marks.length < 2) return false;
          const href = doc.sliceString(url.from, url.to);
          const textFrom = marks[0].to;
          const textTo = marks[1].from;
          if (lineActive()) {
            for (const mk of marks) {
              if (mk.from >= rangeFrom && mk.to <= rangeTo) {
                out.push(Decoration.mark({ class: 'cm-md-bracket' }).range(mk.from, mk.to));
              }
            }
            if (textTo > textFrom && textFrom >= rangeFrom && textTo <= rangeTo) {
              out.push(Decoration.mark({ class: 'cm-md-link-text' }).range(textFrom, textTo));
            }
            if (url.from >= rangeFrom && url.to <= rangeTo) {
              out.push(Decoration.mark({ class: 'cm-md-url' }).range(url.from, url.to));
            }
            return false;
          }
          if (textTo <= textFrom) return false;
          out.push(hide.range(from, textFrom));
          out.push(Decoration.mark({ class: 'cm-md-link', attributes: { 'data-href': href } }).range(textFrom, textTo));
          out.push(hide.range(textTo, to));
          return false;
        }
        case 'URL': {
          if (from < rangeFrom || to > rangeTo) return;
          const href = doc.sliceString(from, to).replace(/^<|>$/g, '');
          out.push(Decoration.mark({ class: 'cm-md-link', attributes: { 'data-href': href } }).range(from, to));
          return;
        }
      }
    },
  });

  return out;
}

function buildFull(state: EditorState, opts: LivePreviewOptions): PreviewState {
  const active = activeLines(state);
  const blocks: MultiBlock[] = [];
  const ranges = buildRange(state, opts, active, 0, state.doc.length, blocks);
  return { deco: Decoration.set(ranges, true), active, blocks };
}

function sameSet(a: Set<number>, b: Set<number>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/** Merges overlapping `[from, to]` intervals so incremental cursor updates never duplicate ranges. */
function mergeIntervals(intervals: { from: number; to: number }[]): { from: number; to: number }[] {
  if (!intervals.length) return [];
  intervals.sort((a, b) => a.from - b.from || a.to - b.to);
  const out = [{ ...intervals[0] }];
  for (let i = 1; i < intervals.length; i++) {
    const cur = intervals[i];
    const last = out[out.length - 1];
    if (cur.from <= last.to) last.to = Math.max(last.to, cur.to);
    else out.push({ ...cur });
  }
  return out;
}

export interface LinkClick {
  target: string;
  heading: string | null;
  wiki: boolean;
}

const refresh = StateEffect.define<null>();

export function livePreview(opts: LivePreviewOptions, onOpen: (link: LinkClick) => void): Extension {
  const field = StateField.define<PreviewState>({
    create: (state) => buildFull(state, opts),
    update(prev, tr) {
      const forced = tr.effects.some((e) => e.is(refresh));
      if (forced || tr.docChanged || syntaxTree(tr.state) !== syntaxTree(tr.startState)) {
        return buildFull(tr.state, opts);
      }
      const nextActive = activeLines(tr.state);
      if (sameSet(prev.active, nextActive)) return prev;

      // Pure cursor/focus move: only rebuild the lines (and any multi-line block containing them)
      // whose active status actually changed!
      const dirtyLines = new Set<number>();
      for (const l of prev.active) if (!nextActive.has(l)) dirtyLines.add(l);
      for (const l of nextActive) if (!prev.active.has(l)) dirtyLines.add(l);

      const doc = tr.state.doc;
      const rawIntervals: { from: number; to: number }[] = [];
      for (const l of dirtyLines) {
        if (l < 1 || l > doc.lines) continue;
        const line = doc.line(l);
        rawIntervals.push({ from: line.from, to: line.to });
        for (const blk of prev.blocks) {
          if (l >= blk.startLine && l <= blk.endLine) rawIntervals.push({ from: blk.from, to: blk.to });
        }
      }
      const intervals = mergeIntervals(rawIntervals);
      if (!intervals.length) return { ...prev, active: nextActive };

      const added: Range<Decoration>[] = [];
      for (const iv of intervals) {
        added.push(...buildRange(tr.state, opts, nextActive, iv.from, iv.to));
      }
      added.sort((a, b) => a.from - b.from || a.value.startSide - b.value.startSide);

      const deco = prev.deco.update({
        filter: (from, to) => !intervals.some((iv) => from <= iv.to && to >= iv.from && (from >= iv.from || to <= iv.to)),
        add: added,
        sort: true,
      });
      return { deco, active: nextActive, blocks: prev.blocks };
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
  });

  const clicks = EditorView.domEventHandlers({
    mousedown(e) {
      if (e.button !== 0) return false;
      // In a drawn callout, links and the fold arrow do their own thing; a click anywhere else edits it.
      const inCallout = (e.target as Element).closest<HTMLElement>('.cm-md-callout :is(a[href], .callout-fold)');
      if (inCallout) {
        const { note, heading } = inCallout.dataset;
        if (note !== undefined) onOpen({ target: note, heading: heading ?? null, wiki: true });
        return true;
      }
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-wikilink], [data-href]');
      if (!el) return false;
      const rendered = el.classList.contains('cm-wikilink') || el.classList.contains('cm-md-link');
      if (!rendered && !(e.ctrlKey || e.metaKey)) return false;
      e.preventDefault();
      if (el.dataset.wikilink !== undefined) onOpen({ target: el.dataset.wikilink, heading: el.dataset.heading ?? null, wiki: true });
      else onOpen({ target: el.dataset.href ?? '', heading: null, wiki: false });
      return true;
    },
    click(e) {
      // Opened on mousedown already; its href is only "#".
      if ((e.target as Element).closest('.cm-md-callout a[data-note]')) e.preventDefault();
      return false;
    },
  });

  const arrows = Prec.high(
    keymap.of([
      { key: 'ArrowDown', run: stepIntoCallout(1) },
      { key: 'ArrowUp', run: stepIntoCallout(-1) },
    ]),
  );

  return [focused, EditorView.focusChangeEffect.of((_state, focus) => setFocus.of(focus)), field, clicks, arrows];
}

/** The up and down arrows step over a drawn block; this makes them walk into a callout, as into any other text. */
function stepIntoCallout(dir: 1 | -1) {
  return (view: EditorView): boolean => {
    const { state } = view;
    const { main, ranges } = state.selection;
    if (ranges.length > 1 || !main.empty) return false;
    const line = state.doc.lineAt(main.head);
    const n = line.number + dir;
    if (n < 1 || n > state.doc.lines) return false;
    // A long line takes several rows: the cursor leaves it only from the last one (or the first).
    const moved = view.moveVertically(main, dir > 0).head;
    if (moved >= line.from && moved <= line.to && moved !== main.head) return false;
    const next = state.doc.line(n);
    let enters = false;
    syntaxTree(state).iterate({
      from: next.from,
      to: next.to,
      enter: (node) => {
        if (node.name !== 'Blockquote' || !calloutAt(state.doc, node.from)) return;
        if (node.to < line.from || node.from > line.to) enters = true;
        return false;
      },
    });
    if (!enters) return false;
    view.dispatch({ selection: { anchor: next.from + Math.min(main.head - line.from, next.length) }, scrollIntoView: true, userEvent: 'select' });
    return true;
  };
}

export function refreshPreview(view: EditorView) {
  view.dispatch({ effects: refresh.of(null) });
}
