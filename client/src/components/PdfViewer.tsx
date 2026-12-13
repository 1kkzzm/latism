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
import { createPortal } from 'react-dom';
import {
  getDocument,
  GlobalWorkerOptions,
  PDFWorker,
  type PDFDataRangeTransport,
  normalizeUnicode,
  TextLayer,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type RenderTask,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type { SyncTexPosition } from '../api';
import { chunkedPdf } from '../pdfSource';
import { crumb } from '../clientLog';
import { Icon } from './Icon';

GlobalWorkerOptions.workerSrc = workerUrl;

/**
 * One pdf.js worker for every document: started as soon as this code loads, so its large script downloads
 * alongside the project instead of after it, and reused by every recompile instead of starting a new one.
 */
let sharedWorker: PDFWorker | null = null;
const pdfWorker = () => {
  if (!sharedWorker || sharedWorker.destroyed) sharedWorker = new PDFWorker();
  return sharedWorker;
};
pdfWorker();

/** Pixels per CSS pixel for page bitmaps: sharp on any screen, without 3x phones' 9x memory per page. */
const pageDpr = () => Math.min(window.devicePixelRatio || 1, 2);

/** Frees a canvas's bitmap now (Safari otherwise holds it until garbage collection, and may run out first). */
function releaseCanvas(c: HTMLCanvasElement | null | undefined) {
  if (!c) return;
  c.width = 0;
  c.height = 0;
}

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

function formatTimer(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

type PresentTool = 'none' | 'laser' | 'pen' | 'highlighter' | 'eraser';

interface DrawPoint {
  x: number;
  y: number;
}

interface DrawStroke {
  kind: 'pen' | 'highlighter';
  color: string;
  size: number;
  points: DrawPoint[];
}

const DRAW_COLORS = [
  { value: '#ff3b30', label: 'Red' },
  { value: '#ffd60a', label: 'Yellow' },
  { value: '#30d158', label: 'Green' },
  { value: '#0a84ff', label: 'Blue' },
  { value: '#ffffff', label: 'White' },
  { value: '#111827', label: 'Black' },
] as const;

const PEN_SIZES = [
  { key: 's', label: 'Thin', pen: 0.0028, hl: 0.02 },
  { key: 'm', label: 'Medium', pen: 0.005, hl: 0.032 },
  { key: 'l', label: 'Thick', pen: 0.0085, hl: 0.048 },
] as const;

function distToSegmentSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return (px - ax) * (px - ax) + (py - ay) * (py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return (px - cx) * (px - cx) + (py - cy) * (py - cy);
}

function renderStrokes(
  canvas: HTMLCanvasElement,
  cssW: number,
  cssH: number,
  dpr: number,
  strokes: DrawStroke[],
  activeStroke: DrawStroke | null,
) {
  const pxW = Math.max(1, Math.round(cssW * dpr));
  const pxH = Math.max(1, Math.round(cssH * dpr));
  if (canvas.width !== pxW) canvas.width = pxW;
  if (canvas.height !== pxH) canvas.height = pxH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, pxW, pxH);
  const baseDim = Math.max(cssW, cssH) * dpr;
  const all = activeStroke ? [...strokes, activeStroke] : strokes;
  for (const st of all) {
    const pts = st.points;
    if (pts.length === 0) continue;
    const lineW = Math.max(2 * dpr, st.size * baseDim);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = lineW;
    ctx.strokeStyle = st.color;
    ctx.fillStyle = st.color;
    ctx.globalAlpha = st.kind === 'highlighter' ? 0.38 : 1;
    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0].x * pxW, pts[0].y * pxH, lineW / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(pts[0].x * pxW, pts[0].y * pxH);
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = ((pts[i].x + pts[i + 1].x) / 2) * pxW;
        const my = ((pts[i].y + pts[i + 1].y) / 2) * pxH;
        ctx.quadraticCurveTo(pts[i].x * pxW, pts[i].y * pxH, mx, my);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last.x * pxW, last.y * pxH);
      ctx.stroke();
    }
    ctx.restore();
  }
}

interface PresentationProps {
  doc: PDFDocumentProxy;
  sizes: { w: number; h: number }[];
  initialSlide: number;
  onClose: (exitSlide: number) => void;
}

