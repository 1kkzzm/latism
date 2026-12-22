import { PDFDataRangeTransport } from 'pdfjs-dist/legacy/build/pdf.mjs';

/**
 * How a compiled PDF is downloaded. Its address names its version, so the browser keeps what it gets and
 * opening the project again downloads nothing (server/src/index.ts, output.pdf).
 *
 * - A small PDF comes whole.
 * - A larger one comes in two kinds of parts: its big streams, mostly figures, each named by a hash of its
 *   bytes, so after a recompile only the ones that changed are downloaded (server/src/pdfChunks.ts); and
 *   everything else, the text, as one download. What the first page needs and is not in yet is asked for
 *   directly, so a long document opens before all of it has arrived.
 */
type Source =
  | { url: string }
  | { data: Uint8Array }
  | { range: PDFDataRangeTransport; disableAutoFetch: true; disableStream: true };

const WHOLE = 1024 * 1024;
/** How long pdf.js waits for a part that is on its way before asking for it directly. */
const PATIENCE_MS = 150;

interface Manifest {
  version: string;
  size: number;
  chunks: { start: number; end: number; hash: string }[];
}

interface Part {
  start: number;
  end: number;
  hash?: string;
  /** Bytes in so far, from the start. */
  got: number;
}

const bytes = async (res: Response) => new Uint8Array(await res.arrayBuffer());

function ok(res: Response): Response {
  if (!res.ok) throw new Error(`Could not load the PDF (HTTP ${res.status})`);
  return res;
}

class PartsTransport extends PDFDataRangeTransport {
  private readonly file: Uint8Array;
  private readonly parts: Part[] = [];
  private waiting = new Set<{ begin: number; end: number }>();
  private readonly stop = new AbortController();
  private readonly version: string;

  constructor(
    manifest: Manifest,
    private readonly address: (path: string, query?: Record<string, string>) => string,
    private readonly onFail: () => void,
  ) {
    super(manifest.size, null);
    this.version = manifest.version;
    this.file = new Uint8Array(manifest.size);
    let at = 0;
    for (const c of manifest.chunks) {
      if (c.start > at) this.parts.push({ start: at, end: c.start, got: 0 });
      this.parts.push({ ...c, got: 0 });
      at = c.end;
    }
    if (at < manifest.size) this.parts.push({ start: at, end: manifest.size, got: 0 });

    const figures = this.parts.filter((p) => p.hash);
    const text = this.parts.filter((p) => !p.hash);
    void this.loadText(text, address(figures.length ? 'pdf-rest' : 'output.pdf', { v: manifest.version })).catch(this.failed);
    for (const p of figures) void this.loadFigure(p).catch(this.failed);
  }

  private failed = () => {
    if (this.stop.signal.aborted) return;
    this.stop.abort();
    this.onFail();
  };

  /** The parts without a name, one after the other in a single download. */
  private async loadText(parts: Part[], url: string) {
    const reader = ok(await fetch(url, { signal: this.stop.signal })).body!.getReader();
    let i = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      let from = 0;
      while (from < value.length) {
        const p = parts[i];
        if (!p) throw new Error('Could not load the PDF (too long)');
        const n = Math.min(value.length - from, p.end - p.start - p.got);
        this.file.set(value.subarray(from, from + n), p.start + p.got);
        p.got += n;
        from += n;
        if (p.start + p.got === p.end) i++;
      }
      this.answer();
    }
    if (i < parts.length) throw new Error('Could not load the PDF (short read)');
  }

  private async loadFigure(p: Part) {
    const res = await fetch(this.address(`pdf-chunk/${p.hash}`), { signal: this.stop.signal, priority: 'low' } as RequestInit).catch(() => null);
    const named = res?.ok ? await bytes(res) : null;
    const data = named?.length === p.end - p.start ? named : await this.direct(p.start, p.end);
    this.file.set(data, p.start);
    p.got = data.length;
    this.answer();
  }

  /** `pv` makes the server refuse if the PDF is no longer this version. */
  private async direct(begin: number, end: number) {
    const res = ok(
      await fetch(this.address('output.pdf', { pv: this.version }), {
        headers: { Range: `bytes=${begin}-${end - 1}` },
        cache: 'no-store',
        signal: this.stop.signal,
      }),
    );
    const data = await bytes(res);
    const part = res.status === 200 ? data.subarray(begin, end) : data;
    if (part.length !== end - begin) throw new Error('Could not load the PDF (short read)');
    return part;
  }

  private has(begin: number, end: number): boolean {
    return this.parts.every((p) => p.end <= begin || p.start >= end || p.start + p.got >= Math.min(end, p.end));
  }

  private answer() {
    for (const r of this.waiting) {
      if (!this.has(r.begin, r.end)) continue;
      this.waiting.delete(r);
      this.onDataRange(r.begin, this.file.slice(r.begin, r.end));
    }
  }

  requestDataRange(begin: number, end: number) {
    const r = { begin, end };
    this.waiting.add(r);
    this.answer();
    if (!this.waiting.has(r)) return;
    window.setTimeout(() => {
      if (!this.waiting.has(r) || this.stop.signal.aborted) return;
      this.direct(begin, end)
        .then((data) => this.waiting.delete(r) && this.onDataRange(begin, data.slice()))
        .catch(() => {
          /* the download that is on its way will answer */
        });
    }, PATIENCE_MS);
  }

  abort() {
    this.stop.abort();
    super.abort();
  }
}

/** What to give pdf.js for an address. `onFail` is called if the download breaks off after that. */
export async function pdfSource(url: string, onFail: () => void): Promise<Source> {
  const u = new URL(url, location.href);
  const version = u.searchParams.get('v');
  if (!version || !u.pathname.endsWith('/output.pdf')) return { url };
  // The version ends in the size (server/src/texOutput.ts, pdfVersion).
  const size = Number(version.split('-')[1]);
  if (size > 0 && size <= WHOLE) return { data: await bytes(ok(await fetch(url))) };

  const base = u.pathname.slice(0, -'output.pdf'.length);
  const address = (path: string, query: Record<string, string> = {}) => {
    const q = new URLSearchParams(u.search);
    // Figures are named by their content: without the version, the same one has the same address after a recompile.
    q.delete('v');
    for (const [k, v] of Object.entries(query)) q.set(k, v);
    const s = q.toString();
    return `${base}${path}${s ? `?${s}` : ''}`;
  };
  const manifest = (await ok(await fetch(address('pdf-manifest', { v: version }))).json()) as Manifest;
  return { range: new PartsTransport(manifest, address, onFail), disableAutoFetch: true, disableStream: true };
}
