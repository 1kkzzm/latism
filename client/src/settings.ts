import { useSyncExternalStore } from 'react';

export type AccentPreset = 'proof' | 'emerald' | 'burgundy' | 'amber' | 'plum' | 'slate' | 'custom';
export type SurfaceTone = 'editorial' | 'pure' | 'sepia';

export interface UserSettings {
  accentPreset: AccentPreset;
  customAccent: string;
  surface: SurfaceTone;
  editorFontSize: number;
  editorLineHeight: number;
  editorWordWrap: boolean;
  editorTabSize: 2 | 4;
  liveLint: boolean;
  rankSuggestionsByUsage: boolean;
}

export const ACCENT_PRESETS: readonly {
  id: Exclude<AccentPreset, 'custom'>;
  label: string;
  lightHex: string;
  darkHex: string;
}[] = [
  { id: 'proof', label: 'Proof Blue', lightHex: '#2f4fb3', darkHex: '#93a8ff' },
  { id: 'emerald', label: 'Botanical', lightHex: '#1f6f54', darkHex: '#5fd1a5' },
  { id: 'burgundy', label: 'Claret', lightHex: '#9b2c43', darkHex: '#f08ca0' },
  { id: 'amber', label: 'Amber Ink', lightHex: '#9c5b14', darkHex: '#efb366' },
  { id: 'plum', label: 'Royal Plum', lightHex: '#6b429a', darkHex: '#be9cf2' },
  { id: 'slate', label: 'Monochrome', lightHex: '#3c4352', darkHex: '#b4bccb' },
];

export const SURFACE_TONES: readonly { id: SurfaceTone; label: string }[] = [
  { id: 'editorial', label: 'Warm Paper' },
  { id: 'pure', label: 'Crisp' },
  { id: 'sepia', label: 'Archival Sepia' },
];

export const DEFAULT_SETTINGS: UserSettings = {
  accentPreset: 'proof',
  customAccent: '#2f4fb3',
  surface: 'editorial',
  editorFontSize: 14,
  editorLineHeight: 1.65,
  editorWordWrap: true,
  editorTabSize: 2,
  liveLint: true,
  rankSuggestionsByUsage: true,
};

const KEY = 'latism:settings';
const VALID_ACCENTS = new Set<string>(['proof', 'emerald', 'burgundy', 'amber', 'plum', 'slate', 'custom']);
const VALID_SURFACES = new Set<string>(['editorial', 'pure', 'sepia']);
const VALID_LINE_HEIGHTS = [1.45, 1.65, 1.85] as const;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function sanitizeSettings(raw: unknown): UserSettings {
  const s = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const accentPreset = typeof s.accentPreset === 'string' && VALID_ACCENTS.has(s.accentPreset)
    ? (s.accentPreset as AccentPreset)
    : DEFAULT_SETTINGS.accentPreset;
  const customAccent = typeof s.customAccent === 'string' && HEX_COLOR_RE.test(s.customAccent.trim())
    ? s.customAccent.trim().toLowerCase()
    : DEFAULT_SETTINGS.customAccent;
  const surface = typeof s.surface === 'string' && VALID_SURFACES.has(s.surface)
    ? (s.surface as SurfaceTone)
    : DEFAULT_SETTINGS.surface;

  const parsedSize = typeof s.editorFontSize === 'number' ? Math.round(s.editorFontSize) : DEFAULT_SETTINGS.editorFontSize;
  const editorFontSize = Number.isFinite(parsedSize)
    ? Math.min(20, Math.max(12, parsedSize))
    : DEFAULT_SETTINGS.editorFontSize;

  const editorLineHeight = typeof s.editorLineHeight === 'number' &&
    VALID_LINE_HEIGHTS.some((h) => Math.abs(h - (s.editorLineHeight as number)) < 0.01)
    ? VALID_LINE_HEIGHTS.find((h) => Math.abs(h - (s.editorLineHeight as number)) < 0.01)!
    : DEFAULT_SETTINGS.editorLineHeight;

  const editorWordWrap = typeof s.editorWordWrap === 'boolean' ? s.editorWordWrap : DEFAULT_SETTINGS.editorWordWrap;
  const editorTabSize = s.editorTabSize === 4 ? 4 : 2;
  const liveLint = typeof s.liveLint === 'boolean' ? s.liveLint : DEFAULT_SETTINGS.liveLint;
  const rankSuggestionsByUsage = typeof s.rankSuggestionsByUsage === 'boolean'
    ? s.rankSuggestionsByUsage
    : DEFAULT_SETTINGS.rankSuggestionsByUsage;

  return {
    accentPreset,
    customAccent,
    surface,
    editorFontSize,
    editorLineHeight,
    editorWordWrap,
    editorTabSize,
    liveLint,
    rankSuggestionsByUsage,
  };
}

function readSettings(): UserSettings {
  if (typeof localStorage === 'undefined') return DEFAULT_SETTINGS;
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? sanitizeSettings(JSON.parse(raw)) : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function applySettingsToDom(s: UserSettings): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.surface = s.surface;
  if (s.accentPreset === 'proof') {
    delete root.dataset.accent;
    root.style.removeProperty('--custom-accent');
  } else {
    root.dataset.accent = s.accentPreset;
    if (s.accentPreset === 'custom') root.style.setProperty('--custom-accent', s.customAccent);
    else root.style.removeProperty('--custom-accent');
  }
  root.style.setProperty('--editor-font-size', `${s.editorFontSize}px`);
  root.style.setProperty('--editor-line-height', String(s.editorLineHeight));
}

let current: UserSettings = readSettings();
const listeners = new Set<() => void>();
applySettingsToDom(current);

export const getSettings = (): UserSettings => current;

export function updateSettings(patch: Partial<UserSettings>): UserSettings {
  current = sanitizeSettings({ ...current, ...patch });
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(KEY, JSON.stringify(current));
    } catch {
      /* storage quota or blocked */
    }
  }
  applySettingsToDom(current);
  listeners.forEach((l) => l());
  return current;
}

export function resetSettings(): UserSettings {
  current = { ...DEFAULT_SETTINGS };
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
  }
  applySettingsToDom(current);
  listeners.forEach((l) => l());
  return current;
}

export function useSettings(): UserSettings {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}
