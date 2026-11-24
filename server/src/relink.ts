/**
 * Keeps links pointing at the same note when a note, file or folder in a vault is renamed or moved.
 * Every link that found a moved file before the move is rewritten so it finds the file at its new
 * place, as are relative links inside the moved notes. Plain text matching only; nothing runs.
 */
import path from 'node:path';
import { editText, type TextEdit } from './collab.js';

const isNote = (p: string) => /\.md$/i.test(p);
const base = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const MAX_NOTE_CHARS = 2 * 1024 * 1024;

/** The same rules as the client's resolveLink: closest folder wins, then the shortest path. */
export function resolveLink(target: string, files: string[], from: string): string | null {
  const t = target.trim().replace(/^\.\//, '').replace(/^\/+/, '');
  if (!t) return null;
  const lower = t.toLowerCase();
  const wanted = [lower, `${lower}.md`];
  if (t.includes('/')) {
    const fromDir = dirOf(from);
    const rel = fromDir ? `${fromDir}/${t}`.toLowerCase() : null;
    return (
      files.find((f) => wanted.includes(f.toLowerCase())) ??
      (rel ? files.find((f) => [rel, `${rel}.md`].includes(f.toLowerCase())) : undefined) ??
      files.find((f) => wanted.some((w) => f.toLowerCase().endsWith(`/${w}`))) ??
      null
    );
  }
  const matches = files.filter((f) => wanted.includes(base(f).toLowerCase()));
  if (matches.length <= 1) return matches[0] ?? null;
  return (
    matches.find((f) => dirOf(f) === dirOf(from)) ??
    [...matches].sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length || (a < b ? -1 : 1))[0]
  );
}

/** A relative Markdown link against the note it is in, as the client resolves it. */
function resolveRelative(href: string, from: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(href);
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

/** The wikilink target to write so `note` finds `file`: its bare name when that is enough, else its path. */
function wikiTarget(file: string, note: string, files: string[], old: string): string {
  const keepExt = !isNote(file) || /\.md$/i.test(old);
  const strip = (p: string) => (keepExt ? p : p.slice(0, -3));
  if (!old.includes('/')) {
    const short = strip(base(file));
    if (resolveLink(short, files, note) === file) return short;
  }
  return strip(file);
}

/** A relative href from `note` to `file`, in the style of the href it replaces. */
function relativeHref(file: string, note: string, old: string, angled: boolean): string {
  const rel = old.startsWith('/') ? `/${file}` : path.posix.relative(dirOf(note) || '.', file) || base(file);
  return angled ? rel : rel.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
}

const WIKILINK = /!?\[\[([^[\]\n]*)\]\]/g;
const MD_LINK = /(!?\[[^\]\n]*\]\()(?:<([^>\n]+)>|([^)\s<>]+))(?=(?:\s+"[^"]*")?\))/g;

interface Move {
  /** Paths before the move, and after it. */
  before: string[];
  after: string[];
  /** Old path -> new path for every moved file. */
  moved: Map<string, string>;
}

/** Edits that make every link in a note find the same file it found before the move. */
function linkEdits(text: string, oldNote: string, newNote: string, mv: Move): TextEdit[] {
  if (text.length > MAX_NOTE_CHARS) return [];
  const edits: TextEdit[] = [];
  const expect = (file: string) => mv.moved.get(file) ?? file;
  let fence: string | null = null;
  let offset = 0;
  for (const line of text.split('\n')) {
    const start = offset;
    offset += line.length + 1;
    const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) {
      fence = fence ? null : mark;
      continue;
    }
    if (fence) continue;
    // Inline code is masked, keeping every position where it was.
    const plain = line.replace(/`[^`\n]*`/g, (m) => ' '.repeat(m.length));

    for (const m of plain.matchAll(WIKILINK)) {
      const inner = m[1];
      const cut = [inner.indexOf('#'), inner.indexOf('|')].filter((i) => i !== -1);
      const raw = inner.slice(0, cut.length ? Math.min(...cut) : inner.length);
      const target = raw.trim();
      const was = resolveLink(target, mv.before, oldNote);
      if (!target || !was) continue; // unresolved links stay as they are
      const want = expect(was);
      if (resolveLink(target, mv.after, newNote) === want) continue;
      const from = start + m.index! + m[0].indexOf('[[') + 2;
      edits.push({ from, to: from + raw.length, insert: wikiTarget(want, newNote, mv.after, target) });
    }

    for (const m of plain.matchAll(MD_LINK)) {
      const angled = m[2] !== undefined;
      const href = angled ? m[2] : m[3];
      if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || href.startsWith('//')) continue;
      const cut = href.search(/[?#]/);
      const file = cut === -1 ? href : href.slice(0, cut);
      const was = resolveRelative(file, oldNote);
      if (!was || !mv.before.includes(was)) continue;
      const want = expect(was);
      if (resolveRelative(file, newNote) === want) continue;
      const from = start + m.index! + m[1].length + (angled ? 1 : 0);
      edits.push({ from, to: from + file.length, insert: relativeHref(want, newNote, file, angled) });
    }
  }
  return edits;
}

/**
 * Rewrites links across a vault after `from` (a file or folder) moved to `to`. `files` lists every
 * file path before the move. Returns how many notes changed.
 */
export function relinkAfterMove(projectId: string, files: string[], from: string, to: string): number {
  const moved = new Map<string, string>();
  for (const f of files) {
    if (f === from || f.startsWith(from + '/')) moved.set(f, to + f.slice(from.length));
  }
  if (!moved.size) return 0;
  const mv: Move = { before: files, after: files.map((f) => moved.get(f) ?? f), moved };
  const oldOf = new Map([...moved].map(([o, n]) => [n, o]));
  let changed = 0;
  for (const note of mv.after) {
    if (!isNote(note)) continue;
    try {
      if (editText(projectId, note, (text) => linkEdits(text, oldOf.get(note) ?? note, note, mv))) changed++;
    } catch (err) {
      console.error(`[relink] Could not update links in ${note}:`, err);
    }
  }
  return changed;
}
