/**
 * Searching a project's text and finding a note's backlinks, for the MCP tools (and anything else
 * that wants them). Plain text matching on the files on disk; open documents are saved first by the
 * caller.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { HttpError, collectLinks, filesRoot, isTextFile, listFiles } from './projects.js';
import { resolveLink } from './relink.js';

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SCAN_BYTES = 50 * 1024 * 1024;
const LINE_CHARS = 240;

/** Lower case without accents, so "toan" finds "Toán" and "dang" finds "Đặng". */
function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
}

/** A line folded character by character, with where each folded character came from. */
function foldWithMap(line: string): { text: string; from: number[] } {
  let text = '';
  const from: number[] = [];
  let i = 0;
  for (const ch of line) {
    const f = fold(ch);
    text += f;
    for (let k = 0; k < f.length; k++) from.push(i);
    i += ch.length;
  }
  return { text, from };
}

/** The line around the match, cut to a readable length. */
function excerpt(line: string, at: number): string {
  const trimmed = line.trim();
  if (trimmed.length <= LINE_CHARS) return trimmed;
  const start = Math.max(0, Math.min(at - 80, line.length - LINE_CHARS));
  return `${start > 0 ? '…' : ''}${line.slice(start, start + LINE_CHARS).trim()}${start + LINE_CHARS < line.length ? '…' : ''}`;
}

export interface SearchResult {
  /** Files whose path matches. */
  files: string[];
  matches: { path: string; line: number; text: string }[];
  /** True when there were more matches than `limit`. */
  more: boolean;
}

export async function searchProject(id: string, query: string, limit: number): Promise<SearchResult> {
  const q = fold(query.trim());
  if (!q || q.length > 200) throw new HttpError(400, 'Search for 1 to 200 characters');
  const files = (await listFiles(id)).filter((f) => f.type === 'file');
  const result: SearchResult = { files: files.filter((f) => fold(f.path).includes(q)).map((f) => f.path), matches: [], more: false };
  let scanned = 0;
  for (const f of files) {
    if (!isTextFile(f.path) || (f.size ?? 0) > MAX_FILE_BYTES) continue;
    if ((scanned += f.size ?? 0) > MAX_SCAN_BYTES) break;
    const text = await fs.readFile(path.join(filesRoot(id), f.path), 'utf8').catch(() => '');
    if (!fold(text).includes(q)) continue;
    const lines = text.split(/\r?\n/);
    for (let n = 0; n < lines.length; n++) {
      const { text: folded, from } = foldWithMap(lines[n]);
      const at = folded.indexOf(q);
      if (at === -1) continue;
      if (result.matches.length >= limit) {
        result.more = true;
        return result;
      }
      result.matches.push({ path: f.path, line: n + 1, text: excerpt(lines[n], from[at] ?? 0) });
    }
  }
  return result;
}

export interface Backlinks {
  /** The note the backlinks point to, as a path. */
  note: string;
  links: { source: string; line: number; text: string }[];
}

/** The notes that link to `note` (a path, or a name as in [[note]]), with the line of each link. */
export async function backlinksTo(id: string, note: string): Promise<Backlinks> {
  const paths = (await listFiles(id)).filter((f) => f.type === 'file').map((f) => f.path);
  const wanted = note.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  const lower = wanted.toLowerCase();
  const target =
    paths.find((p) => p.toLowerCase() === lower) ??
    paths.find((p) => p.toLowerCase() === `${lower}.md`) ??
    resolveLink(wanted, paths, '');
  if (!target) throw new HttpError(404, `No note "${wanted}" in this vault`);
  const all = await collectLinks(id);
  const links: Backlinks['links'] = [];
  for (const [source, list] of Object.entries(all)) {
    if (source === target) continue;
    for (const l of list) {
      const to: string | null = l.by === 'path' ? l.target : resolveLink(l.target, paths, source);
      if (to === target) links.push({ source, line: l.line, text: l.text });
    }
  }
  links.sort((a, b) => a.source.localeCompare(b.source) || a.line - b.line);
  return { note: target, links };
}
