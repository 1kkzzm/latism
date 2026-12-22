import {
  memo, useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent,
} from 'react';
import { TextLayer, type PDFDocumentProxy, type PDFPageProxy, type RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { SyncTexPosition } from '../api';
import { applyFindMarks, clearFindMarks } from './find';
import { pageDensity } from './layout';
import { releaseCanvas } from './pdfjs';
import { whenFree } from './renderQueue';
import { registerTextLayer, unregisterTextLayer } from './selection';

/** A link on the page, in points from its top left corner. */
export interface PdfLink {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  url?: string;
  dest?: unknown;
}

interface Props {
  doc: PDFDocumentProxy;
  index: number;
  /** The page in points. */
  pageW: number;
  pageH: number;
  /** Where it is, in CSS pixels. */
  left: number;
  top: number;
  width: number;
  height: number;
  /** The size it is drawn for. Differs from its size only while zooming, when the drawing is stretched. */
  drawW: number;
  drawH: number;
  dpr: number;
  /** "left,top,width,height" of the part to draw again at full sharpness when the page is too large, or ''. */
  sharp: string;
  /** How far the page is from what is being read: the nearest is drawn first. */
  distance: (page: number) => number;
  flash: SyncTexPosition | null;
  findQuery: string;
  /** Which match on this page is the current one, or null. */
  findIndex: number | null;
  onReverse?: (page: number, x: number, y: number) => void;
  onOpenLink: (link: PdfLink) => void;
}

/** Draws into a new canvas and swaps it in once finished, so the old picture stays until then. */
function useCanvas(
  holder: { current: HTMLDivElement | null },
  draw: ((canvas: HTMLCanvasElement) => Promise<RenderTask>) | null,
  priority: () => number,
  deps: unknown[],
) {
  useEffect(() => {
    if (!draw) {
      const old = holder.current?.firstElementChild as HTMLCanvasElement | null;
      old?.remove();
      releaseCanvas(old);
      return;
    }
    let cancelled = false;
    let task: RenderTask | null = null;
    const leave = whenFree(priority, async () => {
      if (cancelled) return;
      const canvas = document.createElement('canvas');
      try {
        task = await draw(canvas);
        if (cancelled) task.cancel();
        await task.promise;
        const box = holder.current;
        if (cancelled || !box) return;
        const old = box.firstElementChild as HTMLCanvasElement | null;
        box.replaceChildren(canvas);
        releaseCanvas(old);
      } finally {
        if (!canvas.isConnected) releaseCanvas(canvas);
      }
    });
    return () => {
      cancelled = true;
      leave();
      task?.cancel();
    };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const box = holder.current;
    // iOS Safari has little canvas memory and frees it late: a page that goes gives its pixels back at once.
    return () => releaseCanvas(box?.firstElementChild as HTMLCanvasElement | null);
  }, [holder]);
}

export const PdfPage = memo(function PdfPage({
  doc, index, pageW, pageH, left, top, width, height, drawW, drawH, dpr, sharp, distance, flash, findQuery, findIndex, onReverse, onOpenLink,
}: Props) {
  const box = useRef<HTMLDivElement>(null);
  const canvasBox = useRef<HTMLDivElement>(null);
  const sharpBox = useRef<HTMLDivElement>(null);
  const textBox = useRef<HTMLDivElement>(null);
  const textLayer = useRef<{ layer: TextLayer; page: PDFPageProxy } | null>(null);
  const pointerDown = useRef<{ x: number; y: number } | null>(null);
  const [textReady, setTextReady] = useState(0);
  const [links, setLinks] = useState<PdfLink[]>([]);
  const [hovered, setHovered] = useState<PdfLink | null>(null);
  const scale = width / pageW;
  const drawScale = drawW / pageW;
  const drawScaleRef = useRef(drawScale);
  drawScaleRef.current = drawScale;

  const density = pageDensity(drawW, drawH, dpr);
  useCanvas(
    canvasBox,
    async (canvas) => {
      const page = await doc.getPage(index);
      canvas.width = Math.round(drawW * density);
      canvas.height = Math.round(drawH * density);
      return page.render({ canvas, viewport: page.getViewport({ scale: canvas.width / pageW }) });
    },
    () => distance(index),
    [doc, index, pageW, drawW, drawH, density],
  );

  const part = sharp ? sharp.split(',').map(Number) : null;
  useCanvas(
    sharpBox,
    part &&
      (async (canvas) => {
        const [x, y, w, h] = part;
        const d = Math.min(dpr, 3);
        const page = await doc.getPage(index);
        canvas.width = Math.round(w * d);
        canvas.height = Math.round(h * d);
        const viewport = page.getViewport({ scale: drawScale * d, offsetX: -Math.round(x * d), offsetY: -Math.round(y * d) });
        const task = page.render({ canvas, viewport });
        // Placed in parts of the page, so it stretches with it while zooming.
        Object.assign(canvas.style, {
          left: `${(x / drawW) * 100}%`,
          top: `${(y / drawH) * 100}%`,
          width: `${(w / drawW) * 100}%`,
          height: `${(h / drawH) * 100}%`,
        });
        return task;
      }),
    () => distance(index),
    [doc, index, drawScale, dpr, sharp],
  );

  // The selectable text and the links, once the pages on screen have been drawn.
  useEffect(() => {
    const container = textBox.current!;
    let layer: TextLayer | null = null;
    let cancelled = false;
    const leave = whenFree(
      () => 1e6 + distance(index),
      async () => {
        if (cancelled) return;
        const page = await doc.getPage(index);
        if (cancelled) return;
        const viewport = page.getViewport({ scale: drawScaleRef.current });
        container.style.setProperty('--user-unit', String(viewport.userUnit));
        layer = new TextLayer({
          textContentSource: page.streamTextContent({ includeMarkedContent: true, disableNormalization: true }),
          container,
          viewport,
        });
        textLayer.current = { layer, page };
        await layer.render();
        if (cancelled) return;
        layer.update({ viewport: page.getViewport({ scale: drawScaleRef.current }) });
        const end = document.createElement('div');
        end.className = 'endOfContent';
        container.append(end);
        registerTextLayer(container, end);
        setTextReady((n) => n + 1);

        const found: PdfLink[] = [];
        const vp = page.getViewport({ scale: 1 });
        for (const a of (await page.getAnnotations({ intent: 'display' })) as {
          subtype?: string; rect?: number[]; url?: string; dest?: unknown;
        }[]) {
          if (a.subtype !== 'Link' || !Array.isArray(a.rect) || a.rect.length < 4) continue;
          const url = typeof a.url === 'string' && /^(https?:|mailto:)/i.test(a.url) ? a.url : undefined;
          if (!url && !a.dest) continue;
          const [ax, ay] = vp.convertToViewportPoint(a.rect[0], a.rect[1]);
          const [bx, by] = vp.convertToViewportPoint(a.rect[2], a.rect[3]);
          found.push({ x1: Math.min(ax, bx), y1: Math.min(ay, by), x2: Math.max(ax, bx), y2: Math.max(ay, by), url, dest: a.dest });
        }
        if (!cancelled) setLinks(found);
      },
    );
    return () => {
      cancelled = true;
      leave();
      textLayer.current = null;
      unregisterTextLayer(container);
      layer?.cancel();
      container.replaceChildren();
      setLinks([]);
    };
  }, [doc, index, distance]);

  useEffect(() => {
    const t = textLayer.current;
    t?.layer.update({ viewport: t.page.getViewport({ scale: drawScale }) });
  }, [drawScale]);

  useEffect(() => {
    const container = textBox.current;
    if (!container || textReady === 0) return;
    if (findQuery) applyFindMarks(container, findQuery, findIndex);
    else clearFindMarks(container);
  }, [findQuery, findIndex, textReady]);

  const pointAt = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
  };
  const linkAt = useCallback(
    ({ x, y }: { x: number; y: number }) => links.findLast((l) => x >= l.x1 && x <= l.x2 && y >= l.y1 && y <= l.y2) ?? null,
    [links],
  );

  const onMouseDown = (e: ReactMouseEvent) => {
    pointerDown.current = { x: e.clientX, y: e.clientY };
    if (onReverse && (e.ctrlKey || e.metaKey || (e.button === 0 && e.detail === 2))) e.preventDefault();
    else if (e.button === 0) textBox.current?.classList.add('selecting');
  };
  const onMouseMove = (e: ReactMouseEvent) => {
    const next = (e.buttons & 1) !== 0 || !links.length ? null : linkAt(pointAt(e));
    if (next !== hovered) setHovered(next);
  };
  const reverse = (e: ReactMouseEvent) => {
    const { x, y } = pointAt(e);
    onReverse!(index, x, y);
  };
  const onClick = (e: ReactMouseEvent) => {
    if (onReverse && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      reverse(e);
      return;
    }
    const down = pointerDown.current;
    if (e.button !== 0 || (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4)) return;
    if (!(window.getSelection()?.isCollapsed ?? true)) return;
    const link = linkAt(pointAt(e));
    if (!link) return;
    e.preventDefault();
    onOpenLink(link);
  };
  const onDoubleClick = (e: ReactMouseEvent) => {
    if (!onReverse) return;
    e.preventDefault();
    window.getSelection()?.removeAllRanges();
    reverse(e);
  };

  return (
    <div
      className={hovered ? 'pdf-page hover-link' : 'pdf-page'}
      ref={box}
      data-page={index}
      style={{ left, top, width, height, '--scale-factor': drawScale } as CSSProperties}
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onMouseLeave={() => hovered && setHovered(null)}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      title={hovered?.url}
    >
      <div className="pdf-canvas" ref={canvasBox} />
      <div className="pdf-canvas pdf-canvas-sharp" ref={sharpBox} />
      {hovered && (
        <div
          className="pdf-link-box"
          style={{
            left: hovered.x1 * scale,
            top: hovered.y1 * scale,
            width: (hovered.x2 - hovered.x1) * scale,
            height: (hovered.y2 - hovered.y1) * scale,
          }}
        />
      )}
      <div ref={textBox} className="textLayer" />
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
