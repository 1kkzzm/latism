import { api } from '../api';

/**
 * ```tikz blocks: TeX draws them on the server (as SVG with black as currentColor), and they are
 * shown as images, so nothing in the SVG can run in the page. Black takes the note's text colour.
 */

const CACHE_MAX = 120;
const svgs = new Map<string, string>();
const pending = new Map<string, Promise<string>>();

const keyOf = (projectId: string, source: string) => `${projectId}\0${source.trim()}`;

export function cachedTikzSvg(projectId: string, source: string): string | undefined {
  return svgs.get(keyOf(projectId, source));
}

export function renderTikzSvg(projectId: string, source: string): Promise<string> {
  const key = keyOf(projectId, source);
  const done = svgs.get(key);
  if (done !== undefined) return Promise.resolve(done);
  let job = pending.get(key);
  if (!job) {
    job = api
      .tikz(projectId, source.trim())
      .then(({ svg }) => {
        if (svgs.size >= CACHE_MAX) svgs.delete(svgs.keys().next().value!);
        svgs.set(key, svg);
        return svg;
      })
      .finally(() => pending.delete(key));
    pending.set(key, job);
  }
  return job;
}

/** The picture as an <img>, drawn in `color` (the text colour around it). */
export function tikzImage(svg: string, color: string): HTMLImageElement {
  const img = document.createElement('img');
  img.className = 'tikz-image';
  img.alt = 'TikZ picture';
  img.draggable = false;
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace(/currentColor/g, color || '#000'))}`;
  return img;
}

export const tikzErrorText = (err: unknown) => `TikZ error: ${err instanceof Error ? err.message : String(err)}`;

/** Draws the .tikz-block elements of the reading view. Call again when the theme changes. */
export async function hydrateTikzBlocks(container: HTMLElement, projectId: string, signal?: AbortSignal): Promise<void> {
  const blocks = [...container.querySelectorAll<HTMLElement>('.tikz-block')];
  await Promise.all(
    blocks.map(async (block) => {
      const srcEl = block.querySelector<HTMLElement>('.tikz-source');
      const source = block.dataset.tikzSrc ?? srcEl?.textContent ?? '';
      block.dataset.tikzSrc = source;
      const color = getComputedStyle(block).color;
      if (!source.trim() || block.dataset.tikzColor === color) return;
      const show = (el: HTMLElement, sourceVisible: boolean) => {
        block.querySelectorAll(':scope > .mermaid-status, :scope > .mermaid-error, :scope > .mermaid-diagram').forEach((e) => e.remove());
        block.insertBefore(el, srcEl);
        if (srcEl) srcEl.hidden = !sourceVisible;
      };
      if (cachedTikzSvg(projectId, source) === undefined) {
        const status = document.createElement('div');
        status.className = 'mermaid-status';
        status.textContent = 'Drawing picture…';
        show(status, false);
      }
      try {
        const svg = await renderTikzSvg(projectId, source);
        if (signal?.aborted || !block.isConnected) return;
        const diagram = document.createElement('div');
        diagram.className = 'mermaid-diagram';
        diagram.appendChild(tikzImage(svg, color));
        show(diagram, false);
        block.dataset.tikzColor = color;
      } catch (err) {
        if (signal?.aborted || !block.isConnected) return;
        const errEl = document.createElement('div');
        errEl.className = 'mermaid-error';
        errEl.textContent = tikzErrorText(err);
        show(errEl, true);
      }
    }),
  );
}
