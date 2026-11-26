import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ClipboardEvent as ReactClipboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import {
  getDocument,
  GlobalWorkerOptions,
  normalizeUnicode,
  TextLayer,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type RenderTask,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type { SyncTexPosition } from '../api';
import { Icon } from './Icon';

GlobalWorkerOptions.workerSrc = workerUrl;

const activeTextLayers = new Map<HTMLDivElement, HTMLDivElement>();
let selectionAC: AbortController | null = null;
let isFirefoxOrModernChromium: boolean | undefined;
let prevRange: Range | null = null;

function resetLayer(end: HTMLDivElement, layer: HTMLDivElement) {
  if (end.parentElement !== layer || layer.lastElementChild !== end) {
    layer.append(end);
  }
  end.style.width = '';
  end.style.height = '';
  end.style.userSelect = '';
  layer.classList.remove('selecting');
}

function ensureGlobalSelectionListeners() {
  if (selectionAC) return;
  selectionAC = new AbortController();
  const { signal } = selectionAC;
  let isPointerDown = false;
  prevRange = null;

  document.addEventListener('pointerdown', () => {
    isPointerDown = true;
  }, { signal });

  document.addEventListener('pointerup', () => {
    isPointerDown = false;
    activeTextLayers.forEach(resetLayer);
  }, { signal });

  window.addEventListener('blur', () => {
    isPointerDown = false;
    activeTextLayers.forEach(resetLayer);
  }, { signal });

  document.addEventListener('keyup', () => {
    if (!isPointerDown) activeTextLayers.forEach(resetLayer);
  }, { signal });

  document.addEventListener('selectionchange', () => {
    const sel = document.getSelection();
    if (!sel || sel.rangeCount === 0) {
      activeTextLayers.forEach(resetLayer);
      return;
    }

    const hitLayers = new Set<HTMLDivElement>();
    for (let i = 0; i < sel.rangeCount; i++) {
      const range = sel.getRangeAt(i);
      if (range.collapsed && !isPointerDown) continue;
      for (const layerDiv of activeTextLayers.keys()) {
        if (!hitLayers.has(layerDiv) && range.intersectsNode(layerDiv)) {
          hitLayers.add(layerDiv);
        }
      }
    }

    for (const [layerDiv, endDiv] of activeTextLayers) {
      if (hitLayers.has(layerDiv)) {
        layerDiv.classList.add('selecting');
      } else {
        resetLayer(endDiv, layerDiv);
      }
    }

    if (isFirefoxOrModernChromium === undefined) {
      const firstEnd = activeTextLayers.values().next().value;
      if (firstEnd) {
        isFirefoxOrModernChromium = getComputedStyle(firstEnd).getPropertyValue('-moz-user-select') === 'none';
      }
      if (!isFirefoxOrModernChromium) {
        const nav = navigator as Navigator & {
          userAgentData?: { brands: { brand: string; version: string }[] };
        };
        const chromiumVersion = nav.userAgentData
          ? nav.userAgentData.brands.find(({ brand }) => brand === 'Chromium')?.version
          : /\bChrome\/(\d+)\b/.exec(navigator.userAgent)?.[1];
        isFirefoxOrModernChromium = !!chromiumVersion && parseInt(chromiumVersion, 10) >= 148;
      }
    }
    if (isFirefoxOrModernChromium || hitLayers.size === 0) return;

    const range = sel.getRangeAt(0);
    let modifyStart = false;
    if (prevRange !== null && prevRange.startContainer.isConnected && prevRange.endContainer.isConnected) {
      try {
        modifyStart =
          range.compareBoundaryPoints(Range.END_TO_END, prevRange) === 0 ||
          range.compareBoundaryPoints(Range.START_TO_END, prevRange) === 0;
      } catch {
        modifyStart = false;
      }
    }

    let anchor: Node | null = modifyStart ? range.startContainer : range.endContainer;
    if (anchor.nodeType === Node.TEXT_NODE) {
      anchor = anchor.parentNode;
    }
    if (anchor instanceof Element && anchor.classList.contains('highlight')) {
      anchor = anchor.parentNode;
    }
    if (!modifyStart && range.endOffset === 0) {
      while (anchor) {
        while (anchor && !anchor.previousSibling) {
          anchor = anchor.parentNode;
        }
        anchor = anchor?.previousSibling ?? null;
        if (anchor && anchor.childNodes.length > 0) break;
      }
    }

    const anchorEl = anchor instanceof Element ? anchor : null;
    const parentTextLayer = anchorEl?.parentElement?.closest('.textLayer');
    if (parentTextLayer instanceof HTMLDivElement) {
      const endDiv = activeTextLayers.get(parentTextLayer);
      if (endDiv && anchorEl?.parentElement) {
        endDiv.style.width = parentTextLayer.style.width;
        endDiv.style.height = parentTextLayer.style.height;
        endDiv.style.userSelect = 'text';
        anchorEl.parentElement.insertBefore(endDiv, modifyStart ? anchorEl : anchorEl.nextSibling);
      }
    }
    prevRange = range.cloneRange();
  }, { signal });
}

function registerTextLayer(container: HTMLDivElement, end: HTMLDivElement) {
  activeTextLayers.set(container, end);
  ensureGlobalSelectionListeners();
}

function unregisterTextLayer(container: HTMLDivElement) {
  activeTextLayers.delete(container);
  if (activeTextLayers.size === 0) {
    selectionAC?.abort();
    selectionAC = null;
    prevRange = null;
    TextLayer.cleanup();
  }
}

// ------------------------------------------------------------ Find & Link helpers

interface PdfLinkBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  wPct: number;
  hPct: number;
  lPct: number;
  tPct: number;
  url?: string;
  dest?: unknown;
}

