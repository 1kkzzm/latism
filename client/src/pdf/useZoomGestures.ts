import { useEffect, useRef } from 'react';

export interface ZoomGesture {
  /** Where it began, in window pixels. */
  startX: number;
  startY: number;
  x: number;
  y: number;
  /** Zoom since it began. */
  factor: number;
}

/**
 * Ctrl+wheel, a trackpad pinch and two fingers on a touch screen, all as one gesture: `onMove` for every frame
 * of it and `onEnd` once it is over. While it lasts the viewer only moves the pictures it has, which is what
 * makes it follow the fingers.
 */
export function useZoomGestures(
  target: { current: HTMLElement | null },
  /** Two fingers on a touch screen zoom the PDF, not the whole page. */
  touch: boolean,
  onMove: (g: ZoomGesture) => void,
  onEnd: (g: ZoomGesture) => void,
) {
  const handlers = useRef({ onMove, onEnd });
  handlers.current = { onMove, onEnd };

  useEffect(() => {
    const el = target.current;
    if (!el) return;
    let g: ZoomGesture | null = null;
    let frame = 0;
    let idle = 0;
    let fingers = 0;

    const begin = (x: number, y: number) => {
      g = { startX: x, startY: y, x, y, factor: 1 };
    };
    const changed = () => {
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (g) handlers.current.onMove(g);
        });
      }
    };
    const end = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(idle);
      frame = 0;
      fingers = 0;
      const last = g;
      g = null;
      if (last) handlers.current.onEnd(last);
    };

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (fingers) return;
      if (!g) begin(e.clientX, e.clientY);
      // A trackpad sends many small steps, a mouse wheel a few large ones: cap those at about 20% each.
      const step = Math.max(-18, Math.min(18, e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY));
      g!.factor *= Math.exp(-step / 100);
      changed();
      window.clearTimeout(idle);
      idle = window.setTimeout(end, 140);
    };

    const middle = (t: TouchList) => ({
      x: (t[0].clientX + t[1].clientX) / 2,
      y: (t[0].clientY + t[1].clientY) / 2,
      apart: Math.max(1, Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)),
    });
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      e.preventDefault();
      if (g) end();
      const m = middle(e.touches);
      begin(m.x, m.y);
      fingers = m.apart;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!fingers || !g || e.touches.length < 2) return;
      if (e.cancelable) e.preventDefault();
      const m = middle(e.touches);
      g.x = m.x;
      g.y = m.y;
      g.factor = m.apart / fingers;
      changed();
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (fingers && e.touches.length < 2) end();
    };

    // Safari on a Mac reports a trackpad pinch as its own events, not as a wheel.
    type SafariGesture = Event & { scale: number; clientX: number; clientY: number };
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      const s = e as SafariGesture;
      if (!fingers) begin(s.clientX, s.clientY);
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      if (fingers || !g) return;
      g.factor = (e as SafariGesture).scale;
      changed();
    };
    const onGestureEnd = (e: Event) => {
      e.preventDefault();
      if (!fingers) end();
    };

    const active = { passive: false };
    el.addEventListener('wheel', onWheel, active);
    if (touch) el.addEventListener('touchstart', onTouchStart, active);
    el.addEventListener('touchmove', onTouchMove, active);
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);
    el.addEventListener('gesturestart', onGestureStart, active);
    el.addEventListener('gesturechange', onGestureChange, active);
    el.addEventListener('gestureend', onGestureEnd, active);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(idle);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('gesturestart', onGestureStart);
      el.removeEventListener('gesturechange', onGestureChange);
      el.removeEventListener('gestureend', onGestureEnd);
    };
  }, [target, touch]);
}
