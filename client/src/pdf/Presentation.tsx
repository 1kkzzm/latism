/** Shows a PDF full screen, one page at a time, with a laser pointer and pens. Loaded when first used. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { Icon } from '../components/Icon';
import { releaseCanvas } from './pdfjs';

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

export function PresentationOverlay({ doc, sizes, initialSlide, onClose }: PresentationProps) {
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
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    renderStrokes(canvas, cssW, cssH, dpr, currentStrokes, activeStrokeRef.current);
  }, [cssW, cssH, currentStrokes, slide]);

  useEffect(() => {
    let cancelled = false;
    const tasks: RenderTask[] = [];
    const dpr = Math.min(window.devicePixelRatio || 1, 3);

    const renderToOffscreen = async (pageNum: number): Promise<HTMLCanvasElement | null> => {
      if (pageNum < 1 || pageNum > total) return null;
      const sz = sizes[pageNum - 1] ?? pageSize;
      const pPad = stageSize.w < 640 ? 12 : 36;
      const pFit = Math.max(0.1, Math.min((stageSize.w - pPad) / sz.w, (stageSize.h - pPad) / sz.h));
      // Exactly as many pixels as it has on screen, or the browser would stretch and blur it.
      const pxW = Math.round(Math.max(1, Math.round(sz.w * pFit)) * dpr);
      const pxH = Math.round(Math.max(1, Math.round(sz.h * pFit)) * dpr);
      const key = `${pageNum}@${pxW}x${pxH}`;
      const existing = pageCacheRef.current.get(key);
      if (existing) {
        pageCacheRef.current.delete(key);
        pageCacheRef.current.set(key, existing);
        return existing;
      }

      const page = await doc.getPage(pageNum);
      if (cancelled) return null;
      const viewport = page.getViewport({ scale: pxW / sz.w });
      const offscreen = document.createElement('canvas');
      offscreen.width = pxW;
      offscreen.height = pxH;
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
              const dpr = Math.min(window.devicePixelRatio || 1, 3);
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
              const dpr = Math.min(window.devicePixelRatio || 1, 3);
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