interface FindHit {
  page: number;
  pageMatchIdx: number;
}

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

function clearFindMarks(container: HTMLDivElement) {
  for (const el of container.querySelectorAll<HTMLElement>('span')) {
    const orig = origSpanText.get(el);
    if (orig !== undefined && (el.querySelector('mark') || el.textContent !== orig)) {
      el.textContent = orig;
    }
  }
}

function applyFindMarks(container: HTMLDivElement, query: string, activeIdxOnPage: number | null) {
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

interface Props {
  url: string | null;
  /** Change `nonce` to flash the highlight again. */
  highlight?: { pos: SyncTexPosition; nonce: number } | null;
  onReverse?: (page: number, x: number, y: number) => void;
  /** Controls shown at the start of the viewer's toolbar (compile, engine, log, status). */
  toolbarStart?: ReactNode;
  compiling?: boolean;
  /** Separate zoom preference key when used for standalone uploaded/vault PDFs. */
  zoomStorageKey?: string;
  /** Optional target page to scroll to once the document loads (or changes nonce). */
  initialPage?: { page: number; nonce: number } | null;
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

type Zoom = 'fit' | 'page' | number;
const ZOOM_KEY = 'latism:pdf-zoom';
const ZOOM_STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const PAGE_GAP = 12;

function readStoredZoom(key = ZOOM_KEY): Zoom {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return 'fit';
    const parsed = JSON.parse(raw);
    if (parsed === 'fit' || parsed === 'page') return parsed;
    if (typeof parsed === 'number' && Number.isFinite(parsed) && parsed >= 0.25 && parsed <= 4) return parsed;
  } catch {
    /* ignore */
  }
  return 'fit';
}

function basePdfIdentity(url: string | null): string | null {
  if (!url) return null;
  const q = url.indexOf('?');
  if (q === -1) return url;
  const base = url.slice(0, q);
  const params = new URLSearchParams(url.slice(q + 1));
  params.delete('v');
  const rest = params.toString();
  return rest ? `${base}?${rest}` : base;
}

export const PdfViewer = memo(function PdfViewer({
  url,
  highlight = null,
  onReverse,
  toolbarStart,
  compiling,
  zoomStorageKey,
  initialPage = null,
}: Props) {
  const storageKey = zoomStorageKey ?? ZOOM_KEY;
  const viewerRef = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<{ w: number; h: number }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoomState] = useState<Zoom>(() => readStoredZoom(storageKey));
  const [boxSize, setBoxSize] = useState({ w: 0, h: 0 });
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findHits, setFindHits] = useState<FindHit[]>([]);
  const [findActive, setFindActive] = useState(0);
  const pageTextCache = useRef<WeakMap<PDFDocumentProxy, Map<number, string>>>(new WeakMap());
  const scrollRatio = useRef(0);
  const lastScrollRatioRef = useRef(0);
  const prevBaseUrlRef = useRef<string | null>(basePdfIdentity(url));
  const appliedInitialNonce = useRef<number | null>(null);
  const initialPageRef = useRef(initialPage);
  initialPageRef.current = initialPage;

  const setZoom = useCallback(
    (next: Zoom) => {
      setZoomState(next);
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        /* storage full or blocked */
      }
    },
    [storageKey],
  );

  // Load (or reload after a compile) the document.
  useEffect(() => {
    const nextBase = basePdfIdentity(url);
    const sameDoc = prevBaseUrlRef.current === nextBase;
    prevBaseUrlRef.current = nextBase;

    if (!url) {
      scrollRatio.current = 0;
      lastScrollRatioRef.current = 0;
      setDoc(null);
      setSizes([]);
      setError(null);
      setRenderScale(0);
      return;
    }
    if (!sameDoc) lastScrollRatioRef.current = 0;
    let cancelled = false;
    let settled = false;
    const task = getDocument({ url });
    task.promise
      .then(async (pdf) => {
        const indices = Array.from({ length: pdf.numPages }, (_, i) => i + 1);
        const s = await Promise.all(
          indices.map(async (pageNo) => {
            const vp = (await pdf.getPage(pageNo)).getViewport({ scale: 1 });
            return { w: vp.width, h: vp.height };
          }),
        );
        if (cancelled) return pdf.loadingTask.destroy();
        settled = true;
        const el = scroller.current;
        if (el) scrollRatio.current = sameDoc ? el.scrollTop / Math.max(1, el.scrollHeight) : 0;
        setSizes(s);
        setDoc(pdf);
        setError(null);
      })
      .catch((err) => !cancelled && setError(String(err?.message ?? err)));
    return () => {
      cancelled = true;
      if (!settled) void task.destroy().catch(() => {});
    };
  }, [url]);

  // Free the previous document once a new one replaces it.
  useEffect(() => () => void doc?.loadingTask.destroy(), [doc]);

  // Track container dimensions immediately for 60fps Fit width / Fit page CSS scaling.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setBoxSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const maxW = Math.max(1, ...sizes.map((s) => s.w));
  const maxH = Math.max(1, ...sizes.map((s) => s.h));
  const scale =
    zoom === 'fit'
      ? Math.max(0.2, (boxSize.w - 32) / maxW)
      : zoom === 'page'
        ? Math.max(0.2, Math.min((boxSize.w - 32) / maxW, (boxSize.h - 24) / maxH))
        : zoom;

  const ready = doc !== null && sizes.length > 0;
  const safePage = ready ? Math.min(Math.max(1, currentPage), sizes.length) : 1;

  const [renderScale, setRenderScale] = useState(0);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const lastScaleChangeAt = useRef(0);
  const prevZoomRef = useRef(zoom);
  const prevReadyRef = useRef(false);
  const renderTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    window.clearTimeout(renderTimerRef.current);
    if (!ready) {
      prevReadyRef.current = false;
      setRenderScale(0);
      return;
    }
    const now = performance.now();
    const justReady = !prevReadyRef.current;
    const zoomChanged = prevZoomRef.current !== zoom;
    const rapid = now - lastScaleChangeAt.current < 150;
    prevReadyRef.current = true;
    prevZoomRef.current = zoom;
    lastScaleChangeAt.current = now;

    if (justReady || (!document.body.classList.contains('dragging') && (zoomChanged || !rapid))) {
      setRenderScale(scale);
      return;
    }
    renderTimerRef.current = window.setTimeout(() => {
      setRenderScale(scaleRef.current);
    }, 130);
    return () => window.clearTimeout(renderTimerRef.current);
  }, [scale, zoom, ready]);

  useEffect(() => {
    const flush = () => {
      window.clearTimeout(renderTimerRef.current);
      if (prevReadyRef.current) setRenderScale(scaleRef.current);
    };
    window.addEventListener('latism:drag-end', flush);
    return () => window.removeEventListener('latism:drag-end', flush);
  }, []);

  const effectiveRenderScale = renderScale > 0 ? renderScale : scale;

  useEffect(() => {
    if (ready && currentPage > sizes.length) setCurrentPage(sizes.length);
  }, [ready, currentPage, sizes.length]);

  useEffect(() => {
    setPageInput(String(safePage));
  }, [safePage]);

  // Keep the reading position when a recompiled version of the same PDF arrives.
  useLayoutEffect(() => {
    const el = scroller.current;
    const init = initialPageRef.current;
    if (init && appliedInitialNonce.current !== init.nonce) return;
    if (el && doc) el.scrollTop = scrollRatio.current * el.scrollHeight;
  }, [doc]);

  const prevScaleRef = useRef(scale);
  const prevDocForScaleRef = useRef(doc);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (
      doc &&
      prevDocForScaleRef.current === doc &&
      prevScaleRef.current !== scale &&
      el &&
      lastScrollRatioRef.current > 0
    ) {
      el.scrollTop = lastScrollRatioRef.current * el.scrollHeight;
    }
    prevScaleRef.current = scale;
    prevDocForScaleRef.current = doc;
  }, [scale, doc]);

  const pageTop = useCallback(
    (page: number) => {
      let top = PAGE_GAP;
      for (let i = 0; i < page - 1 && i < sizes.length; i++) top += sizes[i].h * scale + PAGE_GAP;
      return top;
    },
    [sizes, scale],
  );

  // Jump to the requested initial/linked page once dimensions are known.
  useEffect(() => {
    if (!ready || !initialPage || !scroller.current || boxSize.w <= 0) return;
    if (appliedInitialNonce.current === initialPage.nonce) return;
    appliedInitialNonce.current = initialPage.nonce;
    const target = Math.min(sizes.length, Math.max(1, initialPage.page));
    setCurrentPage(target);
    setPageInput(String(target));
    scroller.current.scrollTo({
      top: pageTop(target) - PAGE_GAP,
      behavior: 'auto',
    });
  }, [ready, initialPage, sizes.length, pageTop, boxSize.w]);

  // Scroll to and flash a SyncTeX location.
  const [flash, setFlash] = useState<SyncTexPosition | null>(null);
  useEffect(() => {
    if (!highlight || !scroller.current) return;
    const { pos } = highlight;
    const top = pageTop(pos.page) + (pos.v - pos.height) * scale;
    scroller.current.scrollTo({ top: top - scroller.current.clientHeight / 3, behavior: reducedMotion() ? 'auto' : 'smooth' });
    setFlash(pos);
    const t = setTimeout(() => setFlash(null), 2000);
    return () => clearTimeout(t);
  }, [highlight]); // eslint-disable-line react-hooks/exhaustive-deps

  const onScroll = () => {
    const el = scroller.current;
    if (!el || sizes.length === 0) return;
    lastScrollRatioRef.current = el.scrollTop / Math.max(1, el.scrollHeight);
    const mid = el.scrollTop + el.clientHeight / 3;
    let page = 1;
    while (page < sizes.length && pageTop(page + 1) <= mid) page++;
    if (page !== currentPage) setCurrentPage(page);
  };

  const step = (dir: 1 | -1) => {
    const idx = ZOOM_STEPS.findIndex((z) => z >= scale - 0.001);
    const next = ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, (idx === -1 ? ZOOM_STEPS.length : idx) + dir))];
    setZoom(next);
  };

  // Ctrl+wheel zoom: accumulate trackpad pinch delta so zoom steps smoothly instead of jumping.
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let acc = 0;
    let resetTimer: number | undefined;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      acc += e.deltaY;
      window.clearTimeout(resetTimer);
      resetTimer = window.setTimeout(() => (acc = 0), 150);
      if (Math.abs(acc) >= 45) {
        stepRef.current(acc < 0 ? 1 : -1);
        acc = 0;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.clearTimeout(resetTimer);
      el.removeEventListener('wheel', onWheel);
    };
  }, []);

  // Intercept Ctrl+F when focus is inside the PDF viewer to open the in-PDF search bar.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== 'f') return;
      const root = viewerRef.current;
      if (!root || !root.contains(document.activeElement)) return;
      e.preventDefault();
      e.stopPropagation();
      setFindOpen(true);
      requestAnimationFrame(() => {
        findInputRef.current?.focus();
        findInputRef.current?.select();
      });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // Search across all pages lazily using cached `getTextContent`.
  useEffect(() => {
    const q = findOpen ? findQuery.trim() : '';
    if (!doc || !q) {
      setFindHits([]);
      setFindActive(0);
      return;
    }
    const folded = foldPlain(q);
    if (!folded) {
      setFindHits([]);
      setFindActive(0);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      (async () => {
        let map = pageTextCache.current.get(doc);
        if (!map) {
          map = new Map();
          pageTextCache.current.set(doc, map);
        }
        const hits: FindHit[] = [];
        for (let p = 1; p <= doc.numPages; p++) {
          if (cancelled) return;
          let txt = map.get(p);
          if (txt === undefined) {
            const page = await doc.getPage(p);
            const tc = await page.getTextContent();
            txt = tc.items.map((it) => ('str' in it ? it.str : '')).join('');
            map.set(p, txt);
          }
          const count = countPageMatches(txt, folded);
          for (let k = 0; k < count; k++) hits.push({ page: p, pageMatchIdx: k });
        }
        if (cancelled) return;
        setFindHits(hits);
        const startIdx = Math.max(0, hits.findIndex((h) => h.page >= safePage));
        setFindActive(startIdx);
        if (hits[startIdx] && scroller.current) {
          const targetPage = hits[startIdx].page;
          if (targetPage !== safePage) {
            scroller.current.scrollTo({
              top: pageTop(targetPage) - PAGE_GAP,
              behavior: reducedMotion() ? 'auto' : 'smooth',
            });
          }
        }
      })().catch(() => {});
    }, 140);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [doc, findOpen, findQuery]); // eslint-disable-line react-hooks/exhaustive-deps

  const stepFind = (dir: 1 | -1) => {
    if (findHits.length === 0) return;
    const next = (findActive + dir + findHits.length) % findHits.length;
    setFindActive(next);
    const hit = findHits[next];
    if (hit && scroller.current) {
      const top = pageTop(hit.page) - PAGE_GAP;
      if (Math.abs(scroller.current.scrollTop - top) > boxSize.h * 0.6) {
        scroller.current.scrollTo({ top, behavior: reducedMotion() ? 'auto' : 'smooth' });
      }
    }
  };

  const closeFind = () => {
    setFindOpen(false);
    setFindQuery('');
    setFindHits([]);
  };

  const jumpToPageInput = () => {
    if (!ready || !scroller.current) return;
    const parsed = parseInt(pageInput, 10);
    if (!Number.isFinite(parsed)) {
      setPageInput(String(safePage));
      return;
    }
    const target = Math.min(sizes.length, Math.max(1, parsed));
    setCurrentPage(target);
    setPageInput(String(target));
    scroller.current.scrollTo({
      top: pageTop(target) - PAGE_GAP,
      behavior: reducedMotion() ? 'auto' : 'smooth',
    });
  };

  const handleOpenLink = useCallback(
    async (link: PdfLinkBox) => {
      if (link.url && /^(https?:|mailto:)/i.test(link.url)) {
        window.open(link.url, '_blank', 'noopener,noreferrer');
        return;
      }
      if (!doc || !link.dest || !scroller.current) return;
      try {
        const explicit = typeof link.dest === 'string' ? await doc.getDestination(link.dest) : link.dest;
        if (!Array.isArray(explicit) || explicit[0] == null) return;
        const ref = explicit[0];
        const pageIdx = typeof ref === 'number' ? ref : await doc.getPageIndex(ref);
        const targetPage = Math.min(sizes.length, Math.max(1, pageIdx + 1));
        let yOff = 0;
        if (explicit[1]?.name === 'XYZ' && typeof explicit[3] === 'number') {
          const pg = await doc.getPage(targetPage);
          const vp = pg.getViewport({ scale });
          const [, vy] = vp.convertToViewportPoint(0, explicit[3]);
          if (Number.isFinite(vy)) yOff = Math.max(0, vy - 24);
        }
        scroller.current.scrollTo({
          top: pageTop(targetPage) - PAGE_GAP + yOff,
          behavior: reducedMotion() ? 'auto' : 'smooth',
        });
      } catch {
        /* ignore invalid PDF destination */
      }
    },
    [doc, pageTop, scale, sizes.length],
  );

  const handleCopy = useCallback((e: ReactClipboardEvent<HTMLDivElement>) => {
    const sel = document.getSelection();
    const el = scroller.current;
    if (!sel || sel.isCollapsed || !el || sel.rangeCount === 0) return;
    let intersects = false;
    for (let i = 0; i < sel.rangeCount; i++) {
      if (sel.getRangeAt(i).intersectsNode(el)) {
        intersects = true;
        break;
      }
    }
    if (!intersects) return;
    const cleaned = String(normalizeUnicode(sel.toString())).replace(/\0/g, '');
    e.clipboardData.setData('text/plain', cleaned);
    e.preventDefault();
  }, []);

  const activeHit = findOpen && findHits.length > 0 ? findHits[findActive] : null;
  const activeQuery = findOpen ? findQuery.trim() : '';

  return (
    <div className="pdf-viewer" ref={viewerRef}>
      <div className="pane-toolbar pdf-toolbar">
        {toolbarStart}
        <span className="spacer" />
        <div className="zoom-group" role="group" aria-label="Zoom">
          <button className="icon-btn" aria-label="Zoom out" title="Zoom out (Ctrl + wheel)" onClick={() => step(-1)} disabled={!ready}>
            <Icon name="minus" size={14} />
          </button>
          <span className="pdf-zoom tabular" aria-live="polite">{ready ? `${Math.round(scale * 100)}%` : '–'}</span>
          <button className="icon-btn" aria-label="Zoom in" title="Zoom in (Ctrl + wheel)" onClick={() => step(1)} disabled={!ready}>
            <Icon name="plus" size={14} />
          </button>
          <button
            className={`btn-small ${zoom === 'fit' ? 'active' : ''}`}
            aria-pressed={zoom === 'fit'}
            onClick={() => setZoom('fit')}
            disabled={!ready}
            title="Fit page width"
          >
            Fit width
          </button>
          <button
            className={`btn-small ${zoom === 'page' ? 'active' : ''}`}
            aria-pressed={zoom === 'page'}
            onClick={() => setZoom('page')}
            disabled={!ready}
            title="Fit entire page"
          >
            Page
          </button>
        </div>
        <button
          type="button"
          className={`icon-btn ${findOpen ? 'active' : ''}`}
          aria-label="Find in PDF (Ctrl+F)"
          aria-pressed={findOpen}
          title="Find in PDF (Ctrl+F when focused in PDF)"
          disabled={!ready}
          onClick={() => {
            if (findOpen) {
              closeFind();
            } else {
              setFindOpen(true);
              requestAnimationFrame(() => findInputRef.current?.focus());
            }
          }}
        >
          <Icon name="search" size={14} />
        </button>
        {ready && (
          <form
            className="pdf-pages pdf-page-jump"
            onSubmit={(e) => {
              e.preventDefault();
              jumpToPageInput();
            }}
          >
            <input
              className="pdf-page-input tabular"
              type="text"
              inputMode="numeric"
              aria-label="Page number"
              title="Jump to page"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value.replace(/[^\d]/g, ''))}
              onFocus={(e) => e.currentTarget.select()}
              onBlur={() => setPageInput(String(safePage))}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setPageInput(String(safePage));
                  e.currentTarget.blur();
                }
              }}
            />
            <span className="muted small tabular">/ {sizes.length}</span>
          </form>
        )}
      </div>
      {findOpen && (
        <div className="pdf-findbar" role="search" aria-label="Find in PDF">
          <Icon name="search" size={14} className="muted" />
          <input
            ref={findInputRef}
            className="text-input pdf-find-input"
            placeholder="Find in PDF…"
            value={findQuery}
            onChange={(e) => setFindQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                stepFind(e.shiftKey ? -1 : 1);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                closeFind();
              }
            }}
          />
          {findQuery.trim() && (
            <span className="muted small tabular pdf-find-count">
              {findHits.length ? `${findActive + 1} / ${findHits.length}` : '0 / 0'}
            </span>
          )}
          <button type="button" className="icon-btn" onClick={() => stepFind(-1)} disabled={findHits.length === 0} aria-label="Previous match" title="Previous match (Shift+Enter)">
            <Icon name="arrowLeft" size={14} />
          </button>
          <button type="button" className="icon-btn" onClick={() => stepFind(1)} disabled={findHits.length === 0} aria-label="Next match" title="Next match (Enter)">
            <Icon name="arrowRight" size={14} />
          </button>
          <button type="button" className="icon-btn" onClick={closeFind} aria-label="Close find">
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
      {compiling && <div className="progress-bar" role="progressbar" aria-label="Compiling" />}
      {compiling && doc && <div className="pdf-stale-note">Recompiling. Showing the previous build.</div>}
      <div className={`pdf-scroll ${compiling && doc ? 'stale' : ''}`} ref={scroller} tabIndex={-1} onScroll={onScroll} onCopy={handleCopy}>
        {!url && !compiling && (
          <div className="pdf-empty">
            <Icon name="pdf" size={28} className="pdf-empty-icon" />
            <p>No PDF yet</p>
            <span className="muted small">Press <b>Compile</b> or <kbd>Ctrl</kbd>+<kbd>S</kbd> to build the open document.</span>
          </div>
        )}
        {url && !doc && !error && <div className="pdf-empty muted">Loading PDF…</div>}
        {error && <div className="pdf-empty error-text">Could not open the PDF: {error}</div>}
        {doc &&
          sizes.map((s, i) => (
            <PdfPage
              key={i}
              doc={doc}
              index={i + 1}
              width={s.w}
              height={s.h}
              scale={scale}
              renderScale={effectiveRenderScale}
              root={scroller.current}
              flash={flash && flash.page === i + 1 ? flash : null}
              findQuery={activeQuery}
              activePageHitIdx={activeHit && activeHit.page === i + 1 ? activeHit.pageMatchIdx : null}
              onReverse={onReverse ? (x, y) => onReverse(i + 1, x, y) : undefined}
              onOpenLink={handleOpenLink}
            />
          ))}
      </div>
    </div>
  );
});

