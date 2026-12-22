import { GlobalWorkerOptions, PDFWorker } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

/**
 * One pdf.js worker for every document: started as soon as this code loads, so its large script downloads
 * alongside the project instead of after it, and reused by every recompile instead of starting a new one.
 */
let sharedWorker: PDFWorker | null = null;
export const pdfWorker = () => {
  if (!sharedWorker || sharedWorker.destroyed) sharedWorker = new PDFWorker();
  return sharedWorker;
};
pdfWorker();

/** Frees a canvas's bitmap now (Safari otherwise holds it until garbage collection, and may run out first). */
export function releaseCanvas(c: HTMLCanvasElement | null | undefined) {
  if (!c) return;
  c.width = 0;
  c.height = 0;
}
