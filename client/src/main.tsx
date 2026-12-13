import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { crumb } from './clientLog';
import './layoutMode';
import './fonts.css';
import './styles.css';

// When a new release is deployed while a tab stays open, stale lazy-chunk URLs fail to preload;
// recover cleanly with a single guarded reload instead of leaving an unhandled error.
window.addEventListener('vite:preloadError', (event) => {
  try {
    const prev = Number(sessionStorage.getItem('latism:chunk-reload') ?? '0');
    if (!prev || Date.now() - prev > 15_000) {
      sessionStorage.setItem('latism:chunk-reload', String(Date.now()));
      event.preventDefault();
      location.reload();
    }
  } catch {
    /* sessionStorage blocked */
  }
});

crumb('boot');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
