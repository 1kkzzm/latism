/** Searching the text of a PDF, and marking what was found on the pages that are on screen. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { normalizeUnicode, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';

export interface FindHit {
  page: number;
  /** Which match on that page, from 0. */
  index: number;
}

const pageText = new WeakMap<PDFDocumentProxy, Map<number, string>>();

async function textOf(doc: PDFDocumentProxy, page: number): Promise<string> {
  let pages = pageText.get(doc);
  if (!pages) pageText.set(doc, (pages = new Map()));
  let text = pages.get(page);
  if (text === undefined) {
    const content = await (await doc.getPage(page)).getTextContent();
    text = content.items.map((it) => ('str' in it ? it.str : '')).join('');
    pages.set(page, text);
  }
  return text;
}

/**
 * Matches of `query` in the whole document. The search starts at the page being read and goes round, so the
 * first match shows at once; the count fills in as the other pages are searched. `onHit` brings one into view.
 */
export function useFind(
  doc: PDFDocumentProxy | null,
  query: string,
  currentPage: { current: number },
  onHit: (page: number) => void,
) {
  /** Matches on each page searched so far. */
  const [counts, setCounts] = useState<number[]>([]);
  const [active, setActive] = useState<FindHit | null>(null);
  const [searching, setSearching] = useState(false);
  const showHit = useRef(onHit);
  showHit.current = onHit;

  useEffect(() => {
    setCounts([]);
    setActive(null);
    const folded = foldPlain(query.trim());
    if (!doc || !folded) return setSearching(false);
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      const found: number[] = Array(doc.numPages).fill(0);
      const start = Math.min(currentPage.current, doc.numPages);
      let first = true;
      let shownAt = performance.now();
      for (let i = 0; i < doc.numPages; i++) {
        const page = ((start - 1 + i) % doc.numPages) + 1;
        const n = countPageMatches(await textOf(doc, page).catch(() => ''), folded);
        if (cancelled) return;
        found[page - 1] = n;
        if (n && first) {
          first = false;
          setActive({ page, index: 0 });
          showHit.current(page);
          setCounts([...found]);
        } else if (performance.now() - shownAt > 200) {
          shownAt = performance.now();
          setCounts([...found]);
        }
      }
      setCounts(found);
      setSearching(false);
    }, 140);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [doc, query]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = useMemo(() => counts.reduce((a, b) => a + b, 0), [counts]);
  const position = active ? counts.slice(0, active.page - 1).reduce((a, b) => a + b, 0) + active.index + 1 : 0;

  const step = (dir: 1 | -1) => {
    if (!active || !total) return;
    let { page, index } = active;
    index += dir;
    while (index < 0 || index >= (counts[page - 1] ?? 0)) {
      page = ((page - 1 + dir + counts.length) % counts.length) + 1;
      index = dir > 0 ? 0 : (counts[page - 1] ?? 0) - 1;
    }
    setActive({ page, index });
    showHit.current(page);
  };

  return { active, total, position, searching, step };
}

// ------------------------------------------------------------ matching

const origSpanText = new WeakMap<HTMLElement, string>();

function foldSearchWithMap(input: string): { folded: string; origAt: number[] } {
  let folded = '';
  const origAt: number[] = [];
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    const ch = code >= 0xd800 && code <= 0xdbff && i + 1 < input.length ? input.slice(i, i + 2) : input[i];
    const norm = String(normalizeUnicode(ch))
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/[đĐ]/g, 'd')
      .toLowerCase();
    for (let k = 0; k < norm.length; k++) {
      folded += norm[k];
      origAt.push(i);
    }
    if (ch.length === 2) i++;
  }
  return { folded, origAt };
}

function foldPlain(input: string): string {
  return String(normalizeUnicode(input))
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();
}

