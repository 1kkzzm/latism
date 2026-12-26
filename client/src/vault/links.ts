/** Notes, wikilinks, fast link resolution and accent-insensitive fuzzy matching. */

export const isNote = (path: string) => /\.md$/i.test(path);
export const isImage = (path: string) => /\.(png|jpe?g|gif|svg|webp|bmp|avif)$/i.test(path);
export const isPdf = (path: string) => /\.pdf$/i.test(path);

/** Parses `page=N` or `N` from a wikilink heading (`#page=4` / `#4`), returning a 1-based page number or null. */
export function parsePdfPageHeading(heading: string | null | undefined): number | null {
  const m = /^\s*(?:page=)?(\d+)\s*$/i.exec(heading ?? '');
  if (!m) return null;
  const page = Number(m[1]);
  return Number.isSafeInteger(page) && page >= 1 ? page : null;
}

const base = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const dirOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** "folder/My note.md" -> "My note". Other files keep their extension. */
export const noteName = (path: string) => (isNote(path) ? base(path).slice(0, -3) : base(path));

/** Lowercase without accents/diacritics, so "ke hoach" matches "Kế hoạch" and "dang" matches "Đặng". */
export function foldText(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'd').toLowerCase();
}

export interface Wikilink {
  target: string;
  heading: string | null;
  alias: string | null;
}

/** Splits the inside of [[...]]: "target#heading|alias". */
export function parseWikilink(inner: string): Wikilink {
  let rest = inner;
  let alias: string | null;
  const bar = rest.indexOf('|');
  if (bar !== -1) {
    alias = rest.slice(bar + 1).trim() || null;
    rest = rest.slice(0, bar);
  } else {
    alias = null;
  }
  let heading: string | null = null;
  const hash = rest.indexOf('#');
  if (hash !== -1) {
    heading = rest.slice(hash + 1).trim() || null;
    rest = rest.slice(0, hash);
  }
  return { target: rest.trim(), heading, alias };
}

/** The text a link shows: its alias, else the target's name. */
export const linkLabel = (l: Wikilink) => l.alias ?? (l.target ? noteName(l.target) : (l.heading ?? ''));

/**
 * Pre-indexed link resolver: turns repeated `resolveLink` lookups during live preview and backlink
 * rendering from O(files) per link into O(1) Map lookups.
 */
export function buildLinkResolver(files: string[]): (target: string, from?: string | null) => string | null {
  const byExact = new Map<string, string>();
  const byBase = new Map<string, string[]>();
  const lowerFiles = files.map((f) => ({ raw: f, lower: f.toLowerCase() }));

  for (const { raw, lower } of lowerFiles) {
    if (!byExact.has(lower)) byExact.set(lower, raw);
    const b = base(lower);
    let list = byBase.get(b);
    if (!list) byBase.set(b, (list = []));
    list.push(raw);
  }

  for (const list of byBase.values()) {
    if (list.length > 1) {
      list.sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length || (a < b ? -1 : 1));
    }
  }

  return (target: string, from?: string | null): string | null => {
    const t = target.trim().replace(/^\.\//, '').replace(/^\/+/, '');
    if (!t) return null;
    const lower = t.toLowerCase();
    const lowerMd = `${lower}.md`;

    if (t.includes('/')) {
      const exact = byExact.get(lower) ?? byExact.get(lowerMd);
      if (exact) return exact;
      const fromDir = from ? dirOf(from).toLowerCase() : '';
      if (fromDir) {
        const rel = byExact.get(`${fromDir}/${lower}`) ?? byExact.get(`${fromDir}/${lowerMd}`);
        if (rel) return rel;
      }
      const sufA = `/${lower}`;
      const sufB = `/${lowerMd}`;
      return lowerFiles.find((f) => f.lower.endsWith(sufA) || f.lower.endsWith(sufB))?.raw ?? null;
    }

    const matches = [...(byBase.get(lower) ?? []), ...(lower.endsWith('.md') ? [] : (byBase.get(lowerMd) ?? []))];
    if (matches.length <= 1) return matches[0] ?? null;
    const fromDir = from ? dirOf(from) : null;
    if (fromDir !== null) {
      const sameDir = matches.find((f) => dirOf(f) === fromDir);
      if (sameDir) return sameDir;
    }
    return [...matches].sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length || (a < b ? -1 : 1))[0];
  };
}

/** Convenience wrapper when a pre-built resolver is not held. */
export function resolveLink(target: string, files: string[], from?: string | null): string | null {
  return buildLinkResolver(files)(target, from);
}

/** Where a link to a note that does not exist yet creates it: at the vault root, as "<target>.md". */
export function newNotePath(target: string): string {
  const t = target.trim().replace(/^\/+/, '');
  return isNote(t) ? t : `${t}.md`;
}

/** A relative path from a Markdown link or image, against the note it is written in. */
export function resolveRelative(href: string, from: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || href.startsWith('//')) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(href.split(/[?#]/)[0]);
  } catch {
    return null;
  }
  const parts = decoded.startsWith('/') ? [] : dirOf(from).split('/').filter(Boolean);
  for (const part of decoded.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.length ? parts.join('/') : null;
}

/** The text without the marks of its highlights, for outlines, snippets and counts. */
export const stripHighlights = (text: string) => text.replace(/(?<!=)==(?=[^\s=])((?:(?!==)[^])*[^\s=])==(?!=)/g, '$1');

export interface Heading {
  level: number;
  text: string;
  line: number;
}

/** ATX headings ("## Title") outside fenced code, for the outline. */
export function headingsOf(text: string): Heading[] {
  const out: Heading[] = [];
  let fence: string | null = null;
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/\r$/, '');
    const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) {
      fence = fence ? null : mark;
      return;
    }
    if (fence) return;
    const m = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) out.push({ level: m[1].length, text: stripHighlights(m[2]).replace(/[*_`]|\[\[|\]\]/g, ''), line: i + 1 });
  });
  return out;
}

/** Ranks names for the quick switcher (case- and accent-insensitive). */
export function fuzzyScore(query: string, text: string): number | null {
  const q = foldText(query);
  const t = foldText(text);
  if (!q) return 0;
  const direct = t.indexOf(q);
  if (direct !== -1) return 1000 - direct * 2 - (t.length - q.length) * 0.1 + (direct === 0 ? 200 : 0);
  let score = 0;
  let last = -1;
  for (const ch of q) {
    const i = t.indexOf(ch, last + 1);
    if (i === -1) return null;
    score += i === last + 1 ? 5 : 1;
    last = i;
  }
  return score - t.length * 0.05;
}
