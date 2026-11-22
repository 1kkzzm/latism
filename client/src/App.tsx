import { useEffect, useState } from 'react';
import { DialogProvider } from './components/Dialog';
import { EditorPage } from './pages/EditorPage';
import { ProjectList } from './pages/ProjectList';

/** Hash routes: "#/" lists projects, "#/project/<id>" opens the editor. */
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
  const project = route.match(/^\/project\/([a-z0-9]+)/)?.[1];
  return (
    <DialogProvider>
      {project ? <EditorPage key={project} projectId={project} /> : <ProjectList />}
    </DialogProvider>
  );
}
