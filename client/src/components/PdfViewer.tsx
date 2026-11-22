import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { SyncTexPosition } from '../api';

GlobalWorkerOptions.workerSrc = workerUrl;

interface Props {
  url: string | null;
  /** Change `nonce` to flash the highlight again. */
  highlight: { pos: SyncTexPosition; nonce: number } | null;
  onReverse: (page: number, x: number, y: number) => void;
}

type Zoom = 'fit' | number;
const ZOOM_STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const PAGE_GAP = 12;

export function PdfViewer({ url, highlight, onReverse }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<{ w: number; h: number }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<Zoom>('fit');
  const [width, setWidth] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const scrollRatio = useRef(0);

  // Load (or reload after a compile) the document. The old one stays visible until the new one is ready.
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    const task = getDocument({ url });
    task.promise
      .then(async (pdf) => {
        const s: { w: number; h: number }[] = [];
        for (let i = 1; i <= pdf.numPages; i++) {
          const vp = (await pdf.getPage(i)).getViewport({ scale: 1 });
          s.push({ w: vp.width, h: vp.height });
        }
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

  // Track the container width for "fit width".
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const maxW = Math.max(1, ...sizes.map((s) => s.w));
  const scale = zoom === 'fit' ? Math.max(0.2, (width - 32) / maxW) : zoom;

  // Keep the reading position when a new PDF arrives.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = scrollRatio.current * el.scrollHeight;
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
    scroller.current.scrollTo({ top: top - scroller.current.clientHeight / 3, behavior: 'smooth' });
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
    setCurrentPage(page);
  };

  const step = (dir: 1 | -1) => {
    const idx = ZOOM_STEPS.findIndex((z) => z >= scale - 0.001);
    const next = ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, (idx === -1 ? ZOOM_STEPS.length : idx) + dir))];
    setZoom(next);
  };

  // Ctrl+wheel zoom. React registers wheel listeners as passive, so attach a native one.
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      stepRef.current(e.deltaY < 0 ? 1 : -1);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  return (
    <div className="pdf-viewer">
      <div className="pdf-toolbar">
        <button className="icon-btn" title="Zoom out" onClick={() => step(-1)}>−</button>
        <span className="pdf-zoom">{Math.round(scale * 100)}%</span>
        <button className="icon-btn" title="Zoom in" onClick={() => step(1)}>+</button>
        <button className={`btn-small ${zoom === 'fit' ? 'active' : ''}`} onClick={() => setZoom('fit')}>Fit width</button>
        <span className="spacer" />
        {sizes.length > 0 && <span className="muted">Page {currentPage}/{sizes.length}</span>}
      </div>
      <div className="pdf-scroll" ref={scroller} onScroll={onScroll}>
        {!url && <div className="pdf-empty">No PDF yet. Press <b>Compile</b> (Ctrl+S) to build one.</div>}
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
}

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
      // Render off-screen first so the previous image stays until the new one is ready.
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
