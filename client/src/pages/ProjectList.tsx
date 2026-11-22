import { useEffect, useRef, useState } from 'react';
import { api, zipUrl, type ProjectMeta, type TemplateInfo } from '../api';
import { Modal, useDialog } from '../components/Dialog';

const ENGINE_LABEL = { pdflatex: 'pdfLaTeX', xelatex: 'XeLaTeX', lualatex: 'LuaLaTeX' } as const;

function relativeTime(iso: string): string {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} h ago`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)} days ago`;
  return new Date(iso).toLocaleDateString('en-US');
}

export function ProjectList() {
  const dialog = useDialog();
  const [projects, setProjects] = useState<ProjectMeta[] | null>(null);
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [texInfo, setTexInfo] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState('');
  const zipInput = useRef<HTMLInputElement>(null);

  const load = () =>
    api.projects().then(setProjects).catch((e) => setError(e.message));

  useEffect(() => {
    load();
    api.templates().then(setTemplates).catch(() => {});
    api.info().then((i) => setTexInfo(i.tex)).catch(() => setTexInfo(null));
  }, []);

  const open = (id: string) => (location.hash = `#/project/${id}`);

  const importZip = async (file: File) => {
    try {
      open((await api.importZip(file)).id);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const rename = async (p: ProjectMeta) => {
    const name = await dialog.prompt({ title: 'Rename project', defaultValue: p.name, confirmLabel: 'Save' });
    if (!name) return;
    await api.updateProject(p.id, { name }).catch((e) => setError(e.message));
    load();
  };

  const duplicate = async (p: ProjectMeta) => {
    await api.duplicateProject(p.id).catch((e) => setError(e.message));
    load();
  };

  const remove = async (p: ProjectMeta) => {
    const ok = await dialog.confirm({
      title: 'Delete project',
      message: `Permanently delete "${p.name}" and all its files? This cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    await api.deleteProject(p.id).catch((e) => setError(e.message));
    load();
  };

  const filtered = (projects ?? []).filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <div className="list-page">
      <header className="list-header">
        <div className="brand-row">
          <span className="brand-mark large">TeX</span>
          <div>
            <h1>LaTeX Studio</h1>
            <p className="muted">Write and compile LaTeX, collaborate in real time.</p>
          </div>
        </div>
        <div className="list-actions">
          <button className="btn" onClick={() => zipInput.current?.click()} title="For example a .zip downloaded from Overleaf">Import .zip</button>
          <input
            ref={zipInput}
            type="file"
            accept=".zip"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) importZip(f);
              e.target.value = '';
            }}
          />
          <button className="btn btn-primary" onClick={() => setCreating(true)}>＋ New project</button>
        </div>
      </header>

      {texInfo === null && (
        <div className="banner banner-error">
          <code>latexmk</code> was not found on the server. Install MiKTeX or TeX Live to compile documents.
        </div>
      )}
      {error && (
        <div className="banner banner-error" onClick={() => setError(null)}>{error}</div>
      )}

      <main className="list-main">
        {projects && projects.length > 0 && (
          <input className="text-input search" placeholder="Search projects…" value={query} onChange={(e) => setQuery(e.target.value)} />
        )}
        {projects === null && <p className="muted">Loading…</p>}
        {projects?.length === 0 && (
          <div className="empty-state">
            <h2>No projects yet</h2>
            <p className="muted">Create your first project from a template, or import a .zip (for example from Overleaf).</p>
            <button className="btn btn-primary" onClick={() => setCreating(true)}>＋ Create project</button>
          </div>
        )}
        {filtered.length > 0 && (
          <table className="project-table">
            <thead>
              <tr>
                <th>Project</th>
                <th>Compiler</th>
                <th>Last modified</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {filtered.map((p) => (
                <tr key={p.id} onClick={() => open(p.id)}>
                  <td className="project-title">{p.name}</td>
                  <td className="muted">{ENGINE_LABEL[p.engine]}</td>
                  <td className="muted">{relativeTime(p.updatedAt)}</td>
                  <td className="row-actions" onClick={(e) => e.stopPropagation()}>
                    <button className="btn-small" onClick={() => rename(p)}>Rename</button>
                    <button className="btn-small" onClick={() => duplicate(p)}>Duplicate</button>
                    <a className="btn-small" href={zipUrl(p.id)}>Download .zip</a>
                    <button className="btn-small danger" onClick={() => remove(p)}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </main>

      {creating && (
        <NewProjectDialog
          templates={templates}
          onClose={() => setCreating(false)}
          onCreate={async (name, template) => {
            try {
              open((await api.createProject(name, template)).id);
            } catch (e) {
              setError((e as Error).message);
              setCreating(false);
            }
          }}
        />
      )}
    </div>
  );
}

function NewProjectDialog({
  templates,
  onClose,
  onCreate,
}: {
  templates: TemplateInfo[];
  onClose: () => void;
  onCreate: (name: string, template: string) => void;
}) {
  const [name, setName] = useState('');
  const [template, setTemplate] = useState(templates.find((t) => t.id === 'report')?.id ?? templates[0]?.id ?? 'blank');
  const [busy, setBusy] = useState(false);

  const submit = () => {
    if (busy) return;
    setBusy(true);
    onCreate(name.trim() || 'Untitled project', template);
  };

  return (
    <Modal title="New project" onClose={onClose} wide>
      <label className="field-label" htmlFor="project-name">Project name</label>
      <input
        id="project-name"
        className="text-input"
        autoFocus
        placeholder="e.g. Internship report"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && submit()}
      />
      <div className="field-label">Template</div>
      <div className="template-grid">
        {templates.map((t) => (
          <button
            key={t.id}
            className={`template-card ${template === t.id ? 'selected' : ''}`}
            onClick={() => setTemplate(t.id)}
            onDoubleClick={submit}
          >
            <div className="template-name">{t.name}</div>
            <div className="template-desc">{t.description}</div>
          </button>
        ))}
      </div>
      <div className="dialog-actions">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={submit} disabled={busy}>{busy ? 'Creating…' : 'Create project'}</button>
      </div>
    </Modal>
  );
}