interface PageProps {
  doc: PDFDocumentProxy;
  index: number;
  width: number;
  height: number;
  scale: number;
  renderScale: number;
  root: HTMLElement | null;
  flash: SyncTexPosition | null;
  findQuery: string;
  activePageHitIdx: number | null;
  onReverse?: (x: number, y: number) => void;
  onOpenLink: (link: PdfLinkBox) => void;
}

const PdfPage = memo(function PdfPage({
  doc,
  index,
  width,
  height,
  scale,
  renderScale,
  root,
  flash,
  findQuery,
  activePageHitIdx,
  onReverse,
  onOpenLink,
}: PageProps) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const textLayerDiv = useRef<HTMLDivElement>(null);
  const renderScaleRef = useRef(renderScale);
  renderScaleRef.current = renderScale;
  const renderedLayerRef = useRef<{ layer: TextLayer; page: PDFPageProxy } | null>(null);
  const pointerDownPos = useRef<{ x: number; y: number } | null>(null);
  const [visible, setVisible] = useState(false);
  const [textReady, setTextReady] = useState(0);
  const [links, setLinks] = useState<PdfLinkBox[]>([]);
  const [hoveredLinkIdx, setHoveredLinkIdx] = useState<number | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), {
      root,
      rootMargin: '800px 0px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);

  useEffect(() => {
    if (!visible) return;
    let task: RenderTask | null = null;
    let cancelled = false;
    (async () => {
      const page = await doc.getPage(index);
      if (cancelled) return;
      const dpr = window.devicePixelRatio || 1;
      const viewport = page.getViewport({ scale: renderScale * dpr });
      const off = document.createElement('canvas');
      off.width = Math.floor(viewport.width);
      off.height = Math.floor(viewport.height);
      task = page.render({ canvas: off, viewport });
      await task.promise;
      const target = canvas.current;
      if (cancelled || !target) return;
      target.width = off.width;
      target.height = off.height;
      target.getContext('2d')!.drawImage(off, 0, 0);
    })().catch(() => {
      /* cancelled render */
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, index, renderScale, visible]);

  // Build the selectable text overlay + clickable link rectangles once while visible.
  useEffect(() => {
    const container = textLayerDiv.current;
    if (!visible || !container) {
      setLinks([]);
      return;
    }
    let layer: TextLayer | null = null;
    let cancelled = false;
    container.replaceChildren();
    (async () => {
      const page = await doc.getPage(index);
      if (cancelled) return;
      const vp1 = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: renderScaleRef.current });
      container.style.setProperty('--user-unit', String(viewport.userUnit));
      layer = new TextLayer({
        textContentSource: page.streamTextContent({
          includeMarkedContent: true,
          disableNormalization: true,
        }),
        container,
        viewport,
      });
      renderedLayerRef.current = { layer, page };
      await layer.render();
      if (cancelled) return;
      const end = document.createElement('div');
      end.className = 'endOfContent';
      container.append(end);
      registerTextLayer(container, end);
      setTextReady((n) => n + 1);

      const annots = await page.getAnnotations({ intent: 'display' }).catch(() => []);
      if (cancelled) return;
      const nextLinks: PdfLinkBox[] = [];
      for (const a of annots as { subtype?: string; rect?: number[]; url?: string; dest?: unknown }[]) {
        if (a.subtype !== 'Link' || !Array.isArray(a.rect) || a.rect.length < 4) continue;
        const url = typeof a.url === 'string' && /^(https?:|mailto:)/i.test(a.url) ? a.url : undefined;
        if (!url && !a.dest) continue;
        const [rx1, ry1] = vp1.convertToViewportPoint(a.rect[0], a.rect[1]);
        const [rx2, ry2] = vp1.convertToViewportPoint(a.rect[2], a.rect[3]);
        const x1 = Math.min(rx1, rx2);
        const y1 = Math.min(ry1, ry2);
        const x2 = Math.max(rx1, rx2);
        const y2 = Math.max(ry1, ry2);
        nextLinks.push({
          x1,
          y1,
          x2,
          y2,
          lPct: (x1 / vp1.width) * 100,
          tPct: (y1 / vp1.height) * 100,
          wPct: ((x2 - x1) / vp1.width) * 100,
          hPct: ((y2 - y1) / vp1.height) * 100,
          url,
          dest: a.dest,
        });
      }
      setLinks(nextLinks);
    })().catch(() => {
      /* cancelled text layer render */
    });
    return () => {
      cancelled = true;
      renderedLayerRef.current = null;
      unregisterTextLayer(container);
      layer?.cancel();
      container.replaceChildren();
    };
  }, [doc, index, visible]);

  useEffect(() => {
    const cur = renderedLayerRef.current;
    if (cur) cur.layer.update({ viewport: cur.page.getViewport({ scale: renderScale }) });
  }, [renderScale]);

  // Apply or clear Find highlights inside `.textLayer` spans cleanly.
  useEffect(() => {
    const container = textLayerDiv.current;
    if (!container || textReady === 0) return;
    if (!findQuery) {
      clearFindMarks(container);
      return;
    }
    applyFindMarks(container, findQuery, activePageHitIdx);
  }, [findQuery, activePageHitIdx, textReady]);

  const linkAt = useCallback(
    (clientX: number, clientY: number): number | null => {
      if (!links.length || !box.current) return null;
      const rect = box.current.getBoundingClientRect();
      const x = (clientX - rect.left) / scale;
      const y = (clientY - rect.top) / scale;
      for (let i = links.length - 1; i >= 0; i--) {
        const l = links[i];
        if (x >= l.x1 && x <= l.x2 && y >= l.y1 && y <= l.y2) return i;
      }
      return null;
    },
    [links, scale],
  );

  const handleMouseDown = (e: ReactMouseEvent) => {
    pointerDownPos.current = { x: e.clientX, y: e.clientY };
    if (onReverse && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
    } else if (e.button === 0) {
      textLayerDiv.current?.classList.add('selecting');
    }
  };

  const handleMouseMove = (e: ReactMouseEvent) => {
    if ((e.buttons & 1) !== 0 || links.length === 0) {
      if (hoveredLinkIdx !== null) setHoveredLinkIdx(null);
      return;
    }
    const idx = linkAt(e.clientX, e.clientY);
    if (idx !== hoveredLinkIdx) setHoveredLinkIdx(idx);
  };

  const handleClick = (e: ReactMouseEvent) => {
    if (onReverse && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      const rect = box.current!.getBoundingClientRect();
      onReverse((e.clientX - rect.left) / scale, (e.clientY - rect.top) / scale);
      return;
    }
    if (e.button !== 0 || links.length === 0) return;
    const down = pointerDownPos.current;
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    const idx = linkAt(e.clientX, e.clientY);
    if (idx !== null) {
      e.preventDefault();
      onOpenLink(links[idx]);
    }
  };

  const handleDoubleClick = (e: ReactMouseEvent) => {
    if (!onReverse) return;
    const selected = window.getSelection()?.toString().trim() ?? '';
    if (selected.length > 0) return;
    const rect = box.current!.getBoundingClientRect();
    onReverse((e.clientX - rect.left) / scale, (e.clientY - rect.top) / scale);
  };

  const hoveredLink = hoveredLinkIdx !== null ? links[hoveredLinkIdx] : null;
  const pageTitle = useMemo(() => (hoveredLink?.url ? hoveredLink.url : undefined), [hoveredLink]);

  return (
    <div
      className={`pdf-page ${hoveredLink ? 'hover-link' : ''}`}
      ref={box}
      style={{ width: width * scale, height: height * scale, marginTop: PAGE_GAP, '--scale-factor': renderScale } as CSSProperties}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseLeave={() => hoveredLinkIdx !== null && setHoveredLinkIdx(null)}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      title={pageTitle}
    >
      <canvas ref={canvas} style={{ width: '100%', height: '100%' }} />
      {links.length > 0 && (
        <div className="linkLayer" aria-hidden="true">
          {links.map((l, idx) => (
            <div
              key={idx}
              className={`pdf-link-box ${hoveredLinkIdx === idx ? 'hovered' : ''}`}
              style={{ left: `${l.lPct}%`, top: `${l.tPct}%`, width: `${l.wPct}%`, height: `${l.hPct}%` }}
            />
          ))}
        </div>
      )}
      <div ref={textLayerDiv} className="textLayer" />
      {flash && (
        <div
          className="pdf-flash"
          style={{
            left: flash.h * scale - 4,
            top: (flash.v - flash.height) * scale - 3,
            width: flash.width * scale + 8,
            height: flash.height * scale + 6,
          }}
        />
      )}
    </div>
  );
});
