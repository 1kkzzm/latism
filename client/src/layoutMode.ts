import { useSyncExternalStore } from 'react';

/**
 * How a phone or tablet lays the app out: its own mobile layout, or the desktop one, set 1280 px wide and
 * zoomed out to fit (pinch to zoom in). Kept per device, so choosing desktop on a phone leaves the computer as it is.
 */
export type LayoutMode = 'mobile' | 'desktop';

const KEY = 'latism:layout';
const DESKTOP_WIDTH = 1280;
const listeners = new Set<() => void>();

function read(): LayoutMode {
  try {
    return localStorage.getItem(KEY) === 'desktop' ? 'desktop' : 'mobile';
  } catch {
    return 'mobile';
  }
}

let current: LayoutMode = read();

function apply(mode: LayoutMode) {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!meta) return;
  meta.content = mode === 'desktop' ? `width=${DESKTOP_WIDTH}` : 'width=device-width, initial-scale=1.0';
}

apply(current);

export function setLayoutMode(mode: LayoutMode): void {
  current = mode;
  try {
    localStorage.setItem(KEY, mode);
  } catch {
    /* storage blocked */
  }
  apply(mode);
  listeners.forEach((l) => l());
}

export function useLayoutMode(): LayoutMode {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}

/** A touch screen: the only devices where the layout choice does anything. */
export const isTouchDevice = () => typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
