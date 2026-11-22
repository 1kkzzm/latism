import { useSyncExternalStore } from 'react';

/** Light or dark interface. "system" follows the operating system setting. */
export type Appearance = 'system' | 'light' | 'dark';

const KEY = 'latex-studio:appearance';
const ORDER: Appearance[] = ['system', 'light', 'dark'];
const listeners = new Set<() => void>();

function read(): Appearance {
  const v = localStorage.getItem(KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
}

let current = read();

/** index.html applies the stored value before the first paint; this keeps it in sync afterwards. */
function apply(a: Appearance) {
  if (a === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = a;
}

export function setAppearance(a: Appearance) {
  current = a;
  if (a === 'system') localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, a);
  apply(a);
  listeners.forEach((l) => l());
}

export const nextAppearance = (a: Appearance) => ORDER[(ORDER.indexOf(a) + 1) % ORDER.length];

export function useAppearance(): Appearance {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}