function PresentationOverlay({ doc, sizes, initialSlide, onClose }: PresentationProps) {
  const total = sizes.length;
  const clampSlide = useCallback((n: number) => Math.min(total, Math.max(1, Math.round(n))), [total]);
  const [slide, setSlide] = useState(() => clampSlide(initialSlide));
  const [slideInput, setSlideInput] = useState(() => String(clampSlide(initialSlide)));
  const [stageSize, setStageSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  const [blackout, setBlackout] = useState(false);
  const [tool, setTool] = useState<PresentTool>('none');
  const [laserPos, setLaserPos] = useState<{ x: number; y: number } | null>(null);
  const [penColor, setPenColor] = useState<string>('#ff3b30');
  const [hlColor, setHlColor] = useState<string>('#ffd60a');
  const [sizeIdx, setSizeIdx] = useState<number>(1);
  const [strokesBySlide, setStrokesBySlide] = useState<Record<number, DrawStroke[]>>({});
  const [undoBySlide, setUndoBySlide] = useState<Record<number, DrawStroke[][]>>({});
  const [hudVisible, setHudVisible] = useState(true);
  const [hudPinned, setHudPinned] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [elapsed, setElapsed] = useState(0);

  const laser = tool === 'laser';
  const isDrawingTool = tool === 'pen' || tool === 'highlighter' || tool === 'eraser';

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawCanvasRef = useRef<HTMLCanvasElement>(null);
  const slideInputRef = useRef<HTMLInputElement>(null);
  const pageCacheRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const hideTimerRef = useRef<number | null>(null);
  const wheelLockRef = useRef(0);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const lastTouchNavRef = useRef(0);
  const manualFullscreenRef = useRef(false);
  const activeStrokeRef = useRef<DrawStroke | null>(null);
  const erasingRef = useRef(false);
  const eraseSavedRef = useRef(false);
  const slideRef = useRef(slide);
  slideRef.current = slide;
  const slideCssSizeRef = useRef({ w: 1, h: 1 });
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const strokesBySlideRef = useRef(strokesBySlide);
  strokesBySlideRef.current = strokesBySlide;
  const undoBySlideRef = useRef(undoBySlide);
  undoBySlideRef.current = undoBySlide;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    setSlideInput(String(slide));
  }, [slide]);

  const wakeHud = useCallback(() => {
    setHudVisible(true);
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      setHudVisible(false);
    }, 2400);
  }, []);

  useEffect(() => {
    wakeHud();
    return () => {
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    };
  }, [wakeHud]);

  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
    const id = window.setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, []);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setStageSize({ w: Math.max(1, r.width), h: Math.max(1, r.height) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    let entered = false;
    let disposed = false;
    const tryFullscreen = async () => {
      try {
        if (el.requestFullscreen) {
          await el.requestFullscreen();
          if (disposed) {
            if (document.fullscreenElement === el) {
              document.exitFullscreen().catch(() => {});
            }
            return;
          }
          entered = true;
          setIsFullscreen(true);
        }
      } catch {
        if (!disposed) setIsFullscreen(false);
      }
    };
    void tryFullscreen();

    const onFsChange = () => {
      const active = document.fullscreenElement === el;
      setIsFullscreen(active);
      if (!active) {
        if (manualFullscreenRef.current) {
          manualFullscreenRef.current = false;
          return;
        }
        if (entered) {
          onCloseRef.current(slideRef.current);
        }
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      disposed = true;
      document.removeEventListener('fullscreenchange', onFsChange);
      if (document.fullscreenElement === el) {
        manualFullscreenRef.current = true;
        document.exitFullscreen().catch(() => {});
      }
    };
  }, []);

  const exitPresentation = useCallback(() => {
    const el = rootRef.current;
    if (el && document.fullscreenElement === el) {
      manualFullscreenRef.current = true;
      document.exitFullscreen().catch(() => {});
    }
    onCloseRef.current(slideRef.current);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement === el) {
      manualFullscreenRef.current = true;
      document.exitFullscreen().catch(() => {});
    } else if (el.requestFullscreen) {
      el.requestFullscreen().catch(() => {});
    }
  }, []);

  const goSlide = useCallback(
    (next: number) => {
      setBlackout(false);
      setSlide((prev) => {
        const clamped = clampSlide(next);
        return clamped === prev ? prev : clamped;
      });
      wakeHud();
    },
    [clampSlide, wakeHud],
  );

  const selectTool = useCallback(
    (next: PresentTool) => {
      setTool((prev) => {
        const resolved = prev === next ? 'none' : next;
        if (resolved !== 'laser') setLaserPos(null);
        return resolved;
      });
      wakeHud();
    },
    [wakeHud],
  );

  const pushUndo = useCallback((s: number, prev: DrawStroke[]) => {
    setUndoBySlide((map) => {
      const stack = map[s] ?? [];
      const nextStack = [...stack.slice(-29), prev];
      const updated = { ...map, [s]: nextStack };
      undoBySlideRef.current = updated;
      return updated;
    });
  }, []);

  const undoSlide = useCallback(() => {
    const s = slideRef.current;
    const stack = undoBySlideRef.current[s] ?? [];
    if (stack.length === 0) return;
    const prevStrokes = stack[stack.length - 1];
    const nextStack = stack.slice(0, -1);
    setUndoBySlide((map) => {
      const updated = { ...map, [s]: nextStack };
      undoBySlideRef.current = updated;
      return updated;
    });
    setStrokesBySlide((map) => {
      const updated = { ...map, [s]: prevStrokes };
      strokesBySlideRef.current = updated;
      return updated;
    });
    wakeHud();
  }, [wakeHud]);

  const clearSlide = useCallback(() => {
    const s = slideRef.current;
    const cur = strokesBySlideRef.current[s] ?? [];
    if (cur.length === 0) return;
    pushUndo(s, cur);
    setStrokesBySlide((map) => {
      const updated = { ...map, [s]: [] };
      strokesBySlideRef.current = updated;
      return updated;
    });
    wakeHud();
  }, [pushUndo, wakeHud]);

  const eraseAt = useCallback(
    (nx: number, ny: number) => {
      const s = slideRef.current;
      const cur = strokesBySlideRef.current[s] ?? [];
      if (cur.length === 0) return;
      const { w: curW, h: curH } = slideCssSizeRef.current;
      const px = nx * curW;
      const py = ny * curH;
      const baseDim = Math.max(curW, curH);
      const hitIndices = new Set<number>();
      for (let i = 0; i < cur.length; i++) {
        const st = cur[i];
        const pts = st.points;
        if (pts.length === 0) continue;
        const r = 12 + Math.max(2, st.size * baseDim) / 2;
        const r2 = r * r;
        if (pts.length === 1) {
          const dx = px - pts[0].x * curW;
          const dy = py - pts[0].y * curH;
          if (dx * dx + dy * dy <= r2) hitIndices.add(i);
          continue;
        }
        for (let j = 0; j < pts.length - 1; j++) {
          if (
            distToSegmentSq(
              px,
              py,
              pts[j].x * curW,
              pts[j].y * curH,
              pts[j + 1].x * curW,
              pts[j + 1].y * curH,
            ) <= r2
          ) {
            hitIndices.add(i);
            break;
          }
        }
      }
      if (hitIndices.size === 0) return;
      if (!eraseSavedRef.current) {
        eraseSavedRef.current = true;
        pushUndo(s, cur);
      }
      const next = cur.filter((_, idx) => !hitIndices.has(idx));
      setStrokesBySlide((map) => {
        const updated = { ...map, [s]: next };
        strokesBySlideRef.current = updated;
        return updated;
      });
    },
    [pushUndo],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA';
      if (inInput) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          const val = (target as HTMLInputElement).value.trim();
          target.blur();
          rootRef.current?.focus({ preventScroll: true });
          if (val === '' || val === String(slideRef.current)) {
            exitPresentation();
          } else {
            setSlideInput(String(slideRef.current));
          }
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        e.stopPropagation();
        undoSlide();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      switch (e.key) {
        case 'ArrowRight':
        case 'ArrowDown':
        case 'PageDown':
        case ' ':
        case 'Enter':
        case 'n':
        case 'N':
          e.preventDefault();
          e.stopPropagation();
          goSlide(slideRef.current + 1);
          break;
        case 'ArrowLeft':
        case 'ArrowUp':
        case 'PageUp':
        case 'Backspace':
        case 'p':
        case 'P':
          e.preventDefault();
          e.stopPropagation();
          goSlide(slideRef.current - 1);
          break;
        case 'Home':
          e.preventDefault();
          e.stopPropagation();
          goSlide(1);
          break;
        case 'End':
          e.preventDefault();
          e.stopPropagation();
          goSlide(total);
          break;
        case 'b':
        case 'B':
        case '.':
          e.preventDefault();
          e.stopPropagation();
          setBlackout((v) => !v);
          wakeHud();
          break;
        case 'l':
        case 'L':
          e.preventDefault();
          e.stopPropagation();
          selectTool('laser');
          break;
        case 'd':
        case 'D':
          e.preventDefault();
          e.stopPropagation();
          selectTool('pen');
          break;
        case 'h':
        case 'H':
          e.preventDefault();
          e.stopPropagation();
          selectTool('highlighter');
          break;
        case 'e':
        case 'E':
          e.preventDefault();
          e.stopPropagation();
          selectTool('eraser');
          break;
        case 'c':
        case 'C':
          e.preventDefault();
          e.stopPropagation();
          clearSlide();
          break;
        case 'f':
        case 'F':
          e.preventDefault();
          e.stopPropagation();
          toggleFullscreen();
          wakeHud();
          break;
        case 'Escape':
          e.preventDefault();
          e.stopPropagation();
          exitPresentation();
          break;
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [clearSlide, exitPresentation, goSlide, selectTool, toggleFullscreen, total, undoSlide, wakeHud]);

  useEffect(() => {
    pageCacheRef.current.forEach(releaseCanvas);
    pageCacheRef.current.clear();
    activeStrokeRef.current = null;
    erasingRef.current = false;
    eraseSavedRef.current = false;
    setStrokesBySlide({});
    strokesBySlideRef.current = {};
    setUndoBySlide({});
    undoBySlideRef.current = {};
  }, [doc]);

  useEffect(() => {
    activeStrokeRef.current = null;
    erasingRef.current = false;
    eraseSavedRef.current = false;
  }, [slide, tool]);

  const pageSize = sizes[slide - 1] ?? { w: 612, h: 792 };
  const pad = stageSize.w < 640 ? 12 : 36;
  const fitScale = Math.max(0.1, Math.min((stageSize.w - pad) / pageSize.w, (stageSize.h - pad) / pageSize.h));
  const cssW = Math.max(1, Math.round(pageSize.w * fitScale));
  const cssH = Math.max(1, Math.round(pageSize.h * fitScale));
  slideCssSizeRef.current = { w: cssW, h: cssH };

  const currentStrokes = strokesBySlide[slide] ?? [];
  const canUndoDraw = (undoBySlide[slide]?.length ?? 0) > 0;
  const activeDrawColor = tool === 'highlighter' ? hlColor : penColor;

  useLayoutEffect(() => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    renderStrokes(canvas, cssW, cssH, dpr, currentStrokes, activeStrokeRef.current);
  }, [cssW, cssH, currentStrokes, slide]);

  useEffect(() => {
    let cancelled = false;
    const tasks: RenderTask[] = [];
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    const renderToOffscreen = async (pageNum: number): Promise<HTMLCanvasElement | null> => {
      if (pageNum < 1 || pageNum > total) return null;
      const sz = sizes[pageNum - 1] ?? pageSize;
      const pPad = stageSize.w < 640 ? 12 : 36;
      const pFit = Math.max(0.1, Math.min((stageSize.w - pPad) / sz.w, (stageSize.h - pPad) / sz.h));
      const viewportSize = pageViewportSize(sz, pFit * dpr);
      const key = `${pageNum}@${viewportSize.w}x${viewportSize.h}`;
      const existing = pageCacheRef.current.get(key);
      if (existing) {
        pageCacheRef.current.delete(key);
        pageCacheRef.current.set(key, existing);
        return existing;
      }

      const page = await doc.getPage(pageNum);
      if (cancelled) return null;
      const viewport = page.getViewport({ scale: pFit * dpr });
      const offscreen = document.createElement('canvas');
      offscreen.width = Math.max(1, Math.floor(viewport.width));
      offscreen.height = Math.max(1, Math.floor(viewport.height));
      const task = page.render({ canvas: offscreen, viewport });
      tasks.push(task);
      try {
        await task.promise;
      } catch (err) {
        if ((err as { name?: string })?.name === 'RenderingCancelledException') return null;
        throw err;
      }
      if (cancelled) return null;
      if (pageCacheRef.current.size >= 7) {
        const oldestKey = pageCacheRef.current.keys().next().value;
        if (oldestKey !== undefined) {
          releaseCanvas(pageCacheRef.current.get(oldestKey));
          pageCacheRef.current.delete(oldestKey);
        }
      }
      pageCacheRef.current.set(key, offscreen);
      return offscreen;
    };

    const paintVisible = (src: HTMLCanvasElement) => {
      const target = canvasRef.current;
      if (!target || cancelled) return;
      if (target.width !== src.width) target.width = src.width;
      if (target.height !== src.height) target.height = src.height;
      const tCtx = target.getContext('2d');
      if (!tCtx) return;
      tCtx.fillStyle = '#ffffff';
      tCtx.fillRect(0, 0, target.width, target.height);
      tCtx.drawImage(src, 0, 0);
    };

    const run = async () => {
      try {
        const rendered = await renderToOffscreen(slide);
        if (!rendered || cancelled) return;
        paintVisible(rendered);
        if (slide + 1 <= total && !cancelled) await renderToOffscreen(slide + 1);
        if (slide - 1 >= 1 && !cancelled) await renderToOffscreen(slide - 1);
      } catch {
        /* ignore transient cancel / render failures */
      }
    };
    void run();

    return () => {
      cancelled = true;
      for (const t of tasks) t.cancel();
    };
  }, [doc, pageSize, sizes, slide, stageSize.h, stageSize.w, total]);

  const jumpSlideInput = () => {
    const parsed = parseInt(slideInput, 10);
    if (!Number.isFinite(parsed)) {
      setSlideInput(String(slide));
    } else {
      goSlide(parsed);
    }
    slideInputRef.current?.blur();
    rootRef.current?.focus({ preventScroll: true });
  };

  const finishDrawStroke = (pointerId: number) => {
    const el = drawCanvasRef.current;
    if (el?.hasPointerCapture?.(pointerId)) el.releasePointerCapture(pointerId);
    if (erasingRef.current) {
      erasingRef.current = false;
      eraseSavedRef.current = false;
      return;
    }
    const finished = activeStrokeRef.current;
    activeStrokeRef.current = null;
    if (!finished || finished.points.length === 0) return;
    const s = slideRef.current;
    const prev = strokesBySlideRef.current[s] ?? [];
    pushUndo(s, prev);
    const next = [...prev, finished];
    setStrokesBySlide((map) => {
      const updated = { ...map, [s]: next };
      strokesBySlideRef.current = updated;
      return updated;
    });
  };

  return createPortal(
    <div
      ref={rootRef}
      tabIndex={-1}
      className={`present-overlay${laser ? ' laser-mode' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label="Slide presentation"
      onPointerMove={(e) => {
        wakeHud();
        if (laser) setLaserPos({ x: e.clientX, y: e.clientY });
      }}
      onPointerLeave={() => {
        if (laser) setLaserPos(null);
      }}
      onWheel={(e) => {
        const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
        if (Math.abs(delta) < 20) return;
        const now = performance.now();
        if (now - wheelLockRef.current < 220) return;
        wheelLockRef.current = now;
        goSlide(slide + (delta > 0 ? 1 : -1));
      }}
    >
      <div
        ref={stageRef}
        className="present-stage"
        onClick={(e) => {
          if (tool !== 'none') return;
          if (performance.now() - lastTouchNavRef.current < 450) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
          goSlide(slide + (relX < 0.25 ? -1 : 1));
        }}
        onTouchStart={(e) => {
          if (tool !== 'none') return;
          if (e.touches.length === 1) {
            touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
          }
        }}
        onTouchEnd={(e) => {
          if (tool !== 'none') return;
          const start = touchStartRef.current;
          touchStartRef.current = null;
          if (!start || e.changedTouches.length !== 1) return;
          const dx = e.changedTouches[0].clientX - start.x;
          const dy = e.changedTouches[0].clientY - start.y;
          if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.2) {
            lastTouchNavRef.current = performance.now();
            goSlide(slide + (dx < 0 ? 1 : -1));
          }
        }}
      >
        <div className="present-slide-frame" style={{ width: cssW, height: cssH }}>
          <canvas ref={canvasRef} className="present-canvas" style={{ width: cssW, height: cssH }} />
          <canvas
            ref={drawCanvasRef}
            className={`present-draw-canvas${isDrawingTool ? ` tool-${tool}` : ''}`}
            style={{ width: cssW, height: cssH }}
            onClick={(e) => {
              if (isDrawingTool) e.stopPropagation();
            }}
            onPointerDown={(e) => {
              if (!isDrawingTool) return;
              if (e.pointerType === 'mouse' && e.button !== 0) return;
              e.stopPropagation();
              wakeHud();
              const el = drawCanvasRef.current;
              if (!el) return;
              const r = el.getBoundingClientRect();
              const nx = Math.min(1, Math.max(0, (e.clientX - r.left) / Math.max(1, r.width)));
              const ny = Math.min(1, Math.max(0, (e.clientY - r.top) / Math.max(1, r.height)));
              el.setPointerCapture?.(e.pointerId);
              if (tool === 'eraser') {
                erasingRef.current = true;
                eraseSavedRef.current = false;
                eraseAt(nx, ny);
                return;
              }
              const preset = PEN_SIZES[sizeIdx] ?? PEN_SIZES[1];
              const kind = tool === 'highlighter' ? 'highlighter' : 'pen';
              const color = kind === 'highlighter' ? hlColor : penColor;
              const size = kind === 'highlighter' ? preset.hl : preset.pen;
              const stroke: DrawStroke = { kind, color, size, points: [{ x: nx, y: ny }] };
              activeStrokeRef.current = stroke;
              const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
              renderStrokes(el, cssW, cssH, dpr, currentStrokes, stroke);
            }}
            onPointerMove={(e) => {
              if (!isDrawingTool) return;
              const el = drawCanvasRef.current;
              if (!el) return;
              const r = el.getBoundingClientRect();
              const nx = Math.min(1, Math.max(0, (e.clientX - r.left) / Math.max(1, r.width)));
              const ny = Math.min(1, Math.max(0, (e.clientY - r.top) / Math.max(1, r.height)));
              if (erasingRef.current) {
                eraseAt(nx, ny);
                return;
              }
              const active = activeStrokeRef.current;
              if (!active) return;
              const prevPt = active.points[active.points.length - 1];
              if (prevPt) {
                const dx = nx - prevPt.x;
                const dy = ny - prevPt.y;
                if (dx * dx + dy * dy < 0.0015 * 0.0015) return;
              }
              active.points.push({ x: nx, y: ny });
              const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
              renderStrokes(el, cssW, cssH, dpr, currentStrokes, active);
            }}
            onPointerUp={(e) => {
              if (isDrawingTool) finishDrawStroke(e.pointerId);
            }}
            onPointerCancel={(e) => {
              if (isDrawingTool) finishDrawStroke(e.pointerId);
            }}
          />
        </div>
      </div>

      {blackout && (
        <div
          className="present-blackout"
          onClick={(e) => {
            e.stopPropagation();
            setBlackout(false);
            wakeHud();
          }}
        >
          <span>Blackout · Press B or click to resume</span>
        </div>
      )}

      {laser && laserPos && (
        <div className="present-laser" aria-hidden="true" style={{ left: laserPos.x, top: laserPos.y }} />
      )}

      {isDrawingTool && (
        <div
          className={`present-draw-tray${hudVisible || hudPinned ? ' visible' : ''}`}
          role="toolbar"
          aria-label="Drawing options"
          onClick={(e) => e.stopPropagation()}
          onMouseEnter={() => setHudPinned(true)}
          onMouseLeave={() => {
            setHudPinned(false);
            wakeHud();
          }}
        >
          {(tool === 'pen' || tool === 'highlighter') && (
            <>
              <div className="present-swatches" role="group" aria-label="Stroke color">
                {DRAW_COLORS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    className="present-swatch"
                    style={{ backgroundColor: c.value }}
                    aria-label={c.label}
                    aria-pressed={activeDrawColor === c.value}
                    title={c.label}
                    onClick={() => {
                      if (tool === 'highlighter') setHlColor(c.value);
                      else setPenColor(c.value);
                    }}
                  />
                ))}
              </div>
              <span className="present-sep" aria-hidden="true" />
              <div className="present-sizes" role="group" aria-label="Stroke width">
                {PEN_SIZES.map((sz, idx) => (
                  <button
                    key={sz.key}
                    type="button"
                    className="present-size-btn"
                    aria-label={sz.label}
                    aria-pressed={sizeIdx === idx}
                    title={sz.label}
                    onClick={() => setSizeIdx(idx)}
                  >
                    <span className={`present-size-dot size-${sz.key}`} aria-hidden="true" />
                  </button>
                ))}
              </div>
              <span className="present-sep" aria-hidden="true" />
            </>
          )}
          <button
            type="button"
            className="present-btn"
            aria-label="Undo drawing"
            title="Undo (Ctrl+Z)"
            disabled={!canUndoDraw}
            onClick={undoSlide}
          >
            <Icon name="undo" size={14} />
          </button>
          <button
            type="button"
            className="present-btn"
            aria-label="Clear slide drawings"
            title="Clear slide (C)"
            disabled={currentStrokes.length === 0}
            onClick={clearSlide}
          >
            <Icon name="trash" size={14} />
          </button>
        </div>
      )}

      <div
        className={`present-hud${hudVisible || hudPinned ? ' visible' : ''}`}
        onClick={(e) => e.stopPropagation()}
        onMouseEnter={() => setHudPinned(true)}
        onMouseLeave={() => {
          setHudPinned(false);
          wakeHud();
        }}
      >
        <button
          type="button"
          className="present-btn"
          aria-label="Previous slide"
          title="Previous slide (←)"
          disabled={slide <= 1}
          onClick={() => goSlide(slide - 1)}
        >
          <Icon name="chevronLeft" size={15} />
        </button>
        <form
          className="present-page-form"
          onSubmit={(e) => {
            e.preventDefault();
            jumpSlideInput();
          }}
        >
          <input
            ref={slideInputRef}
            className="present-page-input tabular"
            type="text"
            inputMode="numeric"
            aria-label="Slide number"
            value={slideInput}
            onChange={(e) => setSlideInput(e.target.value.replace(/[^\d]/g, ''))}
            onFocus={(e) => {
              setHudPinned(true);
              e.currentTarget.select();
            }}
            onBlur={() => {
              setHudPinned(false);
              setSlideInput(String(slide));
              wakeHud();
            }}
          />
          <span className="present-page-total tabular">/ {total}</span>
        </form>
        <button
          type="button"
          className="present-btn"
          aria-label="Next slide"
          title="Next slide (→)"
          disabled={slide >= total}
          onClick={() => goSlide(slide + 1)}
        >
          <Icon name="chevronRight" size={15} />
        </button>

        <span className="present-sep" aria-hidden="true" />

        <button
          type="button"
          className="present-timer tabular"
          title="Elapsed time (click to reset)"
          onClick={() => setElapsed(0)}
        >
          {formatTimer(elapsed)}
        </button>

        <span className="present-sep" aria-hidden="true" />

        <button
          type="button"
          className={`present-btn${laser ? ' active' : ''}`}
          aria-label="Laser pointer"
          aria-pressed={laser}
          title="Laser pointer (L)"
          onClick={() => selectTool('laser')}
        >
          <span className="present-laser-dot" aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`present-btn${tool === 'pen' ? ' active' : ''}`}
          aria-label="Pen"
          aria-pressed={tool === 'pen'}
          title="Pen (D)"
          onClick={() => selectTool('pen')}
        >
          <Icon name="pencil" size={14} />
        </button>
        <button
          type="button"
          className={`present-btn${tool === 'highlighter' ? ' active' : ''}`}
          aria-label="Highlighter"
          aria-pressed={tool === 'highlighter'}
          title="Highlighter (H)"
          onClick={() => selectTool('highlighter')}
        >
          <Icon name="highlighter" size={14} />
        </button>
        <button
          type="button"
          className={`present-btn${tool === 'eraser' ? ' active' : ''}`}
          aria-label="Eraser"
          aria-pressed={tool === 'eraser'}
          title="Eraser (E)"
          onClick={() => selectTool('eraser')}
        >
          <Icon name="eraser" size={14} />
        </button>
        <button
          type="button"
          className={`present-btn${blackout ? ' active' : ''}`}
          aria-label="Black screen"
          aria-pressed={blackout}
          title="Black screen (B)"
          onClick={() => setBlackout((v) => !v)}
        >
          B
        </button>
        <button
          type="button"
          className="present-btn"
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          title={isFullscreen ? 'Exit fullscreen (F)' : 'Fullscreen (F)'}
          onClick={toggleFullscreen}
        >
          <Icon name={isFullscreen ? 'minimize' : 'maximize'} size={14} />
        </button>
        <button
          type="button"
          className="present-btn"
          aria-label="Exit presentation"
          title="Exit presentation (Esc)"
          onClick={exitPresentation}
        >
          <Icon name="close" size={14} />
        </button>
      </div>

      <div className="present-progress" aria-hidden="true">
        <div className="present-progress-fill" style={{ width: `${(slide / Math.max(1, total)) * 100}%` }} />
      </div>
    </div>,
    document.body,
  );
}

function pageViewportSize(sz: { w: number; h: number }, scale: number) {
  return { w: Math.max(1, Math.floor(sz.w * scale)), h: Math.max(1, Math.floor(sz.h * scale)) };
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
  const [presenting, setPresenting] = useState(false);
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
    let task: ReturnType<typeof getDocument> | null = null;
    let plain = false;
    const open = (range: PDFDataRangeTransport | null) => {
      const current = getDocument(range ? { range, worker: pdfWorker() } : { url, worker: pdfWorker() });
      task = current;
      current.promise
        .then(async (pdf) => {
          crumb('pdf opened', { pages: pdf.numPages, chunked: !!range });
          const indices = Array.from({ length: pdf.numPages }, (_, i) => i + 1);
          const s = await Promise.all(
            indices.map(async (pageNo) => {
              const vp = (await pdf.getPage(pageNo)).getViewport({ scale: 1 });
              return { w: vp.width, h: vp.height };
            }),
          );
          if (cancelled || task !== current) return pdf.loadingTask.destroy();
          settled = true;
          const el = scroller.current;
          if (el) scrollRatio.current = sameDoc ? el.scrollTop / Math.max(1, el.scrollHeight) : 0;
          setSizes(s);
          setDoc(pdf);
          setError(null);
        })
        .catch((err) => {
          if (cancelled || task !== current) return;
          if (range) loadPlain();
          else setError(String(err?.message ?? err));
        });
    };
    // A compiled PDF comes in chunks the browser keeps (pdfSource.ts); if anything goes wrong, the whole file.
    const loadPlain = () => {
      if (cancelled || plain) return;
      plain = true;
      const old = task;
      task = null;
      void old?.destroy().catch(() => {});
      open(null);
    };
    chunkedPdf(url, loadPlain)
      .then((range) => !cancelled && !plain && open(range))
      .catch(loadPlain);
    return () => {
      cancelled = true;
      if (!settled) void task?.destroy().catch(() => {});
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
    const maxScroll = el.scrollHeight - el.clientHeight;
    let page = 1;
    if (maxScroll > 8 && el.scrollTop >= maxScroll - 4) {
      page = sizes.length;
    } else {
      const mid = el.scrollTop + el.clientHeight / 3;
      while (page < sizes.length && pageTop(page + 1) <= mid) page++;
    }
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

  const goToPage = (rawPage: number, smooth = true) => {
    if (!ready || !sizes.length) return;
    const target = Math.min(sizes.length, Math.max(1, Math.round(rawPage)));
    setCurrentPage(target);
    setPageInput(String(target));
    if (scroller.current) {
      scroller.current.scrollTo({
        top: pageTop(target) - PAGE_GAP,
        behavior: smooth && !reducedMotion() ? 'smooth' : 'auto',
      });
    }
  };

  const jumpToPageInput = () => {
    if (!ready || !scroller.current) return;
    const parsed = parseInt(pageInput, 10);
    if (!Number.isFinite(parsed)) {
      setPageInput(String(safePage));
      return;
    }
    goToPage(parsed);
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
        <div className="pdf-toolbar-start">{toolbarStart}</div>
        <div className="pdf-toolbar-controls">
          <div className="pdf-capsule pdf-page-group" role="group" aria-label="Page navigation">
            <button
              type="button"
              className="icon-btn"
              aria-label="Previous page"
              title="Previous page"
              onClick={() => goToPage(safePage - 1)}
              disabled={!ready || safePage <= 1}
            >
              <Icon name="chevronLeft" size={14} />
            </button>
            <form
              className="pdf-page-form"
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
                disabled={!ready}
                value={ready ? pageInput : '–'}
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
              <span className="pdf-page-total tabular">/ {ready ? sizes.length : '–'}</span>
            </form>
            <button
              type="button"
              className="icon-btn"
              aria-label="Next page"
              title="Next page"
              onClick={() => goToPage(safePage + 1)}
              disabled={!ready || safePage >= sizes.length}
            >
              <Icon name="chevronRight" size={14} />
            </button>
          </div>

          <div className="pdf-capsule zoom-group" role="group" aria-label="Zoom">
            <button
              type="button"
              className="icon-btn"
              aria-label="Zoom out"
              title="Zoom out (Ctrl + wheel)"
              onClick={() => step(-1)}
              disabled={!ready}
            >
              <Icon name="minus" size={14} />
            </button>
            <button
              type="button"
              className="pdf-zoom tabular"
              aria-live="polite"
              title="Reset zoom to fit width"
              onClick={() => setZoom('fit')}
              disabled={!ready}
            >
              {ready ? `${Math.round(scale * 100)}%` : '–'}
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label="Zoom in"
              title="Zoom in (Ctrl + wheel)"
              onClick={() => step(1)}
              disabled={!ready}
            >
              <Icon name="plus" size={14} />
            </button>
            <span className="pdf-sep" aria-hidden="true" />
            <button
              type="button"
              className={`icon-btn ${zoom === 'fit' ? 'active' : ''}`}
              aria-label="Fit width"
              aria-pressed={zoom === 'fit'}
              onClick={() => setZoom('fit')}
              disabled={!ready}
              title="Fit page width"
            >
              <Icon name="fitWidth" size={14} />
            </button>
            <button
              type="button"
              className={`icon-btn ${zoom === 'page' ? 'active' : ''}`}
              aria-label="Fit page"
              aria-pressed={zoom === 'page'}
              onClick={() => setZoom('page')}
              disabled={!ready}
              title="Fit entire page"
            >
              <Icon name="fitPage" size={14} />
            </button>
          </div>

          <div className="pdf-capsule pdf-action-group" role="group" aria-label="PDF tools">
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
            <span className="pdf-sep" aria-hidden="true" />
            <button
              type="button"
              className="pdf-present-btn"
              aria-label="Present slides"
              title="Present slides (fullscreen)"
              disabled={!ready || sizes.length === 0}
              onClick={() => setPresenting(true)}
            >
              <Icon name="present" size={14} />
              <span className="present-btn-label">Present</span>
            </button>
          </div>
        </div>
      </div>
      {presenting && ready && doc && (
        <PresentationOverlay
          doc={doc}
          sizes={sizes}
          initialSlide={safePage}
          onClose={(exitSlide) => {
            setPresenting(false);
            goToPage(exitSlide, false);
          }}
        />
      )}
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
    if (!visible) {
      // A page far off screen gives its pixels back: iOS Safari has little canvas memory and frees it late,
      // so keeping every page it has shown makes a long PDF crash the tab.
      releaseCanvas(canvas.current);
      return;
    }
    let task: RenderTask | null = null;
    let cancelled = false;
    let off: HTMLCanvasElement | null = null;
    (async () => {
      const page = await doc.getPage(index);
      if (cancelled) return;
      const viewport = page.getViewport({ scale: renderScale * pageDpr() });
      off = document.createElement('canvas');
      off.width = Math.floor(viewport.width);
      off.height = Math.floor(viewport.height);
      task = page.render({ canvas: off, viewport });
      await task.promise;
      const target = canvas.current;
      if (cancelled || !target) return;
      target.width = off.width;
      target.height = off.height;
      target.getContext('2d')!.drawImage(off, 0, 0);
    })()
      .catch(() => {
        /* cancelled render */
      })
      .finally(() => releaseCanvas(off));
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, index, renderScale, visible]);

  useEffect(() => () => releaseCanvas(canvas.current), []);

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
    if (onReverse && (e.ctrlKey || e.metaKey || (e.button === 0 && e.detail === 2))) {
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
    e.preventDefault();
    window.getSelection()?.removeAllRanges();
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
