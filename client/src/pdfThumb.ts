/**
 * Lazy single-page PDF thumbnail / preview renderer powered by `pdfjs-dist`.
 * Dynamically imports `pdfjs-dist` on first use so the vault/editor initial chunks stay light.
 */
type PdfJsModule = typeof import('pdfjs-dist/legacy/build/pdf.mjs');

let pdfjsPromise: Promise<PdfJsModule> | null = null;

async function loadPdfJs(): Promise<PdfJsModule> {
  if (!pdfjsPromise) {
    pdfjsPromise = Promise.all([
      import('pdfjs-dist/legacy/build/pdf.mjs'),
      import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
    ])
      .then(([pdfjs, worker]) => {
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
        return pdfjs;
      })
      .catch((err) => {
        pdfjsPromise = null;
        throw err;
      });
  }
  return pdfjsPromise;
}

export interface PdfThumbOptions {
  page?: number;
  maxWidth: number;
  maxHeight?: number;
  signal?: AbortSignal;
}

export async function renderPdfPageToCanvas(
  url: string,
  canvas: HTMLCanvasElement,
  opts: PdfThumbOptions,
): Promise<{ numPages: number; page: number }> {
  const signal = opts.signal;
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const pdfjs = await loadPdfJs();
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const loadingTask = pdfjs.getDocument({ url });
  let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;

  const onAbort = () => {
    try {
      renderTask?.cancel();
    } catch {
      /* ignore */
    }
    void loadingTask.destroy().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const pdf = await loadingTask.promise;
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const numPages = pdf.numPages;
    const requested = opts.page ?? 1;
    const pageNo = Math.min(numPages, Math.max(1, Math.floor(requested)));
    const page = await pdf.getPage(pageNo);
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const baseVp = page.getViewport({ scale: 1 });
    const wScale = opts.maxWidth / Math.max(1, baseVp.width);
    const hScale = opts.maxHeight ? opts.maxHeight / Math.max(1, baseVp.height) : Infinity;
    const cssScale = Math.max(0.1, Math.min(wScale, hScale));
    const cssW = Math.max(1, Math.round(baseVp.width * cssScale));
    const cssH = Math.max(1, Math.round(baseVp.height * cssScale));

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const renderVp = page.getViewport({ scale: cssScale * dpr });
    const off = document.createElement('canvas');
    off.width = Math.max(1, Math.floor(renderVp.width));
    off.height = Math.max(1, Math.floor(renderVp.height));

    renderTask = page.render({ canvas: off, viewport: renderVp });
    await renderTask.promise;
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    canvas.width = off.width;
    canvas.height = off.height;
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.drawImage(off, 0, 0);
    // Free the scratch bitmap now: iOS Safari holds it until garbage collection and has little canvas memory.
    off.width = 0;
    off.height = 0;

    return { numPages, page: pageNo };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    void loadingTask.destroy().catch(() => {});
  }
}
