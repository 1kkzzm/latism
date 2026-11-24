import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { SyncTexPosition } from '../api';
import { Icon } from './Icon';

GlobalWorkerOptions.workerSrc = workerUrl;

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
      <div className={`pdf-scroll ${compiling && doc ? 'stale' : ''}`} ref={scroller} onScroll={onScroll}>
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
              onDoubleClick={(x, y) => onReverse(i + 1, x, y)}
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
  onDoubleClick: (x: number, y: number) => void;
}

function PdfPage({ doc, index, width, height, scale, root, flash, onDoubleClick }: PageProps) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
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

  const handleDoubleClick = (e: React.MouseEvent) => {
    const rect = box.current!.getBoundingClientRect();
    onDoubleClick((e.clientX - rect.left) / scale, (e.clientY - rect.top) / scale);
  };

  return (
    <div
      className="pdf-page"
      ref={box}
      style={{ width: width * scale, height: height * scale, marginTop: PAGE_GAP }}
      onDoubleClick={handleDoubleClick}
      title="Double-click to jump to the matching source"
    >
      <canvas ref={canvas} style={{ width: '100%', height: '100%' }} />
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
