import { Component, Suspense, lazy, useEffect, useState, type ReactNode } from 'react';
import { api, type Session } from './api';
import { DialogProvider } from './components/Dialog';
import { Landing } from './pages/Landing';
import { ProjectList } from './pages/ProjectList';
import { useRoute } from './router';
import { SessionContext, nameFromEmail } from './session';
import { setUserName, useUser } from './user';

// Heavy workspaces (CodeMirror, pdf.js, Yjs, highlight.js) load on demand; ProjectList is tiny
// and loaded eagerly so navigating back home never fails on a stale deployment chunk.
const loadEditor = () => import('./pages/EditorPage');
const loadVault = () => import('./pages/VaultPage');
const EditorPage = lazy(() => loadEditor().then((m) => ({ default: m.EditorPage })));
const VaultPage = lazy(() => loadVault().then((m) => ({ default: m.VaultPage })));

const CHUNK_ERR_RE = /Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError|error loading dynamically imported module/i;

class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidUpdate(prevProps: { resetKey?: string }) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  componentDidCatch(error: Error) {
    if (CHUNK_ERR_RE.test(error.message)) {
      try {
        const prev = Number(sessionStorage.getItem('latism:chunk-reload') ?? '0');
        if (!prev || Date.now() - prev > 15_000) {
          sessionStorage.setItem('latism:chunk-reload', String(Date.now()));
          location.reload();
        }
      } catch {
        /* sessionStorage blocked */
      }
    }
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="center-page">
        <h2>Something went wrong</h2>
        <p className="muted">{this.state.error.message || 'An unexpected error occurred.'}</p>
        <div className="dialog-actions">
          <button className="btn" onClick={() => location.assign('/')}>Back to projects</button>
          <button className="btn btn-primary" onClick={() => location.reload()}>Reload</button>
        </div>
      </div>
    );
  }
}

/** Once the list page is up, prefetch only the workspace matching the current section. */
function usePrefetch(route: string) {
  useEffect(() => {
    if (route !== '/' && route !== '/vaults') return;
    const idle = window.requestIdleCallback ?? ((f: () => void) => window.setTimeout(f, 1500));
    const handle = idle(() => {
      if (route === '/vaults') void loadVault();
      else void loadEditor();
    });
    return () => {
      if (typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(handle as number);
      else window.clearTimeout(handle as number);
    };
  }, [route]);
}

function AppShell() {
  const route = useRoute();
  const user = useUser();
  // undefined while loading; null when nobody is signed in.
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .me()
      .then((s) => {
        // Signed-in users get their name from their email instead of being asked for one.
        if (s?.email && !user.name) setUserName(nameFromEmail(s.email));
        setSession(s);
      })
      .catch((e: Error) => setError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (error) {
    return (
      <div className="center-page">
        <h2>Could not reach Latism</h2>
        <p className="muted">{error}</p>
        <button className="btn btn-primary" onClick={() => location.reload()}>Reload</button>
      </div>
    );
  }
  if (session === undefined) return <div className="center-page muted">Loading…</div>;
  if (session === null) return <Landing />;
  return <Signedin session={session} route={route} />;
}

export function App() {
  return (
    <ErrorBoundary>
      <AppShell />
    </ErrorBoundary>
  );
}

function Signedin({ session, route }: { session: Session; route: string }) {
  usePrefetch(route);

  const project = route.match(/^\/project\/([a-z0-9]+)/)?.[1];
  const vault = route.match(/^\/vault\/([a-z0-9]+)/)?.[1];
  return (
    <SessionContext.Provider value={session}>
      <DialogProvider>
        <ErrorBoundary resetKey={route}>
          <Suspense fallback={<div className="center-page muted">Loading workspace…</div>}>
            {project ? (
              <EditorPage key={project} projectId={project} />
            ) : vault ? (
              <VaultPage key={vault} projectId={vault} />
            ) : (
              <ProjectList section={route === '/vaults' ? 'vault' : 'latex'} />
            )}
          </Suspense>
        </ErrorBoundary>
      </DialogProvider>
    </SessionContext.Provider>
  );
}
