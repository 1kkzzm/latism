import { useEffect, useRef } from 'react';

type KeyHandler = (e: KeyboardEvent) => void;

const layers: { onKey: KeyHandler }[] = [];
// Listens from the moment this module loads, so it hears a key before the dialogs and pages that add
// their listeners later: Escape in an open menu must not also close what is underneath.
window.addEventListener('keydown', (e) => layers[layers.length - 1]?.onKey(e), true);

/** While `open` is set, keys go to `onKey` first. The layer opened last wins. */
export function useKeyLayer(open: unknown, onKey: KeyHandler) {
  const latest = useRef(onKey);
  latest.current = onKey;
  useEffect(() => {
    if (!open) return;
    const layer = { onKey: (e: KeyboardEvent) => latest.current(e) };
    layers.push(layer);
    return () => void layers.splice(layers.indexOf(layer), 1);
  }, [open]);
}

/** Stops a key that has been dealt with from reaching anything else. */
export function takeKey(e: KeyboardEvent) {
  e.preventDefault();
  e.stopImmediatePropagation();
}

/**
 * Keyboard behaviour of an open menu: focus goes in, arrows, Home and End move, Escape and Tab close it
 * and give focus back to where it came from. A press outside closes it and leaves focus alone.
 */
export function useMenuKeys(
  open: unknown,
  options: {
    menu: () => HTMLElement | null | undefined;
    /** Presses in here are not outside; the menu itself unless its button belongs to it too. */
    inside?: () => HTMLElement | null | undefined;
    opener: () => HTMLElement | null | undefined;
    close: () => void;
    focus?: FocusOptions;
    /** For the focus on open, when it should differ. */
    openFocus?: FocusOptions;
  },
) {
  const latest = useRef(options);
  latest.current = options;
  const items = () => [
    ...(latest.current.menu()?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])') ?? []),
  ];

  useKeyLayer(open, (e) => {
    const { opener, close, focus } = latest.current;
    if (e.key === 'Escape') {
      takeKey(e);
      opener()?.focus(focus);
      close();
      return;
    }
    if (e.key === 'Tab') {
      // Not prevented: the browser moves on from the opener.
      opener()?.focus(focus);
      close();
      return;
    }
    const list = items();
    const i = list.indexOf(document.activeElement as HTMLElement);
    // Space presses a button by itself, but not a link.
    if (e.key === ' ' && list[i]?.tagName === 'A') {
      takeKey(e);
      list[i].click();
      return;
    }
    const to =
      e.key === 'ArrowDown'
        ? (i + 1) % list.length
        : e.key === 'ArrowUp'
          ? (i <= 0 ? list.length : i) - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? list.length - 1
              : null;
    if (to === null) return;
    takeKey(e);
    list[to]?.focus(focus);
  });

  useEffect(() => {
    if (!open) return;
    const list = items();
    (list.find((el) => el.getAttribute('aria-checked') === 'true') ?? list[0])?.focus(latest.current.openFocus ?? latest.current.focus);
    const onDown = (e: PointerEvent) => {
      const { inside, menu, close } = latest.current;
      if (!(inside ?? menu)()?.contains(e.target as Node)) close();
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);
}
