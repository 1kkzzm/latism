import { markdownLanguage } from '@codemirror/lang-markdown';
import type { MarkdownParser } from '@lezer/markdown';
import { parseCallout } from './callouts';
import { atomsIn, breaksIn, noteSyntax } from './inlineSyntax';
import { isImage, isPdf, linkLabel, parseWikilink } from './links';

/**
 * Highlighting a piece of a note: where the "==" go in its Markdown. The note is read as a row of
 * units, the characters a reader sees with their place in the source, so that marks never land inside
 * a link, a formula or half a bold word, and nothing but the colour changes for the reader.
 */

const parser = (markdownLanguage.parser as MarkdownParser).configure([noteSyntax]);
type Tree = ReturnType<typeof parser.parse>;
type Node = Tree['topNode'];

export interface Span {
  from: number;
  to: number;
}

export interface Change extends Span {
  insert: string;
}

/** Something a reader sees: a character, or a whole formula or picture. */
export interface Unit extends Span {
  /** The character; null for one that is written another way ("&amp;"). */
  ch: string | null;
  /** It is highlighted. */
  lit: boolean;
}

export const FORMULA = '\ue000';
export const PICTURE = '\ue001';
export const ADDRESS = '\ue002';

/** A run of text a highlight cannot leave: a paragraph, a heading, a table cell, the title of a callout. */
export interface Part extends Span {
  units: Unit[];
  /** Which cell of its row, from 0; null outside tables. */
  cell: number | null;
  highlights: Span[];
  /** Bold, italic, struck text and links, with the text inside their marks. */
  wraps: (Span & { inner: Span })[];
  /** Addresses written as they are, which would swallow a "==" right behind them. */
  bare: Span[];
}

const TEXT_BLOCK = /^(?:Paragraph|ATXHeading\d|SetextHeading\d|TableCell|Task)$/;
const MARKS = new Set(['HeaderMark', 'QuoteMark', 'TaskMarker', 'EmphasisMark', 'StrikethroughMark', 'HighlightMark', 'HardBreak']);
const WRAPS = new Set(['Emphasis', 'StrongEmphasis', 'Strikethrough', 'Link']);

const letters = (s: string) => s.replace(/\s/g, '').split('');

/** Which cell of its row a TableCell is. A row may start with a "|" or not, and an empty cell has no node. */
function cellIndex(cell: Node): number {
  let bars = 0;
  let first = cell;
  for (let n = cell.prevSibling; n; n = n.prevSibling) {
    if (n.name === 'TableDelimiter') bars++;
    first = n;
  }
  return first.name === 'TableDelimiter' ? bars - 1 : bars;
}

