import { useEffect, useState } from 'react';

/**
 * Plain URLs: "/" lists projects, "/vaults" lists vaults, "/project/<id>" and "/vault/<id>" open them.
 * The server answers every such path with the app. Links from before ("/#/project/<id>") still work.
 */

const APP_PATH = /^\/(?:vaults|project\/[a-z0-9]+|vault\/[a-z0-9]+)?$/;

// An old "#/…" link: show the same page at its plain address.
if (location.hash.startsWith('#/')) history.replaceState(null, '', location.hash.slice(1));

/** Goes to a page of the app without reloading it. */
export function navigate(to: string, { replace = false } = {}) {
  if (to === location.pathname) return;
  if (replace) history.replaceState(null, '', to);
  else history.pushState(null, '', to);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

/** The current page's path, kept up to date. */
export function useRoute(): string {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const onChange = () => setPath(location.pathname);
    window.addEventListener('popstate', onChange);
    return () => window.removeEventListener('popstate', onChange);
  }, []);
  return path;
}

// Plain clicks on links to pages of the app change page in place; other links behave as usual.
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = (e.target as Element | null)?.closest?.('a');
  if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || !APP_PATH.test(url.pathname) || url.search) return;
  e.preventDefault();
  navigate(url.pathname);
});
