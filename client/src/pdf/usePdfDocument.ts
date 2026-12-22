import { useEffect, useRef, useState } from 'react';
import { getDocument, type PDFDocumentLoadingTask, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PageSize } from './layout';
import { pdfWorker } from './pdfjs';
import { pdfSource } from './source';
import { crumb } from '../clientLog';

export interface OpenPdf {
  doc: PDFDocumentProxy;
  /** One per page. Until every page has been measured, some are a guess: the first page's size. */
  sizes: PageSize[];
  /** Another document than the one shown before, not a new build of it: start at its first page. */
  fresh: boolean;
}

/** The address without the version, which changes with every build. */
function identity(url: string): string {
  const u = new URL(url, location.href);
  u.searchParams.delete('v');
  return u.href;
}

const sizeOf = async (doc: PDFDocumentProxy, page: number): Promise<PageSize> => {
  const vp = (await doc.getPage(page)).getViewport({ scale: 1 });
  return { w: vp.width, h: vp.height };
};

/**
 * Opens the PDF at an address. While a new build loads, the previous one stays, so the reader never sees an
 * empty pane; a document is ready as soon as its first page is, however long it is.
 */
export function usePdfDocument(url: string | null): { pdf: OpenPdf | null; error: string | null } {
  const [pdf, setPdf] = useState<OpenPdf | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = useRef<{ pdf: OpenPdf; identity: string } | null>(null);

  useEffect(() => {
    setError(null);
    if (!url) {
      shown.current = null;
      setPdf(null);
      return;
    }
    let cancelled = false;
    /** Only the newest attempt counts: the plain one replaces a clever one that failed. */
    let attempt = 0;
    let loading: PDFDocumentLoadingTask | null = null;

    const open = async (plain: boolean): Promise<void> => {
      const mine = ++attempt;
      const stopped = () => cancelled || mine !== attempt;
      let task: PDFDocumentLoadingTask | null = null;
      try {
        const source = plain ? { url } : await pdfSource(url, () => !stopped() && void open(true));
        if (stopped()) return;
        task = getDocument({ ...source, worker: pdfWorker() });
        loading = task;
        const doc = await task.promise;
        const first = await sizeOf(doc, 1);
        if (stopped()) return void task.destroy();
        loading = null;
        const id = identity(url);
        const before = shown.current?.identity === id ? shown.current.pdf : null;
        const next: OpenPdf = {
          doc,
          sizes: Array.from({ length: doc.numPages }, (_, i) => (i ? (before?.sizes[i] ?? first) : first)),
          fresh: !before,
        };
        shown.current = { pdf: next, identity: id };
        setPdf(next);
        setError(null);
        crumb('pdf opened', { pages: doc.numPages, how: plain || 'url' in source ? 'url' : 'range' in source ? 'range' : 'data' });
        void measure(next, stopped).catch(() => {
          /* closed meanwhile: the guesses stay */
        });
      } catch (err) {
        if (stopped()) return;
        void task?.destroy().catch(() => {});
        if (!plain) return open(true);
        setError(err instanceof Error ? err.message : String(err));
      }
    };

    /** The real size of every page, a few at a time behind the first pages being drawn. */
    const measure = async (opened: OpenPdf, stopped: () => boolean) => {
      const { doc } = opened;
      let sizes = opened.sizes;
      for (let from = 2; from <= doc.numPages; from += 8) {
        const pages = Array.from({ length: Math.min(8, doc.numPages - from + 1) }, (_, i) => from + i);
        const got = await Promise.all(pages.map((p) => sizeOf(doc, p)));
        if (stopped()) return;
        got.forEach((s, i) => {
          const at = from - 1 + i;
          if (Math.abs(s.w - sizes[at].w) < 0.01 && Math.abs(s.h - sizes[at].h) < 0.01) return;
          if (sizes === opened.sizes) sizes = [...sizes];
          sizes[at] = s;
        });
      }
      if (sizes === opened.sizes) return;
      const measured = { ...opened, sizes };
      if (shown.current) shown.current.pdf = measured;
      setPdf(measured);
    };

    void open(false);
    return () => {
      cancelled = true;
      void loading?.destroy().catch(() => {});
    };
  }, [url]);

  // Free the previous document once a new one has replaced it.
  const doc = pdf?.doc;
  useEffect(() => () => void doc?.loadingTask.destroy(), [doc]);

  return { pdf, error };
}