function countPageMatches(pageText: string, foldedQuery: string): number {
  if (!foldedQuery) return 0;
  const hay = foldPlain(pageText);
  let count = 0;
  let pos = 0;
  while (pos <= hay.length - foldedQuery.length) {
    const idx = hay.indexOf(foldedQuery, pos);
    if (idx === -1) break;
    count++;
    pos = idx + Math.max(1, foldedQuery.length);
  }
  return count;
}

export function clearFindMarks(container: HTMLDivElement) {
  for (const el of container.querySelectorAll<HTMLElement>('span')) {
    const orig = origSpanText.get(el);
    if (orig !== undefined && (el.querySelector('mark') || el.textContent !== orig)) {
      el.textContent = orig;
    }
  }
}

export function applyFindMarks(container: HTMLDivElement, query: string, activeIdxOnPage: number | null) {
  const leafSpans = [...container.querySelectorAll<HTMLElement>('span')].filter(
    (s) => !s.classList.contains('markedContent') && s.getAttribute('role') !== 'img',
  );
  // Restore original text before computing offsets cleanly.
  let fullText = '';
  const spanSegs: { el: HTMLElement; orig: string; start: number; end: number }[] = [];
  for (const el of leafSpans) {
    let orig = origSpanText.get(el);
    if (orig === undefined) {
      orig = el.textContent ?? '';
      origSpanText.set(el, orig);
    } else if (el.querySelector('mark')) {
      el.textContent = orig;
    }
    if (!orig) continue;
    const start = fullText.length;
    fullText += orig;
    spanSegs.push({ el, orig, start, end: fullText.length });
  }

  const foldedQuery = foldPlain(query.trim());
  if (!foldedQuery || spanSegs.length === 0) return;

  const { folded, origAt } = foldSearchWithMap(fullText);
  const ranges: { start: number; end: number; current: boolean }[] = [];
  let pos = 0;
  let matchIdx = 0;
  while (pos <= folded.length - foldedQuery.length) {
    const hit = folded.indexOf(foldedQuery, pos);
    if (hit === -1) break;
    const endFold = hit + foldedQuery.length;
    const origStart = origAt[hit];
    let origEnd: number;
    if (endFold >= origAt.length) {
      origEnd = fullText.length;
    } else if (endFold > 0 && origAt[endFold] === origAt[endFold - 1]) {
      let stepEnd = endFold;
      while (stepEnd < origAt.length && origAt[stepEnd] === origAt[endFold - 1]) stepEnd++;
      origEnd = stepEnd < origAt.length ? origAt[stepEnd] : fullText.length;
    } else {
      origEnd = origAt[endFold];
    }
    ranges.push({ start: origStart, end: Math.max(origStart + 1, origEnd), current: activeIdxOnPage === matchIdx });
    matchIdx++;
    pos = hit + Math.max(1, foldedQuery.length);
  }
  if (ranges.length === 0) return;

  let firstCurrentEl: HTMLElement | null = null;
  for (const seg of spanSegs) {
    const overlapping = ranges.filter((r) => r.end > seg.start && r.start < seg.end);
    if (overlapping.length === 0) continue;
    const frag = document.createDocumentFragment();
    let cursor = seg.start;
    for (const r of overlapping) {
      const s = Math.max(seg.start, r.start);
      const e = Math.min(seg.end, r.end);
      if (s > cursor) frag.append(seg.orig.slice(cursor - seg.start, s - seg.start));
      const mark = document.createElement('mark');
      mark.className = r.current ? 'pdf-find-hit pdf-find-current' : 'pdf-find-hit';
      mark.textContent = seg.orig.slice(s - seg.start, e - seg.start);
      frag.append(mark);
      if (r.current && !firstCurrentEl) firstCurrentEl = mark;
      cursor = e;
    }
    if (cursor < seg.end) frag.append(seg.orig.slice(cursor - seg.start));
    seg.el.replaceChildren(frag);
  }
  firstCurrentEl?.scrollIntoView({ block: 'center', inline: 'nearest' });
}
