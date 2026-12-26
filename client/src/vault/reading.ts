import { ADDRESS, FORMULA, PICTURE, partsIn, type Span, type Unit } from './highlight';

/** The reading view as a page: drawing it, and finding the Markdown behind what is selected on it. */

/** What each child of a reading view was made from. */
const drawn = new WeakMap<HTMLElement, string[]>();

/**
 * Puts `html` in `root` but keeps the blocks at its top level that are the same as before. Their
 * diagrams are drawn already, so the page does not jump when one paragraph changes.
 */
export function drawReading(root: HTMLElement, html: string) {
  const template = document.createElement('template');
  template.innerHTML = html;
  const nodes = [...template.content.childNodes];
  const next = nodes.map((n) => (n instanceof Element ? n.outerHTML : (n.textContent ?? '')));
  const now = [...root.childNodes];
  const known = drawn.get(root);
  const before = known?.length === now.length ? known : now.map(() => '');

  let head = 0;
  while (head < next.length && head < before.length && next[head] === before[head]) head++;
  let tail = 0;
  while (tail < Math.min(next.length, before.length) - head && next[next.length - 1 - tail] === before[before.length - 1 - tail]) tail++;
  const old = now.slice(head, now.length - tail);
  const fresh = nodes.slice(head, nodes.length - tail);

  // A callout the reader opened stays open.
  const folds = (list: ChildNode[]) =>
    list.flatMap((n) => (n instanceof Element ? [...(n.matches('details') ? [n] : []), ...n.querySelectorAll('details')] : [])) as HTMLDetailsElement[];
  const wasOpen = folds(old).map((d) => d.open);
  const isNew = folds(fresh);
  if (isNew.length === wasOpen.length) isNew.forEach((d, i) => (d.open = wasOpen[i]));

  const anchor = now[now.length - tail] ?? null;
  old.forEach((n) => n.remove());
  for (const n of fresh) root.insertBefore(n, anchor);
  drawn.set(root, next);
}

/** Set apart from the text around them; what they hold is not part of it. */
const NOT_TEXT = 'ul, ol, pre, table, blockquote, div, details, p, h1, h2, h3, h4, h5, h6, hr, input, svg, [data-src]';

interface Seen {
  ch: string;
  node: Node;
  /** Where in a text node; null for a formula, a picture or an address. */
  at: number | null;
}

/** What a block shows, unit by unit, as `partsIn` reads it from the source. */
function seenIn(block: Element): Seen[] {
  const out: Seen[] = [];
  const walk = (parent: Node) => {
    for (const node of parent.childNodes) {
      if (node instanceof Text) {
        for (let at = 0; at < node.data.length; at++) if (/\S/.test(node.data[at])) out.push({ ch: node.data[at], node, at });
      } else if (node instanceof Element) {
        if (node.matches('.katex, .katex-error')) out.push({ ch: FORMULA, node, at: null });
        else if (node.matches('img, .pdf-embed-card')) out.push({ ch: PICTURE, node, at: null });
        else if (node.matches('a[data-auto]')) out.push({ ch: ADDRESS, node, at: null });
        else if (!node.matches(NOT_TEXT)) walk(node);
      }
    }
  };
  walk(block);
  return out;
}

const same = (units: Unit[], seen: Seen[]) => units.length === seen.length && units.every((u, i) => u.ch === null || u.ch === seen[i].ch);

/** Where in `source` the selected text of a reading view is; blocks that do not match it are left out. */
export function sourceRanges(root: HTMLElement, range: Range, source: string): Span[] {
  const starts = [0];
  for (let i = source.indexOf('\n'); i !== -1; i = source.indexOf('\n', i + 1)) starts.push(i + 1);
  const selected = ({ node, at }: Seen) =>
    at === null ? range.intersectsNode(node) : range.comparePoint(node, at) === 0 && range.comparePoint(node, at + 1) === 0;

  const out: Span[] = [];
  for (const block of root.querySelectorAll<HTMLElement>('[data-src]')) {
    if (!range.intersectsNode(block)) continue;
    const seen = seenIn(block);
    const first = seen.findIndex(selected);
    if (first === -1) continue;
    const last = seen.findLastIndex(selected);
    const [a, b] = block.dataset.src!.split('-').map(Number);
    const from = starts[a - 1];
    const to = (starts[b] ?? source.length + 1) - 1;
    const cell = block instanceof HTMLTableCellElement ? block.cellIndex : null;
    const part = partsIn(source, from, to).find((p) => p.from >= from && p.to <= to && p.cell === cell && same(p.units, seen));
    if (part) out.push({ from: part.units[first].from, to: part.units[last].to });
  }
  return out;
}
