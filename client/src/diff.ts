/**
 * Line diff for reviewing the assistant's changes. Lines keep their line break, so a diff maps
 * straight back to character offsets in the old text and can be applied as small edits.
 */

export interface DiffLine {
  kind: 'same' | 'del' | 'add';
  /** The line including its "\n" (the last line of a text may have none). */
  text: string;
}

export function splitLines(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let nl = text.indexOf('\n'); nl !== -1; nl = text.indexOf('\n', start)) {
    out.push(text.slice(start, nl + 1));
    start = nl + 1;
  }
  if (start < text.length) out.push(text.slice(start));
  return out;
}

/** Beyond this many line pairs in the changed middle, show it as replaced instead of diffing it. */
const MAX_CELLS = 4_000_000;

export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const out: DiffLine[] = a.slice(0, pre).map((text) => ({ kind: 'same', text }));
  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  const n = A.length;
  const m = B.length;
  if (n * m > MAX_CELLS) {
    for (const text of A) out.push({ kind: 'del', text });
    for (const text of B) out.push({ kind: 'add', text });
  } else {
    // Longest common subsequence: lcs[i * w + j] is its length for A[i..] and B[j..].
    const w = m + 1;
    const lcs = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * w + j] = A[i] === B[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && A[i] === B[j]) {
        out.push({ kind: 'same', text: A[i++] });
        j++;
      } else if (i < n && (j === m || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) {
        // Removed lines first, then their replacement, as diffs are usually read.
        out.push({ kind: 'del', text: A[i++] });
      } else {
        out.push({ kind: 'add', text: B[j++] });
      }
    }
  }
  for (const text of a.slice(a.length - suf)) out.push({ kind: 'same', text });
  return out;
}

export interface Hunk {
  /** Character range in the old text. */
  from: number;
  to: number;
  insert: string;
}

/** The diff as replacements of the old text, one per run of changed lines. */
export function hunksOf(diff: DiffLine[]): Hunk[] {
  const out: Hunk[] = [];
  let pos = 0;
  let cur: Hunk | null = null;
  for (const line of diff) {
    if (line.kind === 'same') {
      if (cur) out.push(cur);
      cur = null;
      pos += line.text.length;
      continue;
    }
    cur ??= { from: pos, to: pos, insert: '' };
    if (line.kind === 'del') {
      pos += line.text.length;
      cur.to = pos;
    } else {
      cur.insert += line.text;
    }
  }
  if (cur) out.push(cur);
  return out;
}
