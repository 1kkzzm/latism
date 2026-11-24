/** Notes, wikilinks and how a link finds its note. */

export const isNote = (path: string) => /\.md$/i.test(path);
export const isImage = (path: string) => /\.(png|jpe?g|gif|svg|webp|bmp|avif)$/i.test(path);

const base = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const dirOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** "folder/My note.md" -> "My note". Other files keep their extension. */
export const noteName = (path: string) => (isNote(path) ? base(path).slice(0, -3) : base(path));

export interface Wikilink {
  target: string;
  heading: string | null;
  alias: string | null;
}

/** Splits the inside of [[...]]: "target#heading|alias". */
export function parseWikilink(inner: string): Wikilink {
  let rest = inner;
  let alias: string | null = null;
  const bar = rest.indexOf('|');
  if (bar !== -1) {
    alias = rest.slice(bar + 1).trim() || null;
    rest = rest.slice(0, bar);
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
 * Finds the file a link points to. "Name" matches any note called Name (the one closest to the
 * linking note wins, then the shortest path); "folder/Name" matches that path from the vault root
 * or from the linking note's folder. Embeds may name any file, so "image.png" matches too.
 */
export function resolveLink(target: string, files: string[], from?: string | null): string | null {
  const t = target.trim().replace(/^\.\//, '').replace(/^\/+/, '');
  if (!t) return null;
  const lower = t.toLowerCase();
  const wanted = [lower, `${lower}.md`];
  if (t.includes('/')) {
    const fromDir = from ? dirOf(from) : '';
    const rel = fromDir ? `${fromDir}/${t}`.toLowerCase() : null;
    return (
      files.find((f) => wanted.includes(f.toLowerCase())) ??
      (rel ? files.find((f) => [rel, `${rel}.md`].includes(f.toLowerCase())) : undefined) ??
      // A partial path ("sub/Name") may sit in a deeper folder.
      files.find((f) => wanted.some((w) => f.toLowerCase().endsWith(`/${w}`))) ??
      null
    );
  }
  const matches = files.filter((f) => wanted.includes(base(f).toLowerCase()));
  if (matches.length <= 1) return matches[0] ?? null;
  const fromDir = from ? dirOf(from) : null;
  return (
    matches.find((f) => fromDir !== null && dirOf(f) === fromDir) ??
    [...matches].sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length || (a < b ? -1 : 1))[0]
  );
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
  const parts = (decoded.startsWith('/') ? [] : dirOf(from).split('/').filter(Boolean));
  for (const part of decoded.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.length ? parts.join('/') : null;
}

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
    if (m) out.push({ level: m[1].length, text: m[2].replace(/[*_`]|\[\[|\]\]/g, ''), line: i + 1 });
  });
  return out;
}

/** Ranks names for the quick switcher: every query character in order, earlier and tighter is better. */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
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
