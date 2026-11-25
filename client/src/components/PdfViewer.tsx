import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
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
} from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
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
    const modifyStart =
      prevRange !== null &&
      prevRange.startContainer.isConnected &&
      (range.compareBoundaryPoints(Range.END_TO_END, prevRange) === 0 ||
        range.compareBoundaryPoints(Range.START_TO_END, prevRange) === 0);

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

interface Props {
  url: string | null;
  /** Change `nonce` to flash the highlight again. */
  highlight: { pos: SyncTexPosition; nonce: number } | null;
  onReverse: (page: number, x: number, y: number) => void;
  /** Controls shown at the start of the viewer's toolbar (compile, engine, log, status). */
  toolbarStart?: ReactNode;
  compiling?: boolean;
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

type Zoom = 'fit' | number;
const ZOOM_STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const PAGE_GAP = 12;

export const PdfViewer = memo(function PdfViewer({ url, highlight, onReverse, toolbarStart, compiling }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<{ w: number; h: number }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<Zoom>('fit');
  const [width, setWidth] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const scrollRatio = useRef(0);

  // Load (or reload after a compile) the document. When `url` becomes null (e.g. compiling a
  // different .tex file that produced no PDF), clear the previous document so stale pages from
  // another file never remain on screen.
  useEffect(() => {
    if (!url) {
      setDoc(null);
      setSizes([]);
      setError(null);
      return;
    }
    let cancelled = false;
    const task = getDocument({ url });
    task.promise
      .then(async (pdf) => {
        // Fetch page viewports in parallel batches so multi-chapter theses open right away.
        const indices = Array.from({ length: pdf.numPages }, (_, i) => i + 1);
        const s = await Promise.all(
          indices.map(async (pageNo) => {
            const vp = (await pdf.getPage(pageNo)).getViewport({ scale: 1 });
            return { w: vp.width, h: vp.height };
          }),
        );
        if (cancelled) return pdf.loadingTask.destroy();
        const el = scroller.current;
        if (el) scrollRatio.current = el.scrollTop / Math.max(1, el.scrollHeight);
        setSizes(s);
        setDoc(pdf);
        setError(null);
      })
      .catch((err) => !cancelled && setError(String(err?.message ?? err)));
    return () => {
      cancelled = true;
    };
  }, [url]);

  // Free the previous document once a new one replaces it.
  useEffect(() => () => void doc?.loadingTask.destroy(), [doc]);

  // Track container width for "fit width", throttling while dragging a pane divider so canvases
  // don't thrash at 120Hz.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    setWidth(el.clientWidth);
    let timer: number | undefined;
    const ro = new ResizeObserver(() => {
      const dragging = document.body.classList.contains('dragging');
      window.clearTimeout(timer);
      if (!dragging) {
        setWidth(el.clientWidth);
      } else {
        timer = window.setTimeout(() => setWidth(el.clientWidth), 90);
      }
    });
    ro.observe(el);
    return () => {
      window.clearTimeout(timer);
      ro.disconnect();
    };
  }, []);

  const maxW = Math.max(1, ...sizes.map((s) => s.w));
  const scale = zoom === 'fit' ? Math.max(0.2, (width - 32) / maxW) : zoom;

  // Keep the reading position when a new PDF arrives.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && doc) el.scrollTop = scrollRatio.current * el.scrollHeight;
  }, [doc]);

  const pageTop = useCallback(
    (page: number) => {
      let top = PAGE_GAP;
      for (let i = 0; i < page - 1 && i < sizes.length; i++) top += sizes[i].h * scale + PAGE_GAP;
      return top;
    },
    [sizes, scale],
  );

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

  const ready = doc !== null && sizes.length > 0;
  return (
    <div className="pdf-viewer">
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
          <button className={`btn-small ${zoom === 'fit' ? 'active' : ''}`} aria-pressed={zoom === 'fit'} onClick={() => setZoom('fit')} disabled={!ready}>
            Fit width
          </button>
        </div>
        {ready && <span className="pdf-pages muted small tabular">{currentPage} / {sizes.length}</span>}
      </div>
      {compiling && <div className="progress-bar" role="progressbar" aria-label="Compiling" />}
      {compiling && doc && <div className="pdf-stale-note">Recompiling. Showing the previous build.</div>}
      <div className={`pdf-scroll ${compiling && doc ? 'stale' : ''}`} ref={scroller} onScroll={onScroll} onCopy={handleCopy}>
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
              root={scroller.current}
              flash={flash && flash.page === i + 1 ? flash : null}
              onReverse={(x, y) => onReverse(i + 1, x, y)}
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
  root: HTMLElement | null;
  flash: SyncTexPosition | null;
  onReverse: (x: number, y: number) => void;
}

function PdfPage({ doc, index, width, height, scale, root, flash, onReverse }: PageProps) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const textLayerDiv = useRef<HTMLDivElement>(null);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const renderedLayerRef = useRef<{ layer: TextLayer; page: PDFPageProxy } | null>(null);
  const [visible, setVisible] = useState(false);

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
      const viewport = page.getViewport({ scale: scale * dpr });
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
  }, [doc, index, scale, visible]);

  // Build the selectable text overlay once while visible; zoom changes rescale via CSS vars.
  useEffect(() => {
    const container = textLayerDiv.current;
    if (!visible || !container) return;
    let layer: TextLayer | null = null;
    let cancelled = false;
    container.replaceChildren();
    (async () => {
      const page = await doc.getPage(index);
      if (cancelled) return;
      const viewport = page.getViewport({ scale: scaleRef.current });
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
    if (cur) cur.layer.update({ viewport: cur.page.getViewport({ scale }) });
  }, [scale]);

  const handleMouseDown = (e: ReactMouseEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
    } else if (e.button === 0) {
      textLayerDiv.current?.classList.add('selecting');
    }
  };

  const handleClick = (e: ReactMouseEvent) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const rect = box.current!.getBoundingClientRect();
    onReverse((e.clientX - rect.left) / scale, (e.clientY - rect.top) / scale);
  };

  const handleDoubleClick = (e: ReactMouseEvent) => {
    const selected = window.getSelection()?.toString().trim() ?? '';
    if (selected.length > 0) return;
    const rect = box.current!.getBoundingClientRect();
    onReverse((e.clientX - rect.left) / scale, (e.clientY - rect.top) / scale);
  };

  return (
    <div
      className="pdf-page"
      ref={box}
      style={{ width: width * scale, height: height * scale, marginTop: PAGE_GAP, '--scale-factor': scale } as CSSProperties}
      onMouseDown={handleMouseDown}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
    >
      <canvas ref={canvas} style={{ width: '100%', height: '100%' }} />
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
}
