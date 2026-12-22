/**
 * Where every page of a PDF goes, and which point of the document is where on screen. Pure numbers, so it is
 * tested without a browser (scripts/layout-test.mjs).
 *
 * Sizes are in CSS pixels but always a whole number of the screen's own pixels: a page one third of a pixel
 * too tall is stretched by the browser, which blurs every letter on it.
 */
export interface PageSize {
  /** PDF points. */
  w: number;
  h: number;
}

export interface PageBox {
  left: number;
  top: number;
  w: number;
  h: number;
}

export interface Layout {
  boxes: PageBox[];
  width: number;
  height: number;
}

export type Zoom = 'fit' | 'page' | number;

/** A point of the document: a page, and how far across and down it (0 to 1, a little outside in the gaps). */
export interface Anchor {
  page: number;
  fx: number;
  fy: number;
}

export const PAGE_GAP = 12;
export const MIN_SCALE = 0.25;
export const MAX_SCALE = 5;
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

/** The longest canvas side times the shortest: iOS shows nothing at all for a canvas over 16.7 million pixels. */
const MAX_PAGE_PIXELS = 8_000_000;

export const snap = (v: number, dpr: number) => Math.max(1, Math.round(v * dpr)) / dpr;
export const clampScale = (s: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));

/** Room left of and right of a page that fits the width: little on a phone, where every pixel is text size. */
const side = (viewW: number) => (viewW < 600 ? 8 : 16);

export function scaleFor(zoom: Zoom, sizes: PageSize[], viewW: number, viewH: number): number {
  if (typeof zoom === 'number') return clampScale(zoom);
  let w = 1;
  let h = 1;
  for (const s of sizes) {
    w = Math.max(w, s.w);
    h = Math.max(h, s.h);
  }
  const byWidth = (viewW - 2 * side(viewW)) / w;
  return clampScale(zoom === 'fit' ? byWidth : Math.min(byWidth, (viewH - 2 * PAGE_GAP) / h));
}

/** The next zoom step above or below a scale. */
export function zoomStep(scale: number, dir: 1 | -1): number {
  const near = 0.005;
  const next = dir > 0 ? ZOOM_STEPS.find((z) => z > scale + near) : ZOOM_STEPS.findLast((z) => z < scale - near);
  return next ?? clampScale(scale);
}

export function layoutPages(sizes: PageSize[], scale: number, viewW: number, dpr: number): Layout {
  const px = (v: number) => Math.round(v * dpr) / dpr;
  const boxes = sizes.map((s) => ({ left: 0, top: 0, w: snap(s.w * scale, dpr), h: snap(s.h * scale, dpr) }));
  const widest = boxes.reduce((m, b) => Math.max(m, b.w), 0);
  const width = widest > viewW ? widest + 2 * PAGE_GAP : viewW;
  const gap = px(PAGE_GAP);
  let top = gap;
  for (const b of boxes) {
    b.left = px((width - b.w) / 2);
    b.top = top;
    top = px(top + b.h + gap);
  }
  return { boxes, width, height: top };
}

/** The page at a height in the document, counting the gap below a page as part of it. */
export function pageAt(layout: Layout, y: number): number {
  let lo = 0;
  let hi = layout.boxes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (layout.boxes[mid].top <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

export function anchorAt(layout: Layout, x: number, y: number): Anchor {
  const page = pageAt(layout, y);
  const b = layout.boxes[page - 1];
  if (!b) return { page: 1, fx: 0.5, fy: 0 };
  return { page, fx: (x - b.left) / b.w, fy: (y - b.top) / b.h };
}

/** Where an anchor is now. A page that no longer exists means the end of the last one. */
export function anchorPoint(layout: Layout, a: Anchor): { x: number; y: number } {
  const last = layout.boxes.length;
  const b = layout.boxes[Math.min(a.page, last) - 1];
  if (!b) return { x: 0, y: 0 };
  return { x: b.left + a.fx * b.w, y: b.top + (a.page > last ? 1 : a.fy) * b.h };
}

/** Canvas pixels per CSS pixel for a whole page: the screen's own, or fewer when the page gets too large. */
export function pageDensity(w: number, h: number, dpr: number): number {
  return Math.min(dpr, 3, Math.sqrt(MAX_PAGE_PIXELS / (w * h)));
}

/**
 * The part of a page to draw again at full sharpness, in the page's own CSS pixels: what is on screen and a
 * margin around it. Null when the page's own canvas is already as sharp as the screen, or it is off screen.
 */
export function sharpPart(
  box: PageBox,
  view: { left: number; top: number; w: number; h: number },
  dpr: number,
): PageBox | null {
  const density = Math.min(dpr, 3);
  if (pageDensity(box.w, box.h, dpr) >= density) return null;
  // As much margin as fits the canvas limit, so a short scroll does not need a new one.
  let margin = 0.35;
  while (margin > 0 && view.w * (1 + 2 * margin) * view.h * (1 + 2 * margin) * density * density > 1.5 * MAX_PAGE_PIXELS) margin -= 0.05;
  margin = Math.max(0, margin);
  const px = (v: number) => Math.round(v * dpr) / dpr;
  const left = px(Math.max(0, view.left - box.left - view.w * margin));
  const top = px(Math.max(0, view.top - box.top - view.h * margin));
  const right = px(Math.min(box.w, view.left - box.left + view.w * (1 + margin)));
  const bottom = px(Math.min(box.h, view.top - box.top + view.h * (1 + margin)));
  return right > left && bottom > top ? { left, top, w: right - left, h: bottom - top } : null;
}
