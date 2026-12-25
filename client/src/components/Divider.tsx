/**
 * Draggable divider: reports pointer x while dragging and calls `onDragEnd` once released so
 * localStorage is written once instead of 120 times a second.
 */
export function Divider({
  label,
  onDrag,
  onDragEnd,
  onNudge,
  onSet,
  value,
  min,
  max,
  valueText,
}: {
  label: string;
  onDrag: (clientX: number) => void;
  onDragEnd?: () => void;
  onNudge: (dx: number) => void;
  /** Home and End: set the width outright. */
  onSet?: (value: number) => void;
  value: number;
  min: number;
  max: number;
  valueText?: string;
}) {
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add('dragging');
    let rafId: number | null = null;
    let pendingX: number | null = null;
    let flushedX: number | null = null;
    const flushDrag = () => {
      if (pendingX !== null && pendingX !== flushedX) {
        flushedX = pendingX;
        onDrag(pendingX);
      }
    };
    const move = (ev: PointerEvent) => {
      pendingX = ev.clientX;
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        flushDrag();
      });
    };
    const end = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      flushDrag();
      document.body.classList.remove('dragging');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      el.removeEventListener('lostpointercapture', end);
      onDragEnd?.();
      window.dispatchEvent(new Event('latism:drag-end'));
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (onSet && (e.key === 'Home' || e.key === 'End')) {
      e.preventDefault();
      onSet(e.key === 'Home' ? min : max);
      return;
    }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    onNudge((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 80 : 20));
  };
  return (
    <div
      className="divider"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(max)}
      aria-valuetext={valueText}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  );
}
