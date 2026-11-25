import type { Completion } from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';
import { sanitizeSettings } from '../settings';

export type UsageCategory = 'cmd' | 'env' | 'pkg' | 'slash' | 'ref' | 'cite' | 'file' | 'link';

interface UsageEntry {
  count: number;
  lastUsed: number;
}

const STORAGE_KEY = 'latism:completion-usage';
const MAX_ENTRIES = 500;
const DAY_MS = 86_400_000;

function loadUsage(): Record<string, UsageEntry> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, UsageEntry> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (
        v &&
        typeof v === 'object' &&
        typeof (v as UsageEntry).count === 'number' &&
        (v as UsageEntry).count > 0 &&
        typeof (v as UsageEntry).lastUsed === 'number'
      ) {
        out[k] = { count: (v as UsageEntry).count, lastUsed: (v as UsageEntry).lastUsed };
      }
    }
    return out;
  } catch {
    return {};
  }
}

let cache: Record<string, UsageEntry> | null = null;
const store = () => (cache ??= loadUsage());

function persistUsage(map: Record<string, UsageEntry>) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* storage quota or blocked */
  }
}

function shouldRankByUsage(): boolean {
  if (typeof localStorage === 'undefined') return true;
  try {
    const raw = localStorage.getItem('latism:settings');
    if (!raw) return true;
    return sanitizeSettings(JSON.parse(raw)).rankSuggestionsByUsage;
  } catch {
    return true;
  }
}

function pruneIfNeeded(map: Record<string, UsageEntry>) {
  const keys = Object.keys(map);
  if (keys.length <= MAX_ENTRIES) return;
  keys.sort((a, b) => map[a].count - map[b].count || map[a].lastUsed - map[b].lastUsed);
  for (const k of keys.slice(0, keys.length - MAX_ENTRIES)) {
    delete map[k];
  }
}

export function recordUsage(category: UsageCategory, label: string, now = Date.now()): void {
  if (!label) return;
  const map = store();
  const key = `${category}:${label}`;
  const prev = map[key];
  map[key] = { count: (prev?.count ?? 0) + 1, lastUsed: now };
  pruneIfNeeded(map);
  persistUsage(map);
}

export function usageBoost(category: UsageCategory, label: string, maxBoost = 40, now = Date.now()): number {
  if (!shouldRankByUsage()) return 0;
  const entry = store()[`${category}:${label}`];
  if (!entry || entry.count <= 0) return 0;
  const freq = Math.min(maxBoost - 4, Math.round(Math.log2(entry.count + 1) * 10));
  const ageDays = Math.max(0, (now - entry.lastUsed) / DAY_MS);
  const recency = ageDays < 7 ? Math.round(((7 - ageDays) / 7) * 4) : 0;
  return Math.min(maxBoost, freq + recency);
}

export function resetCompletionUsage(): void {
  cache = {};
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

export function withUsageBoost(
  category: UsageCategory,
  item: Completion,
  baseBoost = item.boost ?? 0,
  maxBoost = 40,
  usageKey = item.label,
): Completion {
  const boost = Math.min(95, baseBoost + usageBoost(category, usageKey, maxBoost));
  const origApply = item.apply;
  return {
    ...item,
    boost,
    apply(view: EditorView, completion: Completion, from: number, to: number) {
      recordUsage(category, usageKey);
      if (typeof origApply === 'function') {
        origApply(view, completion, from, to);
        return;
      }
      const text = typeof origApply === 'string' ? origApply : completion.label;
      view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
        userEvent: 'input.complete',
      });
    },
  };
}
