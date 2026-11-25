import { useSyncExternalStore } from 'react';

export interface LocalUser {
  clientId: string;
  name: string;
  color: string;
}

export const USER_COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#0aa5a5', '#d6336c', '#7a6a00', '#1f77b4', '#9a6324'] as const;
const KEY = 'latex-studio:user';

function load(): LocalUser {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '');
    if (saved?.clientId && saved?.color) return saved;
  } catch {
    /* first visit */
  }
  return {
    // crypto.randomUUID is unavailable on plain-http LAN addresses (not a secure context).
    clientId: Math.random().toString(36).slice(2) + Date.now().toString(36),
    name: '',
    color: USER_COLORS[Math.floor(Math.random() * USER_COLORS.length)],
  };
}

let current = load();
const listeners = new Set<() => void>();

export function setUserName(name: string) {
  current = { ...current, name: name.trim().slice(0, 40) };
  localStorage.setItem(KEY, JSON.stringify(current));
  listeners.forEach((l) => l());
}

export function setUserColor(color: string) {
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) return;
  current = { ...current, color: color.toLowerCase() };
  localStorage.setItem(KEY, JSON.stringify(current));
  listeners.forEach((l) => l());
}

export function useUser(): LocalUser {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}

export const displayName = (u: LocalUser) => u.name || 'Anonymous';
