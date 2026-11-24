/**
 * Draggable divider: reports pointer x while dragging and calls `onDragEnd` once released so
 * localStorage is written once instead of 120 times a second.
 */
export function Divider({
  label,
  onDrag,
  onDragEnd,
  onNudge,
}: {
  label: string;
  onDrag: (clientX: number) => void;
  onDragEnd?: () => void;
  onNudge: (dx: number) => void;
}) {
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add('dragging');
    const move = (ev: PointerEvent) => onDrag(ev.clientX);
    const end = () => {
      document.body.classList.remove('dragging');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      el.removeEventListener('lostpointercapture', end);
      onDragEnd?.();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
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
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  );
}
