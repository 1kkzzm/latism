import { useSyncExternalStore } from 'react';
import { getAppearance, onAppearanceChange } from './appearance';
import {
  SYNTAX_COLOR_KEYS,
  resolveSyntaxCssVars,
  type SyntaxColorOverrides,
  type SyntaxPreset,
} from './editor/syntaxThemes';

export type AccentPreset = 'proof' | 'emerald' | 'burgundy' | 'amber' | 'plum' | 'slate' | 'custom';
export type SurfaceTone = 'editorial' | 'pure' | 'sepia';
export type MarkdownWidthPreset = 'standard' | 'wide' | 'full' | 'custom';
export type NoteFont = 'latin-modern' | 'literata' | 'source-serif' | 'inter' | 'source-sans' | 'mono' | 'system' | 'custom';
export type NoteAlign = 'left' | 'justify';

export const MARKDOWN_WIDTH_MIN = 600;
export const MARKDOWN_WIDTH_MAX = 1800;

export const MARKDOWN_WIDTH_PRESETS: readonly {
  id: Exclude<MarkdownWidthPreset, 'custom'>;
  label: string;
  px: number | null;
}[] = [
  { id: 'standard', label: 'Standard', px: 760 },
  { id: 'wide', label: 'Wide', px: 1080 },
  { id: 'full', label: 'Full', px: null },
];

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
  markdownWidth: MarkdownWidthPreset;
  markdownWidthPx: number;
  noteFont: NoteFont;
  noteCustomFont: string;
  noteFontSize: number;
  noteLineHeight: number;
  noteAlign: NoteAlign;
  syntaxPreset: SyntaxPreset;
  syntaxDistinctBrackets: boolean;
  syntaxMathTint: boolean;
  syntaxTextArgTint: boolean;
  syntaxBoldTokens: boolean;
  syntaxColorsLight: SyntaxColorOverrides;
  syntaxColorsDark: SyntaxColorOverrides;
}

export const NOTE_FONT_SIZE_MIN = 14;
export const NOTE_FONT_SIZE_MAX = 24;

/** Faces for Markdown notes. Literata, Source Serif 4 and Inter are bundled (with Vietnamese); the rest are already loaded or local. */
export const NOTE_FONTS: readonly { id: Exclude<NoteFont, 'custom'>; label: string; hint: string; stack: string }[] = [
  { id: 'latin-modern', label: 'Latin Modern', hint: 'TeX serif', stack: "'Latin Modern Roman', 'Times New Roman', serif" },
  { id: 'literata', label: 'Literata', hint: 'Book serif', stack: "'Literata Variable', Georgia, serif" },
  { id: 'source-serif', label: 'Source Serif', hint: 'Modern serif', stack: "'Source Serif 4 Variable', Georgia, serif" },
  { id: 'inter', label: 'Inter', hint: 'Neutral sans', stack: "'Inter Variable', system-ui, sans-serif" },
  { id: 'source-sans', label: 'Source Sans', hint: 'Humanist sans', stack: "'Source Sans 3', system-ui, sans-serif" },
  { id: 'mono', label: 'Mono', hint: 'JetBrains Mono', stack: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace" },
  { id: 'system', label: 'System', hint: 'Your OS font', stack: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" },
];

export const NOTE_LINE_HEIGHTS: readonly { value: number; label: string }[] = [
  { value: 1.45, label: 'Compact' },
  { value: 1.6, label: 'Balanced' },
  { value: 1.8, label: 'Relaxed' },
];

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
  markdownWidth: 'standard',
  markdownWidthPx: 760,
  noteFont: 'latin-modern',
  noteCustomFont: '',
  noteFontSize: 17,
  noteLineHeight: 1.6,
  noteAlign: 'left',
  syntaxPreset: 'editorial',
  syntaxDistinctBrackets: true,
  syntaxMathTint: true,
  syntaxTextArgTint: false,
  syntaxBoldTokens: false,
  syntaxColorsLight: {},
  syntaxColorsDark: {},
};

const KEY = 'latism:settings';
const VALID_ACCENTS = new Set<string>(['proof', 'emerald', 'burgundy', 'amber', 'plum', 'slate', 'custom']);
const VALID_SURFACES = new Set<string>(['editorial', 'pure', 'sepia']);
const VALID_SYNTAX_PRESETS = new Set<string>(['editorial', 'overleaf', 'prism', 'minimal']);
const VALID_LINE_HEIGHTS = [1.45, 1.65, 1.85] as const;
const VALID_MD_WIDTHS = new Set<string>(['standard', 'wide', 'full', 'custom']);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const VALID_NOTE_FONTS = new Set<string>([...NOTE_FONTS.map((f) => f.id), 'custom']);

function sanitizeColorOverrides(raw: unknown): SyntaxColorOverrides {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const out: SyntaxColorOverrides = {};
  for (const key of SYNTAX_COLOR_KEYS) {
    const val = obj[key];
    if (typeof val === 'string' && HEX_COLOR_RE.test(val.trim())) {
      out[key] = val.trim().toLowerCase();
    }
  }
  return out;
}

/** A local font family name: letters, digits, spaces, dots and dashes only, so it is safe inside a CSS string. */
export function cleanFontName(raw: string): string {
  return raw.replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 60);
}

