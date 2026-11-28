import { useSyncExternalStore } from 'react';

/** Light or dark interface. */
export type Appearance = 'light' | 'dark';

const KEY = 'latex-studio:appearance';
const listeners = new Set<() => void>();

function read(): Appearance {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'light' || v === 'dark') return v;
  } catch {
    /* storage blocked */
  }
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

let current: Appearance = read();

/** index.html applies the initial value before the first paint; this keeps it in sync afterwards. */
function apply(a: Appearance) {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = a;
  }
}

apply(current);

export function setAppearance(a: Appearance) {
  current = a;
  try {
    localStorage.setItem(KEY, a);
  } catch {
    /* storage full or blocked */
  }
  apply(a);
  listeners.forEach((l) => l());
}

export const getAppearance = (): Appearance => current;

export function onAppearanceChange(cb: (a: Appearance) => void): () => void {
  const listener = () => cb(current);
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const nextAppearance = (a: Appearance): Appearance => (a === 'dark' ? 'light' : 'dark');

export function useAppearance(): Appearance {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}
