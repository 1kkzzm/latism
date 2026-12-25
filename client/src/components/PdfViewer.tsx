import {
  lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type ClipboardEvent as ReactClipboardEvent, type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { normalizeUnicode } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { SyncTexPosition } from '../api';
import { useLayoutMode } from '../layoutMode';
import { useFind } from '../pdf/find';
import {
  anchorAt, anchorPoint, clampScale, layoutPages, MAX_SCALE, MIN_SCALE, pageAt, PAGE_GAP, scaleFor, sharpPart, snap, zoomStep,
  type Anchor, type Layout, type Zoom,
} from '../pdf/layout';
import { PdfPage, type PdfLink } from '../pdf/PdfPage';
import { usePdfDocument } from '../pdf/usePdfDocument';
import { useZoomGestures, type ZoomGesture } from '../pdf/useZoomGestures';
import { Icon } from './Icon';
import { Menu, MENU_SEPARATOR } from './Menu';

const PresentationOverlay = lazy(() => import('../pdf/Presentation').then((m) => ({ default: m.PresentationOverlay })));

interface Props {
  url: string | null;
  /** Change `nonce` to flash the highlight again. */
  highlight?: { pos: SyncTexPosition; nonce: number } | null;
  onReverse?: (page: number, x: number, y: number) => void;
  /** Controls shown at the start of the viewer's toolbar (compile, log). */
  toolbarStart?: ReactNode;
  compiling?: boolean;
  /** A line above the pages, such as why the PDF shown is not the newest. */
  notice?: ReactNode;
  /** Separate zoom preference key when used for standalone uploaded/vault PDFs. */
  zoomStorageKey?: string;
  /** Page to open at, or to go to when `nonce` changes. */
  initialPage?: { page: number; nonce: number } | null;
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const ZOOM_CHOICES = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
/** How long the size must stay put before pages are drawn again for it. */
const SETTLE_MS = 120;
/** Pages of a long selection that are kept although they are off screen. */
const MAX_KEPT = 40;

/** The pages a text selection starts and ends on, and those between them. */
function selectedPages(scroller: HTMLElement | null): { first: number; last: number } {
  const sel = document.getSelection();
  if (scroller && sel && !sel.isCollapsed && sel.anchorNode && sel.focusNode) {
    const pageOf = (n: Node) => {
      const page = (n instanceof Element ? n : n.parentElement)?.closest<HTMLElement>('[data-page]');
      return page && scroller.contains(page) ? Number(page.dataset.page) : null;
    };
    const a = pageOf(sel.anchorNode) ?? pageOf(sel.focusNode);
    const b = pageOf(sel.focusNode) ?? a;
    if (a && b && Math.abs(a - b) < MAX_KEPT) return { first: Math.min(a, b), last: Math.max(a, b) };
  }
  return { first: 1, last: 0 };
}

function readStoredZoom(key: string): Zoom {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? '"fit"');
    if (parsed === 'fit' || parsed === 'page') return parsed;
    if (typeof parsed === 'number' && parsed >= MIN_SCALE && parsed <= MAX_SCALE) return parsed;
  } catch {
    /* storage blocked, or not ours */
  }
  return 'fit';
}

/** Screen pixels per CSS pixel, also after the window moves to another screen or the browser zooms. */
function useDpr(): number {
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1);
  useEffect(() => {
    const mq = window.matchMedia(`(resolution: ${dpr}dppx)`);
    const update = () => setDpr(window.devicePixelRatio || 1);
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [dpr]);
  return dpr;
}

/** A point of the document and where in the viewer it is kept: what makes the reader's place survive any change of size. */
interface Place {
  anchor: Anchor;
  x: number;
  y: number;
}

const startOf = (page: number): Place => ({ anchor: { page, fx: 0.5, fy: 0 }, x: NaN, y: PAGE_GAP });

