import { Suspense, lazy, useEffect, useState } from 'react';
import { api, type Session } from './api';
import { DialogProvider } from './components/Dialog';
import { EditorPage } from './pages/EditorPage';
import { Landing } from './pages/Landing';
import { ProjectList } from './pages/ProjectList';
import { SessionContext, nameFromEmail } from './session';
import { setUserName, useUser } from './user';

// The vault workspace (Markdown, KaTeX, highlighting) loads only when a vault is opened.
const VaultPage = lazy(() => import('./pages/VaultPage').then((m) => ({ default: m.VaultPage })));

/** Hash routes: "#/" lists projects, "#/vaults" lists vaults, "#/project/<id>" and "#/vault/<id>" open them. */
function useRoute(): string {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const onChange = () => setHash(location.hash);
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return hash.replace(/^#/, '') || '/';
}

export function App() {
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
  if (session === undefined) return null;
  if (session === null) return <Landing />;

  const project = route.match(/^\/project\/([a-z0-9]+)/)?.[1];
  const vault = route.match(/^\/vault\/([a-z0-9]+)/)?.[1];
  return (
    <SessionContext.Provider value={session}>
      <DialogProvider>
        {project ? (
          <EditorPage key={project} projectId={project} />
        ) : vault ? (
          <Suspense fallback={null}>
            <VaultPage key={vault} projectId={vault} />
          </Suspense>
        ) : (
          <ProjectList section={route === '/vaults' ? 'vault' : 'latex'} />
        )}
      </DialogProvider>
    </SessionContext.Provider>
  );
}
