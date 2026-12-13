import { crumbOnce } from '../clientLog';

export type MermaidTheme = 'light' | 'dark';

const CACHE_MAX = 120;
const svgCache = new Map<string, string>();

let mermaidModPromise: Promise<typeof import('mermaid')['default']> | null = null;
let initializedTheme: MermaidTheme | null = null;
let renderQueue: Promise<unknown> = Promise.resolve();
let seq = 0;

export function currentMermaidTheme(): MermaidTheme {
  return typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function cacheKey(source: string, theme: MermaidTheme): string {
  return `${theme}\0${source.trim()}`;
}

function setCached(key: string, svg: string): void {
  if (svgCache.has(key)) svgCache.delete(key);
  else if (svgCache.size >= CACHE_MAX) {
    const oldest = svgCache.keys().next().value;
    if (oldest !== undefined) svgCache.delete(oldest);
  }
  svgCache.set(key, svg);
}

// Each inserted copy needs its own ids: the hidden editor keeps a copy of the same
// diagram mounted, and url(#…) markers would otherwise resolve to that hidden one.
function withFreshIds(svg: string): string {
  const id = `latism-mmd-${++seq}`;
  return svg.replace(/latism-mmd-\d+/g, id);
}

function getRawCached(source: string, theme: MermaidTheme): string | undefined {
  const trimmed = source.trim();
  if (!trimmed) return undefined;
  return svgCache.get(cacheKey(trimmed, theme));
}

export function getCachedMermaidSvg(source: string, theme: MermaidTheme): string | undefined {
  const svg = getRawCached(source, theme);
  return svg === undefined ? undefined : withFreshIds(svg);
}

export function formatMermaidError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : err && typeof err === 'object' && 'str' in err && typeof (err as { str: unknown }).str === 'string'
          ? (err as { str: string }).str
          : String(err);
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 3);
  const joined = (lines.length ? lines.join(' · ') : 'Invalid diagram syntax').trim();
  return joined.length > 240 ? `${joined.slice(0, 237)}…` : joined;
}

export async function renderMermaidSvg(
  source: string,
  theme: MermaidTheme = currentMermaidTheme(),
): Promise<string> {
  const trimmed = source.trim();
  if (!trimmed) return '';
  const cached = getRawCached(trimmed, theme);
  if (cached !== undefined) return withFreshIds(cached);

  const task = renderQueue.then(async () => {
    const again = getRawCached(trimmed, theme);
    if (again !== undefined) return again;
    if (!mermaidModPromise) {
      crumbOnce('mermaid loading');
      mermaidModPromise = import('mermaid').then((m) => m.default);
    }
    const mermaid = await mermaidModPromise;
    crumbOnce('mermaid loaded');
    if (initializedTheme !== theme) {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        suppressErrorRendering: true,
        theme: theme === 'dark' ? 'dark' : 'default',
        fontFamily: "'Source Sans 3', system-ui, -apple-system, 'Segoe UI', sans-serif",
      });
      initializedTheme = theme;
    }
    const id = `latism-mmd-${++seq}`;
    try {
      crumbOnce('mermaid render');
      const { svg } = await mermaid.render(id, trimmed);
      crumbOnce('mermaid rendered', { chars: svg.length });
      setCached(cacheKey(trimmed, theme), svg);
      return svg;
    } finally {
      document.getElementById(`d${id}`)?.remove();
      const orphan = document.getElementById(id);
      if (orphan?.parentElement === document.body) orphan.remove();
    }
  });
  renderQueue = task.catch(() => {});
  return withFreshIds(await task);
}

function applyBlockSvg(block: HTMLElement, srcEl: HTMLElement | null, svg: string, theme: MermaidTheme): void {
  block.querySelector('.mermaid-status')?.remove();
  block.querySelector('.mermaid-error')?.remove();
  let diagram = block.querySelector<HTMLElement>('.mermaid-diagram');
  if (!diagram) {
    diagram = document.createElement('div');
    diagram.className = 'mermaid-diagram';
    if (srcEl) block.insertBefore(diagram, srcEl);
    else block.appendChild(diagram);
  }
  diagram.innerHTML = svg;
  if (srcEl) srcEl.hidden = true;
  block.dataset.mermaidTheme = theme;
  block.dataset.mermaidState = 'ok';
}

function applyBlockError(block: HTMLElement, srcEl: HTMLElement | null, err: unknown, theme: MermaidTheme): void {
  block.querySelector('.mermaid-status')?.remove();
  block.querySelector('.mermaid-diagram')?.remove();
  let errEl = block.querySelector<HTMLElement>('.mermaid-error');
  if (!errEl) {
    errEl = document.createElement('div');
    errEl.className = 'mermaid-error';
    if (srcEl) block.insertBefore(errEl, srcEl);
    else block.appendChild(errEl);
  }
  errEl.textContent = `Mermaid syntax error: ${formatMermaidError(err)}`;
  if (srcEl) srcEl.hidden = false;
  block.dataset.mermaidTheme = theme;
  block.dataset.mermaidState = 'error';
}

export async function hydrateMermaidBlocks(
  container: HTMLElement,
  theme: MermaidTheme,
  signal?: AbortSignal,
): Promise<void> {
  const blocks = [...container.querySelectorAll<HTMLElement>('.mermaid-block')];
  if (!blocks.length) return;

  for (const block of blocks) {
    if (signal?.aborted || !block.isConnected) return;
    const srcEl = block.querySelector<HTMLElement>('.mermaid-source');
    const source = block.dataset.mermaidSrc ?? srcEl?.textContent ?? '';
    if (block.dataset.mermaidSrc === undefined) block.dataset.mermaidSrc = source;
    if (!source.trim()) continue;
    if (block.dataset.mermaidTheme === theme && block.dataset.mermaidState === 'ok') continue;

    const cached = getCachedMermaidSvg(source, theme);
    if (cached !== undefined) {
      applyBlockSvg(block, srcEl, cached, theme);
      continue;
    }

    block.dataset.mermaidState = 'loading';
    block.querySelector('.mermaid-error')?.remove();
    block.querySelector('.mermaid-diagram')?.remove();
    let status = block.querySelector<HTMLElement>('.mermaid-status');
    if (!status) {
      status = document.createElement('div');
      status.className = 'mermaid-status';
      status.textContent = 'Rendering diagram…';
      if (srcEl) block.insertBefore(status, srcEl);
      else block.appendChild(status);
    }
    if (srcEl) srcEl.hidden = true;

    try {
      const svg = await renderMermaidSvg(source, theme);
      if (signal?.aborted || !block.isConnected) return;
      applyBlockSvg(block, srcEl, svg, theme);
    } catch (err) {
      if (signal?.aborted || !block.isConnected) return;
      applyBlockError(block, srcEl, err, theme);
    }
  }
}