export const PdfViewer = memo(function PdfViewer({
  url, highlight = null, onReverse, toolbarStart, compiling, notice, zoomStorageKey = 'latism:pdf-zoom', initialPage = null,
}: Props) {
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const { pdf, error } = usePdfDocument(url);
  const dpr = useDpr();
  const touchLayout = useLayoutMode() === 'mobile';

  const [zoom, setZoomState] = useState<Zoom>(() => readStoredZoom(zoomStorageKey));
  const setZoom = useCallback(
    (next: Zoom) => {
      setZoomState(next);
      try {
        localStorage.setItem(zoomStorageKey, JSON.stringify(next));
      } catch {
        /* storage full or blocked */
      }
    },
    [zoomStorageKey],
  );

  // ------------------------------------------------------------ layout

  const [view, setView] = useState({ w: 0, h: 0 });
  const ready = pdf !== null && view.w > 0;
  const doc = pdf?.doc ?? null;
  const count = pdf?.sizes.length ?? 0;
  const scale = pdf ? scaleFor(zoom, pdf.sizes, view.w, view.h) : 1;
  const layout = useMemo<Layout>(
    () => layoutPages(ready ? pdf.sizes : [], scale, view.w, dpr),
    [ready, pdf, scale, view.w, dpr],
  );
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  /** The scale pages are drawn at: follows `scale` once that stops changing. */
  const [drawnScale, setDrawnScale] = useState(0);
  useEffect(() => {
    if (!ready || drawnScale === scale) return;
    if (!drawnScale) return setDrawnScale(scale);
    const t = window.setTimeout(() => setDrawnScale(scale), SETTLE_MS);
    return () => window.clearTimeout(t);
  }, [ready, scale, drawnScale]);
  const drawScale = drawnScale || scale;
  const settled = drawScale === scale;

  /** Pages that exist as elements: those on screen and about one screen either way. */
  const [range, setRange] = useState({ first: 1, last: 0 });
  /** Pages holding the ends of a text selection, and those between them. Without them it would be lost on scrolling. */
  const [kept, setKept] = useState({ first: 1, last: 0 });
  const [currentPage, setCurrentPage] = useState(1);
  const currentRef = useRef(1);
  currentRef.current = currentPage;
  /** The part of the document on screen, once scrolling has paused: what is drawn at full sharpness when zoomed in far. */
  const [still, setStill] = useState({ left: 0, top: 0, w: 0, h: 0 });
  const stillTimer = useRef(0);
  const place = useRef<Place>(startOf(1));

  const keepSelected = useCallback(() => {
    const next = selectedPages(scroller.current);
    setKept((k) => (k.first === next.first && k.last === next.last ? k : next));
  }, []);

  const look = useCallback(() => {
    const el = scroller.current;
    const l = layoutRef.current;
    if (!el || !el.clientHeight || !l.boxes.length) return;
    // Together with the range: a page must not go because the browser reports the scroll before the selection.
    keepSelected();
    const top = el.scrollTop;
    const h = el.clientHeight;
    const around = Math.max(h, 700);
    const first = pageAt(l, top - around);
    const last = pageAt(l, top + h + around);
    setRange((r) => (r.first === first && r.last === last ? r : { first, last }));
    const atEnd = l.height - h > 8 && top >= l.height - h - 4;
    setCurrentPage(atEnd ? l.boxes.length : pageAt(l, top + h / 3));
    window.clearTimeout(stillTimer.current);
    stillTimer.current = window.setTimeout(() => {
      setStill({ left: el.scrollLeft, top: el.scrollTop, w: el.clientWidth, h: el.clientHeight });
    }, SETTLE_MS);
  }, [keepSelected]);
  useEffect(() => () => window.clearTimeout(stillTimer.current), []);

  const onScroll = useCallback(() => {
    const el = scroller.current;
    // A hidden pane reports 0: that is not where the reader is.
    if (!el || !el.clientHeight || !layoutRef.current.boxes.length) return;
    const x = el.clientWidth / 2;
    const y = el.scrollTop < 2 ? 0 : el.clientHeight / 3;
    place.current = { anchor: anchorAt(layoutRef.current, el.scrollLeft + x, el.scrollTop + y), x, y };
    look();
  }, [look]);

  /** Puts the kept place back where it was on screen. */
  const restore = useCallback(() => {
    const el = scroller.current;
    if (!el || !layoutRef.current.boxes.length) return;
    const { anchor, x, y } = place.current;
    const p = anchorPoint(layoutRef.current, anchor);
    el.scrollTo({ left: p.x - (Number.isNaN(x) ? el.clientWidth / 2 : x), top: p.y - y, behavior: 'instant' });
    look();
  }, [look]);

  useLayoutEffect(() => {
    const el = scroller.current!;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (!w || !h) return; // hidden: keep the last size
      setView((v) => (v.w === w && v.h === h ? v : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // A new layout for any reason (another zoom, pane width, build or page size): same place in the document.
  const shownDoc = useRef<unknown>(null);
  const wantedPage = useRef(initialPage);
  useLayoutEffect(() => {
    if (!ready) return;
    if (shownDoc.current !== pdf.doc) {
      if (pdf.fresh || !shownDoc.current) place.current = startOf(wantedPage.current?.page ?? 1);
      shownDoc.current = pdf.doc;
    }
    restore();
  }, [layout, ready, pdf, restore]);

  const goTo = useCallback((page: number, down = 0) => {
    const el = scroller.current;
    const b = layoutRef.current.boxes[Math.max(1, Math.min(page, layoutRef.current.boxes.length)) - 1];
    if (!el || !b) return;
    const top = Math.max(0, b.top + down - PAGE_GAP);
    // Gliding past dozens of pages would only draw pages nobody reads.
    const near = Math.abs(top - el.scrollTop) < 2 * el.clientHeight;
    el.scrollTo({ top, behavior: near && !reducedMotion() ? 'smooth' : 'instant' });
  }, []);

  useEffect(() => {
    if (!initialPage || initialPage === wantedPage.current) return;
    wantedPage.current = initialPage;
    if (ready) goTo(initialPage.page);
  }, [initialPage, ready, goTo]);

  // ------------------------------------------------------------ zoom

  const zoomed = useRef(false);
  const stretch = (g: ZoomGesture) => {
    const el = scroller.current;
    if (!el || !inner.current || !layoutRef.current.boxes.length) return;
    const k = clampScale(scale * g.factor) / scale;
    const r = el.getBoundingClientRect();
    const ax = el.scrollLeft + g.startX - r.left;
    const ay = el.scrollTop + g.startY - r.top;
    zoomed.current = true;
    for (const page of inner.current.children as Iterable<HTMLElement>) {
      const b = layoutRef.current.boxes[Number(page.dataset.page) - 1];
      if (!b) continue;
      const x = (ax - b.left) * (1 - k) + g.x - g.startX;
      const y = (ay - b.top) * (1 - k) + g.y - g.startY;
      page.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
    }
  };
  const settle = (g: ZoomGesture) => {
    const el = scroller.current;
    if (!el || !pdf || !zoomed.current) return;
    zoomed.current = false;
    const r = el.getBoundingClientRect();
    const anchor = anchorAt(layoutRef.current, el.scrollLeft + g.startX - r.left, el.scrollTop + g.startY - r.top);
    place.current = { anchor, x: g.x - r.left, y: g.y - r.top };
    const next = clampScale(scale * g.factor);
    // Close to the pane's width, or smaller than it on a phone, is meant as "fit".
    const fit = scaleFor('fit', pdf.sizes, view.w, view.h);
    const small = view.w < 600 && next < fit;
    flushSync(() => setZoom(small || Math.abs(next / fit - 1) < 0.03 ? 'fit' : next));
    for (const page of inner.current!.children as Iterable<HTMLElement>) page.style.transform = '';
    restore();
  };
  // In the desktop layout on a phone, two fingers zoom the whole app instead (layoutMode.ts).
  useZoomGestures(scroller, touchLayout, stretch, settle);

  // ------------------------------------------------------------ SyncTeX, links, find

  const [flash, setFlash] = useState<SyncTexPosition | null>(null);
  const flashed = useRef<number | null>(null);
  useEffect(() => {
    if (!highlight || !ready || flashed.current === highlight.nonce) return;
    flashed.current = highlight.nonce;
    const { pos } = highlight;
    goTo(pos.page, (pos.v - pos.height) * scale - scroller.current!.clientHeight / 3);
    setFlash(pos);
  }, [highlight, ready, goTo, scale]);
  useEffect(() => {
    if (!flash) return;
    const t = window.setTimeout(() => setFlash(null), 2000);
    return () => window.clearTimeout(t);
  }, [flash]);

  const openLink = useCallback(
    async (link: PdfLink) => {
      if (link.url) {
        window.open(link.url, '_blank', 'noopener,noreferrer');
        return;
      }
      if (!doc || !link.dest) return;
      try {
        const dest = typeof link.dest === 'string' ? await doc.getDestination(link.dest) : link.dest;
        if (!Array.isArray(dest) || dest[0] == null) return;
        const page = 1 + (typeof dest[0] === 'number' ? dest[0] : await doc.getPageIndex(dest[0]));
        let down = 0;
        if (dest[1]?.name === 'XYZ' && typeof dest[3] === 'number') {
          const vp = (await doc.getPage(page)).getViewport({ scale: 1 });
          const [, y] = vp.convertToViewportPoint(0, dest[3]);
          down = Math.max(0, y * ((layoutRef.current.boxes[page - 1]?.h ?? 0) / vp.height) - 24);
        }
        goTo(page, down);
      } catch {
        /* a destination this PDF does not have */
      }
    },
    [doc, goTo],
  );

  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState('');
  const query = findOpen ? findText.trim() : '';
  const find = useFind(doc, query, currentRef, (page) => page !== currentRef.current && goTo(page));
  const openFind = () => {
    setFindOpen(true);
    requestAnimationFrame(() => {
      findInput.current?.focus();
      findInput.current?.select();
    });
  };
  const closeFind = () => {
    setFindOpen(false);
    setFindText('');
  };
  // Ctrl+F while the PDF has the focus searches the PDF: most of its pages are not on the page for the browser to find.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== 'f') return;
      if (!root.current?.contains(document.activeElement)) return;
      e.preventDefault();
      e.stopPropagation();
      openFind();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // ------------------------------------------------------------ selection

  useEffect(() => {
    document.addEventListener('selectionchange', keepSelected);
    return () => document.removeEventListener('selectionchange', keepSelected);
  }, [keepSelected]);

  const onCopy = useCallback((e: ReactClipboardEvent<HTMLDivElement>) => {
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed) return;
    e.clipboardData.setData('text/plain', String(normalizeUnicode(sel.toString())).replace(/\0/g, ''));
    e.preventDefault();
  }, []);

  // ------------------------------------------------------------ toolbar

  const [pageInput, setPageInput] = useState<string | null>(null);
  const [presenting, setPresenting] = useState(false);
  const percent = `${Math.round(scale * 100)}%`;

  const distance = useCallback((page: number) => Math.abs(page - currentRef.current), []);
  const mounted: number[] = [];
  if (ready) {
    for (let p = 1; p <= count; p++) {
      if ((p >= range.first && p <= range.last) || (p >= kept.first && p <= kept.last)) mounted.push(p);
    }
  }

  return (
    <div className="pdf-viewer" ref={root}>
      <div className="pane-toolbar pdf-toolbar">
        <div className="pdf-toolbar-start">{toolbarStart}</div>
        {ready && (
          <div className="pdf-controls">
            <form
              className="pdf-page-form"
              onSubmit={(e) => {
                e.preventDefault();
                const page = parseInt(pageInput ?? '', 10);
                if (page) goTo(page);
                setPageInput(null);
                scroller.current?.focus({ preventScroll: true });
              }}
            >
              <input
                className="pdf-page-input tabular"
                type="text"
                inputMode="numeric"
                enterKeyHint="go"
                aria-label={`Page ${currentPage} of ${count}. Type a number to go to it`}
                title="Go to page"
                style={{ width: `${String(count).length + 2}ch` }}
                value={pageInput ?? String(currentPage)}
                onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ''))}
                onFocus={(e) => e.currentTarget.select()}
                onBlur={() => setPageInput(null)}
                onKeyDown={(e) => e.key === 'Escape' && e.currentTarget.blur()}
              />
              <span className="pdf-page-total tabular">/ {count}</span>
            </form>
            <div className="pdf-zoom-group" role="group" aria-label="Zoom">
              <button
                type="button"
                className="icon-btn pdf-zoom-step"
                aria-label="Zoom out"
                title="Zoom out (Ctrl + wheel)"
                onClick={() => setZoom(zoomStep(scale, -1))}
                disabled={scale <= MIN_SCALE}
              >
                <Icon name="minus" size={14} />
              </button>
              <Menu
                className="pdf-zoom tabular"
                listClassName="pdf-zoom-list"
                title="Zoom"
                buttonLabel={`Zoom: ${percent}`}
                label={percent}
                items={[
                  { label: 'Fit width', checked: zoom === 'fit', onSelect: () => setZoom('fit') },
                  { label: 'Fit page', checked: zoom === 'page', onSelect: () => setZoom('page') },
                  MENU_SEPARATOR,
                  ...ZOOM_CHOICES.map((z) => ({ label: `${z * 100}%`, checked: zoom === z, onSelect: () => setZoom(z) })),
                ]}
              />
              <button
                type="button"
                className="icon-btn pdf-zoom-step"
                aria-label="Zoom in"
                title="Zoom in (Ctrl + wheel)"
                onClick={() => setZoom(zoomStep(scale, 1))}
                disabled={scale >= MAX_SCALE}
              >
                <Icon name="plus" size={14} />
              </button>
            </div>
            <button
              type="button"
              className={`icon-btn ${findOpen ? 'active' : ''}`}
              aria-label="Find in PDF"
              aria-pressed={findOpen}
              title="Find in PDF (Ctrl+F)"
              onClick={() => (findOpen ? closeFind() : openFind())}
            >
              <Icon name="search" size={16} />
            </button>
            <button type="button" className="icon-btn" aria-label="Present" title="Present full screen" onClick={() => setPresenting(true)}>
              <Icon name="present" size={16} />
            </button>
          </div>
        )}
      </div>
      {findOpen && (
        <div className="pdf-findbar" role="search" aria-label="Find in PDF">
          <input
            ref={findInput}
            className="text-input pdf-find-input"
            placeholder="Find in PDF"
            aria-label="Find in PDF"
            enterKeyHint="search"
            value={findText}
            onChange={(e) => setFindText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') find.step(e.shiftKey ? -1 : 1);
              else if (e.key === 'Escape') {
                closeFind();
                // The box goes away: keep the keyboard in the viewer.
                scroller.current?.focus({ preventScroll: true });
              } else return;
              e.preventDefault();
            }}
          />
          {query && (
            <span className="muted small tabular pdf-find-count" role="status">
              {find.total ? `${find.position} / ${find.total}` : find.searching ? 'Searching…' : 'No matches'}
            </span>
          )}
          <button type="button" className="icon-btn" onClick={() => find.step(-1)} disabled={!find.total} aria-label="Previous match" title="Previous match (Shift+Enter)">
            <Icon name="arrowLeft" size={16} />
          </button>
          <button type="button" className="icon-btn" onClick={() => find.step(1)} disabled={!find.total} aria-label="Next match" title="Next match (Enter)">
            <Icon name="arrowRight" size={16} />
          </button>
          <button type="button" className="icon-btn" onClick={closeFind} aria-label="Close find" title="Close (Esc)">
            <Icon name="close" size={16} />
          </button>
        </div>
      )}
      {compiling && <div className="progress-bar" role="progressbar" aria-label="Compiling" />}
      {notice && pdf && <div className="pdf-notice" role="status">{notice}</div>}
      {error && pdf && <div className="pdf-notice" role="alert">Could not open the new PDF: {error}</div>}
      <div
        className={`pdf-scroll ${settled ? '' : 'resizing'} ${touchLayout ? 'own-pinch' : ''}`}
        ref={scroller}
        // A tab stop only with something to scroll.
        tabIndex={pdf ? 0 : -1}
        role={pdf ? 'region' : undefined}
        aria-label={pdf ? 'PDF pages' : undefined}
        onScroll={onScroll}
        onCopy={onCopy}
      >
        {!pdf &&
          (error ? (
            <div className="pdf-empty error-text" role="alert">Could not open the PDF: {error}</div>
          ) : url ? (
            <div className="pdf-empty muted">Loading PDF…</div>
          ) : (
            !compiling && (
              <div className="pdf-empty">
                <Icon name="pdf" size={28} className="pdf-empty-icon" />
                <p>No PDF yet</p>
                <span className="muted small">Press <b>Compile</b> or <kbd>Ctrl</kbd>+<kbd>S</kbd> to build the open document.</span>
              </div>
            )
          ))}
        <div className="pdf-pages" ref={inner} style={{ width: layout.width, height: ready ? layout.height : 0 }}>
          {mounted.map((p) => {
            const b = layout.boxes[p - 1];
            const s = pdf!.sizes[p - 1];
            const part = settled ? sharpPart(b, still, dpr) : null;
            return (
              <PdfPage
                key={p}
                doc={doc!}
                index={p}
                pageW={s.w}
                pageH={s.h}
                left={b.left}
                top={b.top}
                width={b.w}
                height={b.h}
                drawW={snap(s.w * drawScale, dpr)}
                drawH={snap(s.h * drawScale, dpr)}
                dpr={dpr}
                sharp={part ? `${part.left},${part.top},${part.w},${part.h}` : ''}
                distance={distance}
                flash={flash?.page === p ? flash : null}
                findQuery={query}
                findIndex={find.active?.page === p ? find.active.index : null}
                onReverse={onReverse}
                onOpenLink={openLink}
              />
            );
          })}
        </div>
      </div>
      {presenting && pdf && (
        <Suspense fallback={null}>
          <PresentationOverlay
            doc={pdf.doc}
            sizes={pdf.sizes}
            initialSlide={currentPage}
            onClose={(slide) => {
              setPresenting(false);
              goTo(slide);
            }}
          />
        </Suspense>
      )}
    </div>
  );
});
