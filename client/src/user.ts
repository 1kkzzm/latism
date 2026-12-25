import { useSyncExternalStore } from 'react';

export interface LocalUser {
  clientId: string;
  name: string;
  color: string;
}

export const USER_COLORS = ['#e6194b', '#2b8736', '#4363d8', '#b65f21', '#911eb4', '#068484', '#d6336c', '#7a6a00', '#1f77b4', '#9a6324'] as const;

/**
 * The colour a person is shown in. White letters stand on it, so one that is too light is taken down,
 * keeping its hue, until they read at 4.5:1. The colours above are unchanged by this.
 */
export function personColor(hex: string): string {
  const rgb = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  const most = 1.05 / 4.5 - 0.05;
  if (luminance <= most) return hex.toLowerCase();
  const channel = (v: number) => Math.floor(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
  return `#${rgb.map((v) => channel((v * most) / luminance).toString(16).padStart(2, '0')).join('')}`;
}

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
