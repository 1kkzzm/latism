import { PDFDataRangeTransport } from 'pdfjs-dist/legacy/build/pdf.mjs';

/**
 * Loads a compiled PDF the way Overleaf does (server/src/pdfChunks.ts): its large streams, mostly figures, by
 * the hash of their bytes, which the browser keeps; the rest with range requests. After a recompile only the
 * parts that changed come over the network. Everything is requested at once and pdf.js is answered as soon
 * as the bytes it asks for are in.
 */

interface Manifest {
  version: string;
  size: number;
  chunks: { start: number; end: number; hash: string }[];
}

interface Piece {
  start: number;
  end: number;
  hash?: string;
  done: boolean;
}

class ChunkedTransport extends PDFDataRangeTransport {
  private readonly bytes: Uint8Array;
  private readonly pieces: Piece[];
  private waiting: { begin: number; end: number }[] = [];
  private stopped = false;

  constructor(
    manifest: Manifest,
    private readonly rangeUrl: string,
    private readonly chunkUrl: (hash: string) => string,
    private readonly onFail: (err: Error) => void,
  ) {
    super(manifest.size, null);
    this.bytes = new Uint8Array(manifest.size);
    this.pieces = [];
    let at = 0;
    for (const c of manifest.chunks) {
      if (c.start > at) this.pieces.push({ start: at, end: c.start, done: false });
      this.pieces.push({ start: c.start, end: c.end, hash: c.hash, done: false });
      at = c.end;
    }
    if (at < manifest.size) this.pieces.push({ start: at, end: manifest.size, done: false });
    // The small pieces (text, fonts, the cross-reference table) first: the first page needs them.
    for (const p of [...this.pieces].sort((a, b) => Number(!!a.hash) - Number(!!b.hash))) void this.load(p);
  }

  private async range(start: number, end: number): Promise<Uint8Array> {
    const res = await fetch(this.rangeUrl, { headers: { Range: `bytes=${start}-${end - 1}` }, cache: 'no-store' });
    if (res.status !== 206 && res.status !== 200) throw new Error(`Could not load the PDF (HTTP ${res.status})`);
    const data = new Uint8Array(await res.arrayBuffer());
    const piece = res.status === 200 ? data.subarray(start, end) : data;
    if (piece.length !== end - start) throw new Error('Could not load the PDF (short read)');
    return piece;
  }

  private async load(p: Piece) {
    try {
      let data: Uint8Array | null = null;
      if (p.hash) {
        const res = await fetch(this.chunkUrl(p.hash), { priority: 'low' } as RequestInit).catch(() => null);
        if (res?.ok) {
          const got = new Uint8Array(await res.arrayBuffer());
          if (got.length === p.end - p.start) data = got;
        }
      }
      data ??= await this.range(p.start, p.end);
      if (this.stopped) return;
      this.bytes.set(data, p.start);
      p.done = true;
      this.answer();
    } catch (err) {
      if (this.stopped) return;
      this.stopped = true;
      this.onFail(err as Error);
    }
  }

  private answer() {
    this.waiting = this.waiting.filter((r) => {
      if (!this.pieces.every((p) => p.done || p.end <= r.begin || p.start >= r.end)) return true;
      this.onDataRange(r.begin, this.bytes.slice(r.begin, r.end));
      return false;
    });
  }

  requestDataRange(begin: number, end: number) {
    this.waiting.push({ begin, end });
    this.answer();
  }

  abort() {
    this.stopped = true;
    super.abort();
  }
}

/**
 * A pdf.js range transport for a compiled PDF (`.../output.pdf?...`), or null to load it from its URL as
 * usual: another kind of PDF, or one without large streams.
 */
export async function chunkedPdf(pdfUrl: string, onFail: (err: Error) => void): Promise<PDFDataRangeTransport | null> {
  const u = new URL(pdfUrl, location.href);
  if (!u.pathname.endsWith('/output.pdf')) return null;
  const base = u.pathname.slice(0, -'output.pdf'.length);
  const res = await fetch(`${base}pdf-manifest${u.search}`, { cache: 'no-store' }).catch(() => null);
  if (!res?.ok) return null;
  const manifest = (await res.json()) as Manifest;
  if (!manifest.chunks.length) return null;
  // Chunks are named by content: drop the build id so the same figure has the same address after a recompile.
  const keep = new URLSearchParams(u.search);
  keep.delete('v');
  const rest = keep.toString();
  const ranges = new URLSearchParams(u.search);
  ranges.set('pv', manifest.version);
  return new ChunkedTransport(
    manifest,
    `${base}output.pdf?${ranges}`,
    (hash) => `${base}pdf-chunk/${hash}${rest ? `?${rest}` : ''}`,
    onFail,
  );
}
