/**
 * Crash breadcrumbs for iPhone and iPad. When Safari kills a tab ("A problem repeatedly occurred") nothing
 * reaches the page, so each step of opening a project is sent to the server as it happens, with any script
 * error: the last step logged before the next "boot" is where the tab died. Only on iOS, and only a few
 * small messages per page load.
 */
const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const started = performance.now();
let sent = 0;

export function crumb(step: string, detail?: Record<string, unknown>): void {
  if (!IOS || sent >= 40) return;
  sent++;
  const body = JSON.stringify({
    step: step.slice(0, 60),
    path: location.pathname.slice(0, 80),
    ms: Math.round(performance.now() - started),
    ...(detail ? { detail } : {}),
  }).slice(0, 2000);
  try {
    navigator.sendBeacon('/client-log', new Blob([body], { type: 'text/plain' }));
  } catch {
    /* no beacon */
  }
}

const once = new Set<string>();

/** A crumb sent only the first time this step happens on the page. */
export function crumbOnce(step: string, detail?: Record<string, unknown>): void {
  if (once.has(step)) return;
  once.add(step);
  crumb(step, detail);
}

if (IOS) {
  document.fonts?.addEventListener('loading', () => crumbOnce('fonts loading'));
  document.fonts?.addEventListener('loadingdone', (e) =>
    crumb('fonts loaded', { faces: (e as FontFaceSetLoadEvent).fontfaces.map((f) => `${f.family} ${f.weight}`).slice(0, 8) }),
  );
  window.addEventListener('error', (e) => crumb('error', { message: String(e.message).slice(0, 300), at: `${e.filename}:${e.lineno}` }));
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason as { message?: unknown } | undefined;
    crumb('rejection', { message: String(r?.message ?? r).slice(0, 300) });
  });
}
