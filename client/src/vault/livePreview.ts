import { EditorState, StateEffect, StateField, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import katex from 'katex';
import { isImage, linkLabel, parseWikilink } from './links';

/**
 * Live preview: Markdown shows formatted while you write. The marks (#, **, [[ ]], `...`) are hidden
 * on every line the cursor is not on, and come back as soon as it moves onto that line.
 */

export interface LivePreviewOptions {
  /** Finds the file a [[link]] points to, or null when the note does not exist yet. */
  resolve: (target: string) => string | null;
  /** URL of a vault file (images). */
  assetUrl: (path: string) => string;
  /** An image path from ![](...) relative to the open note, or null when it is not in the vault. */
  relativeAsset: (href: string) => string | null;
  /** Sanitized HTML for a piece of Markdown (tables). */
  render: (markdown: string) => string;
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
    const img = document.createElement('img');
    img.className = 'cm-md-img';
    img.src = this.src;
    img.alt = this.alt;
    if (this.width) img.width = this.width;
    return img;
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
  constructor(readonly source: string, readonly render: (markdown: string) => string) {
    super();
  }
  eq(other: TableWidget) {
    return other.source === this.source;
  }
  toDOM() {
    const el = document.createElement('div');
    el.className = 'cm-md-table';
    // Sanitized by the same DOMPurify pass as the reading view.
    el.innerHTML = this.render(this.source);
    return el;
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

// ------------------------------------------------------------ building the decorations

const CODE_NODES = new Set(['FencedCode', 'CodeBlock', 'InlineCode']);

function overlaps(ranges: { from: number; to: number }[], from: number, to: number) {
  return ranges.some((r) => from < r.to && to > r.from);
}
const inside = (ranges: { from: number; to: number }[], from: number, to: number) =>
  ranges.some((r) => from >= r.from && to <= r.to);

const setFocus = StateEffect.define<boolean>();
/** Whether the editor has focus: an unfocused note shows no Markdown marks at all. */
const focused = StateField.define<boolean>({
  create: () => false,
  update: (v, tr) => tr.effects.reduce((acc, e) => (e.is(setFocus) ? e.value : acc), v),
});

/** Lines that hold part of a selection while the editor has focus: their marks stay visible. */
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

function build(state: EditorState, opts: LivePreviewOptions): DecorationSet {
  const doc = state.doc;
  const active = activeLines(state);
  const isActive = (from: number, to: number) => {
    const a = doc.lineAt(from).number;
    const b = doc.lineAt(to).number;
    for (let n = a; n <= b; n++) if (active.has(n)) return true;
    return false;
  };
  const out: Range<Decoration>[] = [];
  const tree = syntaxTree(state);

  // 1. Code is left alone by everything below.
  // Tables the cursor is not in show as tables, and are left alone too.
  const code: { from: number; to: number }[] = [];
  const tables: { from: number; to: number }[] = [];
  tree.iterate({
    enter: (node) => {
      if (CODE_NODES.has(node.name)) {
        code.push({ from: node.from, to: node.to });
        return false;
      }
      if (node.name === 'Table') {
        const from = doc.lineAt(node.from).from;
        const to = doc.lineAt(node.to).to;
        if (!isActive(from, to)) {
          tables.push({ from, to });
          code.push({ from, to });
          out.push(Decoration.replace({ widget: new TableWidget(doc.sliceString(from, to), opts.render), block: true }).range(from, to));
        }
        return false;
      }
    },
  });

  // 2. Math ($...$, $$...$$) and [[links]], found in the text.
  const taken: { from: number; to: number }[] = [...tables];
  const text = doc.toString();
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    if (!line.text.trimStart().startsWith('$$') || overlaps(code, line.from, line.to)) continue;
    const startTrim = line.from + (line.text.length - line.text.trimStart().length);
    let endLine = line;
    const rest = line.text.trim().slice(2);
    if (!(rest.length >= 2 && rest.endsWith('$$'))) {
      let m = n + 1;
      for (; m <= doc.lines; m++) if (doc.line(m).text.trim().endsWith('$$')) break;
      if (m > doc.lines) continue;
      endLine = doc.line(m);
    }
    const from = line.from;
    const to = endLine.to;
    const body = doc.sliceString(startTrim + 2, endLine.from + endLine.text.trimEnd().length - 2);
    taken.push({ from, to });
    if (!isActive(from, to) && body.trim()) {
      out.push(Decoration.replace({ widget: new MathWidget(body, true), block: true }).range(from, to));
    } else {
      for (let k = line.number; k <= endLine.number; k++) out.push(Decoration.line({ class: 'cm-md-mathsrc' }).range(doc.line(k).from));
    }
    n = endLine.number;
  }
  const inlineMath = /(?<![\\$])\$(?!\s|\$)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)/g;
  const wikilink = /(!?)\[\[([^[\]\n]+)\]\]/g;
  for (const m of text.matchAll(wikilink)) {
    const from = m.index;
    const to = from + m[0].length;
    if (overlaps(code, from, to) || overlaps(taken, from, to)) continue;
    taken.push({ from, to });
    const link = parseWikilink(m[2]);
    const resolved = link.target ? opts.resolve(link.target) : null;
    const embed = m[1] === '!';
    if (isActive(from, to)) {
      out.push(Decoration.mark({ class: 'cm-wikilink-src', attributes: { 'data-wikilink': link.target } }).range(from, to));
      continue;
    }
    if (embed && resolved && isImage(resolved)) {
      const width = link.alias && /^\d+$/.test(link.alias) ? Number(link.alias) : null;
      out.push(Decoration.replace({ widget: new ImageWidget(opts.assetUrl(resolved), link.target, width) }).range(from, to));
      continue;
    }
    // Show only the label: hide "[[target|" and "]]".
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
        // "[[folder/Note#Part]]": show just "Note" (or the part) by hiding the rest of the inside.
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
  for (const m of text.matchAll(inlineMath)) {
    const from = m.index;
    const to = from + m[0].length;
    if (overlaps(code, from, to) || overlaps(taken, from, to)) continue;
    taken.push({ from, to });
    if (isActive(from, to)) out.push(Decoration.mark({ class: 'cm-md-mathsrc' }).range(from, to));
    else out.push(Decoration.replace({ widget: new MathWidget(m[1], false) }).range(from, to));
  }

  // 3. Markdown structure from the syntax tree.
  tree.iterate({
    enter: (node) => {
      const { from, to, name } = node;
      if (name !== 'Document' && inside(taken, from, to)) return false;
      const lineActive = () => isActive(from, to);
      const heading = /^ATXHeading(\d)$/.exec(name) ?? /^SetextHeading(\d)$/.exec(name);
      if (heading) {
        out.push(Decoration.line({ class: `cm-md-h cm-md-h${heading[1]}` }).range(doc.lineAt(from).from));
        return;
      }
      switch (name) {
        case 'HeaderMark': {
          if (lineActive()) {
            out.push(Decoration.mark({ class: 'cm-md-mark' }).range(from, to));
            return;
          }
          const end = doc.sliceString(to, to + 1) === ' ' ? to + 1 : to;
          out.push(hide.range(from, end));
          return;
        }
        case 'Emphasis':
          out.push(Decoration.mark({ class: 'cm-md-em' }).range(from, to));
          return;
        case 'StrongEmphasis':
          out.push(Decoration.mark({ class: 'cm-md-strong' }).range(from, to));
          return;
        case 'Strikethrough':
          out.push(Decoration.mark({ class: 'cm-md-strike' }).range(from, to));
          return;
        case 'EmphasisMark':
        case 'StrikethroughMark':
          out.push(lineActive() ? Decoration.mark({ class: 'cm-md-mark' }).range(from, to) : hide.range(from, to));
          return;
        case 'InlineCode': {
          out.push(Decoration.mark({ class: 'cm-md-code' }).range(from, to));
          if (!lineActive()) {
            const c = node.node;
            for (let ch = c.firstChild; ch; ch = ch.nextSibling) if (ch.name === 'CodeMark') out.push(hide.range(ch.from, ch.to));
          }
          return false;
        }
        case 'FencedCode':
        case 'CodeBlock': {
          const first = doc.lineAt(from).number;
          const last = doc.lineAt(to).number;
          if (name === 'FencedCode' && !isActive(from, to)) {
            // The fences' backticks go; the language name stays as a quiet label.
            for (let ch = node.node.firstChild; ch; ch = ch.nextSibling) if (ch.name === 'CodeMark') out.push(hide.range(ch.from, ch.to));
          }
          for (let n = first; n <= last; n++) {
            const cls = ['cm-md-codeblock', n === first && 'first', n === last && 'last', name === 'FencedCode' && (n === first || n === last) && 'fence']
              .filter(Boolean)
              .join(' ');
            out.push(Decoration.line({ class: cls }).range(doc.line(n).from));
          }
          return false;
        }
        case 'Blockquote': {
          const first = doc.lineAt(from).number;
          const last = doc.lineAt(to).number;
          for (let n = first; n <= last; n++) out.push(Decoration.line({ class: 'cm-md-quote' }).range(doc.line(n).from));
          return;
        }
        case 'QuoteMark': {
          if (lineActive()) out.push(Decoration.mark({ class: 'cm-md-mark' }).range(from, to));
          else out.push(hide.range(from, doc.sliceString(to, to + 1) === ' ' ? to + 1 : to));
          return;
        }
        case 'ListMark': {
          const mark = doc.sliceString(from, to);
          // Wrapped lines of an item hang under its text, not under the bullet.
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
          const marker = node.node.getChild('TaskMarker');
          if (!marker) return;
          const checked = /x/i.test(doc.sliceString(marker.from, marker.to));
          if (checked) out.push(Decoration.mark({ class: 'cm-md-done' }).range(marker.to, to));
          if (!lineActive()) {
            // Hide the list mark too, so the box sits where the bullet was.
            const listMark = node.node.parent?.getChild('ListMark');
            if (listMark) out.push(hide.range(listMark.from, marker.from));
            out.push(Decoration.replace({ widget: new CheckboxWidget(checked, marker.from) }).range(marker.from, marker.to));
          }
          return false;
        }
        case 'HorizontalRule':
          if (lineActive()) out.push(Decoration.mark({ class: 'cm-md-mark' }).range(from, to));
          else {
            out.push(Decoration.line({ class: 'cm-md-hr' }).range(doc.lineAt(from).from));
            out.push(hide.range(from, to));
          }
          return;
        case 'Image': {
          if (lineActive()) return false;
          const url = node.node.getChild('URL');
          const href = url ? doc.sliceString(url.from, url.to) : '';
          const local = opts.relativeAsset(href);
          const src = local ? opts.assetUrl(local) : /^https?:\/\//i.test(href) ? href : null;
          if (src) out.push(Decoration.replace({ widget: new ImageWidget(src, '') }).range(from, to));
          return false;
        }
        case 'Link': {
          const url = node.node.getChild('URL');
          const marks = node.node.getChildren('LinkMark');
          if (!url || marks.length < 2) return false;
          const href = doc.sliceString(url.from, url.to);
          if (lineActive()) {
            out.push(Decoration.mark({ class: 'cm-md-url' }).range(url.from, url.to));
            return false;
          }
          const textFrom = marks[0].to;
          const textTo = marks[1].from;
          if (textTo <= textFrom) return false;
          out.push(hide.range(from, textFrom));
          out.push(Decoration.mark({ class: 'cm-md-link', attributes: { 'data-href': href } }).range(textFrom, textTo));
          out.push(hide.range(textTo, to));
          return false;
        }
        case 'URL': {
          // A bare autolinked URL.
          const href = doc.sliceString(from, to).replace(/^<|>$/g, '');
          out.push(Decoration.mark({ class: 'cm-md-link', attributes: { 'data-href': href } }).range(from, to));
          return;
        }
      }
    },
  });

  return Decoration.set(out, true);
}

export interface LinkClick {
  /** A [[wikilink]] target, or the href of a Markdown link. */
  target: string;
  heading: string | null;
  wiki: boolean;
}

/**
 * Builds the live preview. Rendered links open on click; while the cursor is in a link,
 * Ctrl/Cmd+click opens it.
 */
const refresh = StateEffect.define<null>();

export function livePreview(opts: LivePreviewOptions, onOpen: (link: LinkClick) => void): Extension {
  const field = StateField.define<{ deco: DecorationSet; lines: string }>({
    create: (state) => ({ deco: build(state, opts), lines: [...activeLines(state)].join(',') }),
    update(value, tr) {
      const lines = [...activeLines(tr.state)].join(',');
      const forced = tr.effects.some((e) => e.is(refresh));
      if (!forced && !tr.docChanged && lines === value.lines && syntaxTree(tr.state) === syntaxTree(tr.startState)) return value;
      return { deco: build(tr.state, opts), lines };
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
  });

  const clicks = EditorView.domEventHandlers({
    mousedown(e) {
      if (e.button !== 0) return false;
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-wikilink], [data-href]');
      if (!el) return false;
      const rendered = el.classList.contains('cm-wikilink') || el.classList.contains('cm-md-link');
      if (!rendered && !(e.ctrlKey || e.metaKey)) return false;
      e.preventDefault();
      if (el.dataset.wikilink !== undefined) onOpen({ target: el.dataset.wikilink, heading: el.dataset.heading ?? null, wiki: true });
      else onOpen({ target: el.dataset.href ?? '', heading: null, wiki: false });
      return true;
    },
  });

  return [focused, EditorView.focusChangeEffect.of((_state, focus) => setFocus.of(focus)), field, clicks];
}

/** Rebuilds the decorations, e.g. after the file list changed and links resolve differently. */
export function refreshPreview(view: EditorView) {
  view.dispatch({ effects: refresh.of(null) });
}
