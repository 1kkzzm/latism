import type { InlineContext, MarkdownConfig } from '@lezer/markdown';
import { tags } from '@lezer/highlight';
import type { MarkdownIt, StateInline } from 'markdown-it';
import { parseCallout } from './callouts';

/**
 * What notes add to Markdown inside a line: [[links]], $math$ and ==highlights==. A highlight is
 * read twice, by the editor (Lezer) and by the reading view (markdown-it), with the same rule: a mark
 * is exactly two "=" and has text, not a space, on its inner side. So "a == b" stays as it is.
 */

export const INLINE_DISPLAY_MATH = /(?<!\\)\$\$((?:\\.|[^$\n]|\$(?!\$))+?)(?<!\\)\$\$/g;
export const INLINE_MATH = /(?<![\\$])\$(?!\s|\$)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)/g;
export const WIKILINK = /(!?)\[\[([^[\]\n]+)\]\]/g;

/** Code, links to notes and math, whichever starts first: "==" inside them is not a mark. */
const ATOM = new RegExp(
  [/(?<![`\\])(`+)(?!`)[^]*?(?<!`)\1(?!`)/, /!?\[\[[^[\]\n]+\]\]/, /(?<!\\)\$\$[^]+?(?<!\\)\$\$/, INLINE_MATH].map((r) => r.source).join('|'),
  'g',
);

export interface Atom {
  from: number;
  to: number;
  text: string;
}

export function atomsIn(text: string): Atom[] {
  return [...text.matchAll(ATOM)].map((m) => ({ from: m.index, to: m.index + m[0].length, text: m[0] }));
}

/**
 * Where a paragraph is really several, for the reader: after the title of a callout, and at "$$" on
 * lines of its own. No highlight goes across.
 */
export function breaksIn(paragraph: string, inQuote = true): { from: number; to: number }[] {
  const end = paragraph.indexOf('\n');
  const title = inQuote && end !== -1 && parseCallout(paragraph.slice(0, end)) ? [{ from: end, to: end + 1 }] : [];
  const math = atomsIn(paragraph).filter(({ from, to, text }) => {
    if (!text.startsWith('$$')) return false;
    const before = paragraph.slice(paragraph.lastIndexOf('\n', from - 1) + 1, from);
    return /^[\s>]*$/.test(before) && /^[ \t]*(?:\n|$)/.test(paragraph.slice(to));
  });
  return [...title, ...math];
}

const EQ = 0x3d;

/** One per stretch between breaks: only delimiters of the same type pair up. */
const delimiters: { resolve: string; mark: string }[] = [];
const delimiter = (n: number) => (delimiters[n] ??= { resolve: 'Highlight', mark: 'HighlightMark' });

/** The block of text being read, from its start. */
let block = { text: '', atoms: [] as Atom[] };
function blockOf(cx: InlineContext) {
  const text = cx.slice(cx.offset, cx.end);
  if (text !== block.text) block = { text, atoms: atomsIn(text) };
  return block;
}

/**
 * For the editor: Highlight nodes, with a HighlightMark at each end, and InlineMath. Without the
 * latter the "_" of one formula and the "_" of the next would make what is between them italic.
 */
export const noteSyntax: MarkdownConfig = {
  defineNodes: [{ name: 'Highlight' }, { name: 'HighlightMark', style: tags.processingInstruction }, { name: 'InlineMath' }],
  parseInline: [
    {
      name: 'InlineMath',
      parse(cx, next, pos) {
        if (next !== 0x24 /* $ */) return -1;
        const math = blockOf(cx).atoms.find((a) => a.from === pos - cx.offset);
        return math ? cx.addElement(cx.elt('InlineMath', pos, cx.offset + math.to)) : -1;
      },
      before: 'Escape',
    },
    {
      name: 'Highlight',
      parse(cx, next, pos) {
        if (next !== EQ || cx.char(pos + 1) !== EQ || cx.char(pos + 2) === EQ || cx.slice(pos - 1, pos) === '=') return -1;
        const at = pos - cx.offset;
        const { text, atoms } = blockOf(cx);
        if (atoms.some((a) => a.from <= at && at < a.to)) return -1;
        const stretch = breaksIn(text).filter((b) => b.from < at).length;
        return cx.addDelimiter(delimiter(stretch), pos, pos + 2, /\S/.test(cx.slice(pos + 2, pos + 3)), /\S/.test(cx.slice(pos - 1, pos)));
      },
      after: 'Emphasis',
    },
  ],
};

function markRule(state: StateInline, silent: boolean): boolean {
  const { src, pos } = state;
  if (silent || src.charCodeAt(pos) !== EQ || src.charCodeAt(pos + 1) !== EQ) return false;
  if (src.charCodeAt(pos + 2) === EQ || src.charCodeAt(pos - 1) === EQ) return false;
  state.push('text', '', 0).content = '==';
  state.delimiters.push({
    marker: EQ,
    length: 0,
    token: state.tokens.length - 1,
    end: -1,
    open: /\S/.test(src.charAt(pos + 2)),
    close: /\S/.test(src.charAt(pos - 1)),
  });
  state.pos += 2;
  return true;
}

/** Turns the pairs markdown-it matched into <mark>. */
function markPairs(state: StateInline): boolean {
  for (const delimiters of [state.delimiters, ...state.tokens_meta.map((m) => m?.delimiters)]) {
    for (const open of delimiters ?? []) {
      if (open.marker !== EQ || open.end === -1) continue;
      for (const [at, type, nesting] of [[open.token, 'mark_open', 1], [delimiters![open.end].token, 'mark_close', -1]] as const) {
        Object.assign(state.tokens[at], { type, tag: 'mark', nesting, markup: '==', content: '' });
      }
    }
  }
  return false;
}

/** For the reading view: <mark>. */
export function highlightPlugin(md: MarkdownIt) {
  md.inline.ruler.before('emphasis', 'mark', markRule);
  md.inline.ruler2.before('emphasis', 'mark', markPairs);
}
