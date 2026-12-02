import { Component, Suspense, lazy, useCallback, useEffect, useState, type ReactNode } from 'react';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { api, setProjectShareToken, type Session } from './api';
import { DialogProvider } from './components/Dialog';
import { WelcomeNameModal } from './components/WelcomeNameModal';
import { Landing } from './pages/Landing';
import { ProjectList } from './pages/ProjectList';
import { useRoute, useSearch } from './router';
import { SessionContext } from './session';
import { setUserName } from './user';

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
  const search = useSearch();
  // undefined while loading; null when nobody is signed in.
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .me()
      .then((s) => {
        if (s?.name) setUserName(s.name);
        else if (s?.email) setUserName('');
        setSession(s);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  const handleNameSaved = useCallback((name: string) => {
    setUserName(name);
    setSession((prev) => (prev ? { ...prev, name } : prev));
  }, []);

  const routeProjectId = route.match(/^\/(?:project|vault)\/([a-z0-9]+)/)?.[1] ?? null;
  const shareToken = routeProjectId ? (new URLSearchParams(search).get('share')?.trim() || null) : null;
  // Register synchronously before child workspaces run their initial fetch / WebSocket effects.
  setProjectShareToken(routeProjectId, shareToken);

  // Opened on a project or vault: load the workspace's code and the project alongside the sign-in check,
  // not one after the other.
  useEffect(() => {
    if (!routeProjectId) return;
    void (route.startsWith('/vault/') ? loadVault() : loadEditor()).catch(() => {});
    api.prefetchProject(routeProjectId);
    // pdf.js's worker is the largest script and the PDF waits for it: fetch it into the cache now.
    if (route.startsWith('/project/')) void fetch(pdfWorkerUrl).catch(() => {});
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
  if (session === null) {
    if (routeProjectId && shareToken) {
      return (
        <Signedin
          session={{ email: null, admin: false, auth: 'google', canCreate: false, guest: true }}
          route={route}
          search={search}
          onNameSaved={handleNameSaved}
        />
      );
    }
    return <Landing />;
  }
  return <Signedin session={session} route={route} search={search} onNameSaved={handleNameSaved} />;
}

export function App() {
  return (
    <ErrorBoundary>
      <AppShell />
    </ErrorBoundary>
  );
}

function Signedin({
  session,
  route,
  search,
  onNameSaved,
}: {
  session: Session;
  route: string;
  search: string;
  onNameSaved: (name: string) => void;
}) {
  usePrefetch(route);

  const project = route.match(/^\/project\/([a-z0-9]+)/)?.[1];
  const vault = route.match(/^\/vault\/([a-z0-9]+)/)?.[1];
  return (
    <SessionContext.Provider value={session}>
      <DialogProvider>
        <ErrorBoundary resetKey={route + search}>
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
        {session.email && !session.name && <WelcomeNameModal email={session.email} onSaved={onNameSaved} />}
      </DialogProvider>
    </SessionContext.Provider>
  );
}