export function noteFontStack(s: Pick<UserSettings, 'noteFont' | 'noteCustomFont'>): string {
  if (s.noteFont === 'custom') {
    return s.noteCustomFont ? `'${s.noteCustomFont}', ${NOTE_FONTS[0].stack}` : NOTE_FONTS[0].stack;
  }
  return (NOTE_FONTS.find((f) => f.id === s.noteFont) ?? NOTE_FONTS[0]).stack;
}

export function markdownMaxWidthCss(s: Pick<UserSettings, 'markdownWidth' | 'markdownWidthPx'>): string {
  if (s.markdownWidth === 'full') return '100%';
  if (s.markdownWidth === 'wide') return '1080px';
  if (s.markdownWidth === 'custom') return `${s.markdownWidthPx}px`;
  return '760px';
}

export function markdownWidthLabel(s: Pick<UserSettings, 'markdownWidth' | 'markdownWidthPx'>): string {
  if (s.markdownWidth === 'full') return 'Full';
  if (s.markdownWidth === 'wide') return 'Wide';
  if (s.markdownWidth === 'custom') return `${s.markdownWidthPx}px`;
  return 'Standard';
}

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

  const markdownWidth = typeof s.markdownWidth === 'string' && VALID_MD_WIDTHS.has(s.markdownWidth)
    ? (s.markdownWidth as MarkdownWidthPreset)
    : DEFAULT_SETTINGS.markdownWidth;
  const parsedMdPx = typeof s.markdownWidthPx === 'number' ? Math.round(s.markdownWidthPx) : DEFAULT_SETTINGS.markdownWidthPx;
  const markdownWidthPx = Number.isFinite(parsedMdPx)
    ? Math.min(MARKDOWN_WIDTH_MAX, Math.max(MARKDOWN_WIDTH_MIN, parsedMdPx))
    : DEFAULT_SETTINGS.markdownWidthPx;

  const noteFont = typeof s.noteFont === 'string' && VALID_NOTE_FONTS.has(s.noteFont)
    ? (s.noteFont as NoteFont)
    : DEFAULT_SETTINGS.noteFont;
  const noteCustomFont = typeof s.noteCustomFont === 'string' ? cleanFontName(s.noteCustomFont) : '';
  const parsedNoteSize = typeof s.noteFontSize === 'number' ? Math.round(s.noteFontSize) : DEFAULT_SETTINGS.noteFontSize;
  const noteFontSize = Number.isFinite(parsedNoteSize)
    ? Math.min(NOTE_FONT_SIZE_MAX, Math.max(NOTE_FONT_SIZE_MIN, parsedNoteSize))
    : DEFAULT_SETTINGS.noteFontSize;
  const noteLineHeight = typeof s.noteLineHeight === 'number'
    ? (NOTE_LINE_HEIGHTS.find((h) => Math.abs(h.value - (s.noteLineHeight as number)) < 0.01)?.value ?? DEFAULT_SETTINGS.noteLineHeight)
    : DEFAULT_SETTINGS.noteLineHeight;
  const noteAlign: NoteAlign = s.noteAlign === 'justify' ? 'justify' : 'left';
  const syntaxPreset = typeof s.syntaxPreset === 'string' && VALID_SYNTAX_PRESETS.has(s.syntaxPreset)
    ? (s.syntaxPreset as SyntaxPreset)
    : DEFAULT_SETTINGS.syntaxPreset;
  const syntaxDistinctBrackets = typeof s.syntaxDistinctBrackets === 'boolean'
    ? s.syntaxDistinctBrackets
    : DEFAULT_SETTINGS.syntaxDistinctBrackets;
  const syntaxMathTint = typeof s.syntaxMathTint === 'boolean'
    ? s.syntaxMathTint
    : DEFAULT_SETTINGS.syntaxMathTint;
  const syntaxTextArgTint = typeof s.syntaxTextArgTint === 'boolean'
    ? s.syntaxTextArgTint
    : DEFAULT_SETTINGS.syntaxTextArgTint;
  const syntaxBoldTokens = typeof s.syntaxBoldTokens === 'boolean'
    ? s.syntaxBoldTokens
    : DEFAULT_SETTINGS.syntaxBoldTokens;
  const syntaxColorsLight = sanitizeColorOverrides(s.syntaxColorsLight);
  const syntaxColorsDark = sanitizeColorOverrides(s.syntaxColorsDark);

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
    markdownWidth,
    markdownWidthPx,
    noteFont,
    noteCustomFont,
    noteFontSize,
    noteLineHeight,
    noteAlign,
    syntaxPreset,
    syntaxDistinctBrackets,
    syntaxMathTint,
    syntaxTextArgTint,
    syntaxBoldTokens,
    syntaxColorsLight,
    syntaxColorsDark,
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
  root.style.setProperty('--md-max-width', markdownMaxWidthCss(s));
  root.style.setProperty('--note-font', noteFontStack(s));
  root.style.setProperty('--note-font-size', `${s.noteFontSize}px`);
  root.style.setProperty('--note-line-height', String(s.noteLineHeight));
  root.style.setProperty('--note-align', s.noteAlign);
  const synVars = resolveSyntaxCssVars(s, getAppearance());
  for (const [k, v] of Object.entries(synVars)) {
    root.style.setProperty(k, v);
  }
}

