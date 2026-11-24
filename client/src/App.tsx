import { Suspense, lazy, useEffect, useState } from 'react';
import { api, type Session } from './api';
import { DialogProvider } from './components/Dialog';
import { Landing } from './pages/Landing';
import { useRoute } from './router';
import { SessionContext, nameFromEmail } from './session';
import { setUserName, useUser } from './user';

// Each page loads its own code: the LaTeX editor (CodeMirror, pdf.js, Yjs) and the vault workspace
// (Markdown, KaTeX, highlighting) are big, the list and the home page are not.
const loadEditor = () => import('./pages/EditorPage');
const loadVault = () => import('./pages/VaultPage');
const EditorPage = lazy(() => loadEditor().then((m) => ({ default: m.EditorPage })));
const VaultPage = lazy(() => loadVault().then((m) => ({ default: m.VaultPage })));
const ProjectList = lazy(() => import('./pages/ProjectList').then((m) => ({ default: m.ProjectList })));

/** Once a page is up, fetch the editors in the background, so opening a project or vault is instant. */
function usePrefetch(ready: boolean) {
  useEffect(() => {
    if (!ready) return;
    const idle = window.requestIdleCallback ?? ((f: () => void) => window.setTimeout(f, 1500));
    idle(() => {
      void loadEditor();
      void loadVault();
    });
  }, [ready]);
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
  return <Signedin session={session} route={route} />;
}

function Signedin({ session, route }: { session: Session; route: string }) {
  usePrefetch(true);

  const project = route.match(/^\/project\/([a-z0-9]+)/)?.[1];
  const vault = route.match(/^\/vault\/([a-z0-9]+)/)?.[1];
  return (
    <SessionContext.Provider value={session}>
      <DialogProvider>
        <Suspense fallback={null}>
          {project ? (
            <EditorPage key={project} projectId={project} />
          ) : vault ? (
            <VaultPage key={vault} projectId={vault} />
          ) : (
            <ProjectList section={route === '/vaults' ? 'vault' : 'latex'} />
          )}
        </Suspense>
      </DialogProvider>
    </SessionContext.Provider>
  );
}
