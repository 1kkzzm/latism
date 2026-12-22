/**
 * Text selection over the invisible text layers, as pdf.js's own viewer does it: while selecting, a filler element
 * below the last line keeps the selection from jumping to the whole page when the pointer is between lines.
 */
import { TextLayer } from 'pdfjs-dist/legacy/build/pdf.mjs';

const activeTextLayers = new Map<HTMLDivElement, HTMLDivElement>();
let selectionAC: AbortController | null = null;
let isFirefoxOrModernChromium: boolean | undefined;
let prevRange: Range | null = null;

function resetLayer(end: HTMLDivElement, layer: HTMLDivElement) {
  if (end.parentElement !== layer || layer.lastElementChild !== end) {
    layer.append(end);
  }
  end.style.width = '';
  end.style.height = '';
  end.style.userSelect = '';
  layer.classList.remove('selecting');
}

function ensureGlobalSelectionListeners() {
  if (selectionAC) return;
  selectionAC = new AbortController();
  const { signal } = selectionAC;
  let isPointerDown = false;
  prevRange = null;

  document.addEventListener('pointerdown', () => {
    isPointerDown = true;
  }, { signal });

  document.addEventListener('pointerup', () => {
    isPointerDown = false;
    activeTextLayers.forEach(resetLayer);
  }, { signal });

  window.addEventListener('blur', () => {
    isPointerDown = false;
    activeTextLayers.forEach(resetLayer);
  }, { signal });

  document.addEventListener('keyup', () => {
    if (!isPointerDown) activeTextLayers.forEach(resetLayer);
  }, { signal });

  document.addEventListener('selectionchange', () => {
    const sel = document.getSelection();
    if (!sel || sel.rangeCount === 0) {
      activeTextLayers.forEach(resetLayer);
      return;
    }

    const hitLayers = new Set<HTMLDivElement>();
    for (let i = 0; i < sel.rangeCount; i++) {
      const range = sel.getRangeAt(i);
      if (range.collapsed && !isPointerDown) continue;
      for (const layerDiv of activeTextLayers.keys()) {
        if (!hitLayers.has(layerDiv) && range.intersectsNode(layerDiv)) {
          hitLayers.add(layerDiv);
        }
      }
    }

    for (const [layerDiv, endDiv] of activeTextLayers) {
      if (hitLayers.has(layerDiv)) {
        layerDiv.classList.add('selecting');
      } else {
        resetLayer(endDiv, layerDiv);
      }
    }

    if (isFirefoxOrModernChromium === undefined) {
      const firstEnd = activeTextLayers.values().next().value;
      if (firstEnd) {
        isFirefoxOrModernChromium = getComputedStyle(firstEnd).getPropertyValue('-moz-user-select') === 'none';
      }
      if (!isFirefoxOrModernChromium) {
        const nav = navigator as Navigator & {
          userAgentData?: { brands: { brand: string; version: string }[] };
        };
        const chromiumVersion = nav.userAgentData
          ? nav.userAgentData.brands.find(({ brand }) => brand === 'Chromium')?.version
          : /\bChrome\/(\d+)\b/.exec(navigator.userAgent)?.[1];
        isFirefoxOrModernChromium = !!chromiumVersion && parseInt(chromiumVersion, 10) >= 148;
      }
    }
    if (isFirefoxOrModernChromium || hitLayers.size === 0) return;

    const range = sel.getRangeAt(0);
    let modifyStart = false;
    if (prevRange !== null && prevRange.startContainer.isConnected && prevRange.endContainer.isConnected) {
      try {
        modifyStart =
          range.compareBoundaryPoints(Range.END_TO_END, prevRange) === 0 ||
          range.compareBoundaryPoints(Range.START_TO_END, prevRange) === 0;
      } catch {
        modifyStart = false;
      }
    }

    let anchor: Node | null = modifyStart ? range.startContainer : range.endContainer;
    if (anchor.nodeType === Node.TEXT_NODE) {
      anchor = anchor.parentNode;
    }
    if (anchor instanceof Element && anchor.classList.contains('highlight')) {
      anchor = anchor.parentNode;
    }
    if (!modifyStart && range.endOffset === 0) {
      while (anchor) {
        while (anchor && !anchor.previousSibling) {
          anchor = anchor.parentNode;
        }
        anchor = anchor?.previousSibling ?? null;
        if (anchor && anchor.childNodes.length > 0) break;
      }
    }

    const anchorEl = anchor instanceof Element ? anchor : null;
    const parentTextLayer = anchorEl?.parentElement?.closest('.textLayer');
    if (parentTextLayer instanceof HTMLDivElement) {
      const endDiv = activeTextLayers.get(parentTextLayer);
      if (endDiv && anchorEl?.parentElement) {
        endDiv.style.width = parentTextLayer.style.width;
        endDiv.style.height = parentTextLayer.style.height;
        endDiv.style.userSelect = 'text';
        anchorEl.parentElement.insertBefore(endDiv, modifyStart ? anchorEl : anchorEl.nextSibling);
      }
    }
    prevRange = range.cloneRange();
  }, { signal });
}

export function registerTextLayer(container: HTMLDivElement, end: HTMLDivElement) {
  activeTextLayers.set(container, end);
  ensureGlobalSelectionListeners();
}

export function unregisterTextLayer(container: HTMLDivElement) {
  activeTextLayers.delete(container);
  if (activeTextLayers.size === 0) {
    selectionAC?.abort();
    selectionAC = null;
    prevRange = null;
    TextLayer.cleanup();
  }
}