function readBlock(text: string, block: Node): Part[] {
  /** Stretches that are not read letter by letter: what they show, or nothing for a mark. */
  const pieces: (Span & { shows: (string | null)[] })[] = [];
  const piece = (from: number, to: number, shows: (string | null)[] = []) => pieces.push({ from, to, shows });
  const highlights: Span[] = [];
  const wraps: Part['wraps'] = [];
  const bare: Span[] = [];

  const source = text.slice(block.from, block.to);
  const inQuote = block.name === 'Paragraph' && block.parent?.name === 'Blockquote' && block.parent.getChild('Paragraph')?.from === block.from;
  const callout = inQuote ? parseCallout(source.split('\n', 1)[0]) : null;
  if (callout) piece(block.from, block.from + callout.tagLength);
  const breaks = breaksIn(source, inQuote).map((b) => ({ from: block.from + b.from, to: block.from + b.to }));

  for (const atom of atomsIn(source)) {
    const from = block.from + atom.from;
    const to = block.from + atom.to;
    if (atom.text.startsWith('`') || breaks.some((b) => b.from === from)) continue;
    if (atom.text.startsWith('$')) piece(from, to, [FORMULA]);
    else {
      const link = parseWikilink(atom.text.replace(/^!?\[\[|\]\]$/g, ''));
      const embed = atom.text.startsWith('!') && (isImage(link.target) || isPdf(link.target));
      piece(from, to, embed ? [PICTURE] : letters(linkLabel(link)));
    }
  }
  const taken: Span[] = [...pieces, ...breaks];
  const isTaken = ({ from, to }: Span) => taken.some((p) => p.from <= from && to <= p.to);

  block.cursor().iterate((ref) => {
    if (isTaken(ref)) return false;
    const { name, from, to, node } = ref;
    // Half of a pair is inside a formula: for the reader neither is a mark.
    if (/^(?:Emphasis|Strikethrough)Mark$/.test(name) && node.parent!.getChildren(name).some(isTaken)) return;
    if (name === 'Highlight') highlights.push({ from, to });
    else if (MARKS.has(name)) piece(from, to);
    else if (name === 'Escape') piece(from, to, [text[from + 1]]);
    else if (name === 'Entity') piece(from, to, [null]);
    else if (name === 'Image') {
      // Without an address it is only text in brackets.
      if (!node.getChild('URL')) return;
      piece(from, to, [PICTURE]);
      return false;
    } else if (name === 'InlineCode') {
      const [open, close] = node.getChildren('CodeMark');
      piece(from, to, letters(text.slice(open.to, close.from)));
      return false;
    } else if (name === 'Autolink' || name === 'URL') {
      piece(from, to, [ADDRESS]);
      if (name === 'URL') bare.push({ from, to });
      return false;
    } else if (name === 'Link' && node.getChild('URL')) {
      const [open, close] = node.getChildren('LinkMark');
      piece(from, open.to);
      piece(close.from, to);
      taken.push({ from, to: open.to }, { from: close.from, to });
    }
    if (WRAPS.has(name) && (name !== 'Link' || node.getChild('URL'))) {
      const marks = node.getChildren(name === 'Link' ? 'LinkMark' : name === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark');
      wraps.push({ from, to, inner: { from: marks[0].to, to: marks[1].from } });
    }
  });

  pieces.sort((a, b) => a.from - b.from);
  const cell = block.name === 'TableCell' ? cellIndex(block) : null;
  const parts: Part[] = [];
  let at = block.from;
  for (const stop of [...breaks, { from: block.to, to: block.to }]) {
    const units: Unit[] = [];
    // Only the lines it is on, not the ends of those of the formula beside it.
    const start = at + /^(?:[ \t]*\n)?/.exec(text.slice(at, stop.from))![0].length;
    const end = start + text.slice(start, stop.from).replace(/\n[\s>]*$/, '').length;
    let next = pieces.findIndex((p) => p.from >= start);
    const lit = (pos: number) => highlights.some((h) => h.from <= pos && pos < h.to);
    for (let pos = start; pos < end; ) {
      const p = next === -1 ? undefined : pieces[next];
      if (p && p.from <= pos) {
        for (const ch of p.shows) units.push({ ch, from: p.from, to: p.to, lit: lit(p.from) });
        pos = Math.max(pos, p.to);
        next++;
      } else {
        if (/\S/.test(text[pos])) units.push({ ch: text[pos], from: pos, to: pos + 1, lit: lit(pos) });
        pos++;
      }
    }
    if (units.length) {
      const within = (s: Span) => s.from >= start && s.to <= end;
      parts.push({ from: start, to: end, units, cell, highlights: highlights.filter(within), wraps: wraps.filter(within), bare: bare.filter(within) });
    }
    at = stop.to;
  }
  return parts;
}

let last: { text: string; tree: Tree } | null = null;
function treeOf(text: string): Tree {
  if (last?.text !== text) last = { text, tree: parser.parse(text) };
  return last.tree;
}

/** The parts of a note between two places in it. */
export function partsIn(text: string, from: number, to: number): Part[] {
  const parts: Part[] = [];
  treeOf(text).iterate({
    from,
    to,
    enter: (node) => {
      if (!TEXT_BLOCK.test(node.name)) return;
      parts.push(...readBlock(text, node.node).filter((p) => p.from <= to && p.to >= from));
      return false;
    },
  });
  return parts;
}

/** The units of `part` a range touches, as [first, last]; null when it touches none. */
function touched(part: Part, { from, to }: Span): [number, number] | null {
  const first = part.units.findIndex((u) => u.to > from);
  if (first === -1 || part.units[first].from >= to) return null;
  let end = first;
  while (end + 1 < part.units.length && part.units[end + 1].from < to) end++;
  return [first, end];
}

const EQ = '=';

/** Widens a range, never narrows it, until marks can stand at both its ends; null when there is no such place. */
function settle(text: string, part: Part, range: Span): Span | null {
  let { from, to } = range;
  for (;;) {
    const was = { from, to };
    // One highlight, not two that touch or cross.
    for (const h of part.highlights) {
      if (h.from <= to && h.to >= from) [from, to] = [Math.min(from, h.from), Math.max(to, h.to)];
    }
    // Inside bold or a link, or around it, but not across its edge.
    for (const w of part.wraps) {
      if (from >= w.to || to <= w.from) continue;
      const inside = from >= w.inner.from && to <= w.inner.to && (from > w.inner.from || to < w.inner.to);
      if (!inside) [from, to] = [Math.min(from, w.from), Math.max(to, w.to)];
    }
    // A "=" right beside a mark would make it three: take in what is beyond it too.
    if ((text[from] === EQ || text[from - 1] === EQ) && !part.highlights.some((h) => h.from === from)) {
      const before = part.units.findLast((u) => u.to <= from);
      if (!before) return null;
      from = before.from;
    }
    if ((text[to] === EQ || text[to - 1] === EQ) && !part.highlights.some((h) => h.to === to)) {
      const after = part.units.find((u) => u.from >= to);
      if (!after) return null;
      to = after.to;
    }
    if (from === was.from && to === was.to) return { from, to };
  }
}

const clearing = (h: Span): Change[] => [
  { from: h.from, to: h.from + 2, insert: '' },
  { from: h.to - 2, to: h.to, insert: '' },
];

/** Makes one highlight of `span`, out of those inside it. */
function marking(text: string, part: Part, { from, to }: Span): Change[] {
  const old = part.highlights.filter((h) => h.from >= from && h.to <= to);
  // "https://a.b/c==" would be all address: "<https://a.b/c>==" is not.
  const url = part.bare.find((b) => b.to === to && /^https?:\/\/[^\s/?#]+[/?#]/i.test(text.slice(b.from, b.to)));
  const out = old.flatMap(clearing).filter((c) => c.from !== from && c.to !== to);
  if (!old.some((h) => h.from === from)) out.push({ from, to: from, insert: url?.from === from ? '==<' : '==' });
  if (url && url.from > from) out.push({ from: url.from, to: url.from, insert: '<' });
  if (!old.some((h) => h.to === to)) out.push({ from: to, to, insert: url ? '>==' : '==' });
  return out;
}

const inOrder = (changes: Change[]) => changes.sort((a, b) => a.from - b.from || a.to - b.to);

export function applyChanges(text: string, changes: Change[]): string {
  let out = '';
  let at = 0;
  for (const c of changes) {
    out += text.slice(at, c.from) + c.insert;
    at = c.to;
  }
  return out + text.slice(at);
}

export interface HighlightPlan {
  /** The text is highlighted already, and the changes clear that. */
  clears: boolean;
  changes: Change[];
}

/** What to change in a note to highlight these ranges, or to clear them when they are highlighted; null when nothing in them can be. */
export function planHighlight(text: string, ranges: Span[]): HighlightPlan | null {
  const picked = new Map<number, { part: Part; span: Span; lit: boolean }>();
  for (const range of ranges) {
    for (const part of partsIn(text, range.from, range.to)) {
      const units = part.units.filter((u) => u.to > range.from && u.from < range.to);
      // Nothing comes before a "=" at the very start, or after one at the end, so it stays outside.
      while (units[0] === part.units[0] && units[0]?.ch === EQ) units.shift();
      while (units.length && units.at(-1) === part.units.at(-1) && units.at(-1)!.ch === EQ) units.pop();
      if (!units.length || picked.has(part.from)) continue;
      picked.set(part.from, { part, span: { from: units[0].from, to: units.at(-1)!.to }, lit: units.every((u) => u.lit) });
    }
  }
  const all = [...picked.values()];
  if (!all.length) return null;
  if (all.every((p) => p.lit)) {
    const hit = all.flatMap(({ part, span }) => part.highlights.filter((h) => h.from < span.to && h.to > span.from));
    return { clears: true, changes: inOrder(hit.flatMap(clearing)) };
  }

  let jobs = all.flatMap(({ part, span, lit }) => {
    const settled = lit ? null : settle(text, part, span);
    return settled ? [{ part, span: settled }] : [];
  });
  while (jobs.length) {
    const changes = inOrder(jobs.flatMap((j) => marking(text, j.part, j.span)));
    const next = applyChanges(text, changes);
    const moved = (pos: number, after: boolean) =>
      changes.reduce((n, c) => (c.from < pos || (after && c.from === pos) ? n + c.insert.length - (c.to - c.from) : n), pos);
    /** Read again, the part has the same text, and what is highlighted is what was asked for. */
    const holds = ({ part, span }: (typeof jobs)[number]) => {
      const [from, to] = [moved(part.from, false), moved(part.to, true)];
      return partsIn(next, from, to).some(
        (p) =>
          p.from === from &&
          p.units.length === part.units.length &&
          p.units.every((u, i) => {
            const old = part.units[i];
            return u.ch === old.ch && u.lit === (old.lit || (old.from >= span.from && old.to <= span.to));
          }),
      );
    };
    const failed = new Set(jobs.filter((j) => !holds(j)));
    if (!failed.size) return { clears: false, changes };
    // Marks beside a letter can undo bold ("a**==b==c**"): then highlight all of what is bold.
    jobs = jobs.flatMap((j) => {
      if (!failed.has(j)) return [j];
      const wider = j.part.wraps
        .filter((w) => w.from <= j.span.from && w.to >= j.span.to && w.to - w.from > j.span.to - j.span.from)
        .sort((a, b) => a.to - a.from - (b.to - b.from))[0];
      const span = wider && settle(text, j.part, wider);
      return span ? [{ part: j.part, span }] : [];
    });
  }
  return null;
}

/** The highlight around a place in a note, as changes that clear it. */
export function clearHighlightAt(text: string, pos: number): Change[] | null {
  const hit = partsIn(text, pos, pos)
    .flatMap((p) => p.highlights)
    .find((h) => h.from < pos && pos < h.to);
  return hit ? clearing(hit) : null;
}
