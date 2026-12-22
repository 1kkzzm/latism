/**
 * PDF caching, as Overleaf does it: the large streams of a compiled PDF (images, embedded fonts) are named by
 * a hash of their bytes. The viewer fetches those by name, so the browser can keep them for good, and after a
 * recompile it downloads only what changed, usually the text, and not the same figures again.
 *
 * A chunk is just a byte range with its hash. The viewer puts the file back together from the chunks and the
 * rest of the file, so a range found by mistake (the word "stream" inside some other data) is still correct.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { pdfVersion } from './texOutput.js';

export interface PdfChunk {
  start: number;
  /** Exclusive. */
  end: number;
  hash: string;
}

export interface PdfManifest {
  /** When the PDF was written and its size: the same version always means the same bytes. */
  version: string;
  size: number;
  chunks: PdfChunk[];
}

/** Smaller streams are not worth a request of their own. */
const MIN_CHUNK = 64 * 1024;
const STREAM = Buffer.from('stream');
const ENDSTREAM = Buffer.from('endstream');

/** The data of every `stream ... endstream` of at least MIN_CHUNK bytes. */
export function findChunks(data: Buffer): PdfChunk[] {
  const out: PdfChunk[] = [];
  let i = 0;
  while ((i = data.indexOf(STREAM, i)) !== -1) {
    if (i >= 3 && data.toString('latin1', i - 3, i) === 'end') {
      i += STREAM.length;
      continue;
    }
    // The keyword is followed by CRLF or LF, then the data.
    let start = i + STREAM.length;
    if (data[start] === 0x0d) start++;
    if (data[start] !== 0x0a) {
      i = start;
      continue;
    }
    start++;
    const end = data.indexOf(ENDSTREAM, start);
    if (end === -1) break;
    if (end - start >= MIN_CHUNK) {
      out.push({ start, end, hash: createHash('sha256').update(data.subarray(start, end)).digest('hex').slice(0, 32) });
    }
    i = end + ENDSTREAM.length;
  }
  return out;
}

/** Manifests of the PDFs read lately, by path and version. */
const cache = new Map<string, PdfManifest>();

export async function pdfManifest(pdfPath: string): Promise<PdfManifest | null> {
  const version = await pdfVersion(pdfPath);
  if (!version) return null;
  const key = `${pdfPath}\n${version}`;
  const known = cache.get(key);
  if (known) return known;
  const data = await fs.readFile(pdfPath).catch(() => null);
  // Replaced by a new build between the two: let the caller try later.
  if (!data || (await pdfVersion(pdfPath)) !== version) return null;
  const manifest: PdfManifest = { version, size: data.length, chunks: findChunks(data) };
  for (const k of cache.keys()) if (k.startsWith(`${pdfPath}\n`)) cache.delete(k);
  cache.set(key, manifest);
  if (cache.size > 200) cache.delete(cache.keys().next().value!);
  return manifest;
}

/** The bytes of one chunk of the current PDF, or null if it no longer has it. */
export async function readChunk(pdfPath: string, hash: string): Promise<Buffer | null> {
  const manifest = await pdfManifest(pdfPath);
  const chunk = manifest?.chunks.find((c) => c.hash === hash);
  if (!chunk) return null;
  const fh = await fs.open(pdfPath, 'r').catch(() => null);
  if (!fh) return null;
  try {
    const buf = Buffer.alloc(chunk.end - chunk.start);
    const { bytesRead } = await fh.read(buf, 0, buf.length, chunk.start);
    if (bytesRead !== buf.length) return null;
    // The file may have been rewritten since the manifest was made: only send bytes that match the name.
    return createHash('sha256').update(buf).digest('hex').slice(0, 32) === hash ? buf : null;
  } finally {
    await fh.close();
  }
}

/** Everything of one version of the PDF that is in no chunk, in order; null if that is no longer the PDF. */
export async function readRest(pdfPath: string, version: string): Promise<Buffer | null> {
  const manifest = await pdfManifest(pdfPath);
  if (manifest?.version !== version) return null;
  const data = await fs.readFile(pdfPath).catch(() => null);
  if (!data || (await pdfVersion(pdfPath)) !== version) return null;
  const parts: Buffer[] = [];
  let at = 0;
  for (const c of manifest.chunks) {
    parts.push(data.subarray(at, c.start));
    at = c.end;
  }
  parts.push(data.subarray(at));
  return Buffer.concat(parts);
}