/** Restores custom syntax overrides for one mode, or resets all syntax preferences when mode is omitted. */
export function resetSyntaxSettings(mode?: 'light' | 'dark'): UserSettings {
  if (mode === 'light') return updateSettings({ syntaxColorsLight: {} });
  if (mode === 'dark') return updateSettings({ syntaxColorsDark: {} });
  return updateSettings({
    syntaxPreset: DEFAULT_SETTINGS.syntaxPreset,
    syntaxDistinctBrackets: DEFAULT_SETTINGS.syntaxDistinctBrackets,
    syntaxMathTint: DEFAULT_SETTINGS.syntaxMathTint,
    syntaxTextArgTint: DEFAULT_SETTINGS.syntaxTextArgTint,
    syntaxBoldTokens: DEFAULT_SETTINGS.syntaxBoldTokens,
    syntaxColorsLight: {},
    syntaxColorsDark: {},
  });
}

/** Puts every note display setting back to its default, leaving theme and editor settings alone. */
export function resetNoteDisplay(): UserSettings {
  return updateSettings({
    noteFont: DEFAULT_SETTINGS.noteFont,
    noteCustomFont: DEFAULT_SETTINGS.noteCustomFont,
    noteFontSize: DEFAULT_SETTINGS.noteFontSize,
    noteLineHeight: DEFAULT_SETTINGS.noteLineHeight,
    noteAlign: DEFAULT_SETTINGS.noteAlign,
    markdownWidth: DEFAULT_SETTINGS.markdownWidth,
    markdownWidthPx: DEFAULT_SETTINGS.markdownWidthPx,
  });
}

let current: UserSettings = readSettings();
const listeners = new Set<() => void>();
applySettingsToDom(current);
onAppearanceChange(() => applySettingsToDom(current));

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
