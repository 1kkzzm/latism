import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { navigate } from '../router';
import { api, AuthExpiredError, canEdit, canManage, kindOf, zipUrl, type ProjectKind, type ProjectMeta, type TemplateInfo } from '../api';
import { Modal, useDialog } from '../components/Dialog';
import { ConnectAiDialog } from '../components/ConnectAi';
import { ImportGitHubDialog } from '../components/GitHub';
import { SnapshotsDialog } from '../components/Snapshots';
import { Icon } from '../components/Icon';
import { AppearanceToggle, Wordmark } from '../components/Marks';
import { signInUrl, signOut, signOutUrl, useSession } from '../session';
import { displayName, useUser } from '../user';
import { foldText } from '../vault/links';

const PINNED_KEY = 'latism:pinned-projects';
const SORT_KEY = 'latism:list-sort';

function loadPinned(): Set<string> {
  try {
    const raw = localStorage.getItem(PINNED_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((x): x is string => typeof x === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function loadSort(): 'updated' | 'name' {
  try {
    return localStorage.getItem(SORT_KEY) === 'name' ? 'name' : 'updated';
  } catch {
    return 'updated';
  }
}

const ENGINE_LABEL = { pdflatex: 'pdfLaTeX', xelatex: 'XeLaTeX', lualatex: 'LuaLaTeX' } as const;

function relativeTime(iso: string): string {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} h ago`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)} days ago`;
  return new Date(iso).toLocaleDateString('en-US');
}

/** The two sections of the list: LaTeX projects ("/") and vaults of Markdown notes ("/vaults"). */
const SECTION = {
  latex: {
    tab: 'LaTeX',
    route: '/',
    open: 'project',
    noun: 'project',
    blurb: 'Write and compile LaTeX, collaborate in real time.',
  },
  vault: {
    tab: 'Vaults',
    route: '/vaults',
    open: 'vault',
    noun: 'vault',
    blurb: 'Markdown notes that link to each other.',
  },
} as const;

export const openUrl = (p: { id: string; kind?: ProjectKind }) => `/${SECTION[kindOf(p)].open}/${p.id}`;

export function ProjectList({ section = 'latex' }: { section?: ProjectKind }) {
  const sec = SECTION[section];
  const dialog = useDialog();
  const session = useSession();
  const user = useUser();
  const [projects, setProjects] = useState<ProjectMeta[] | null>(null);
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [texInfo, setTexInfo] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [authExpired, setAuthExpired] = useState(false);
  const [creating, setCreating] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [historyProject, setHistoryProject] = useState<ProjectMeta | null>(null);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [fromGithub, setFromGithub] = useState(false);
  const [query, setQuery] = useState('');
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(loadPinned);
  const [ownerFilter, setOwnerFilter] = useState<'all' | 'mine' | 'shared'>('all');
  const [sortBy, setSortBy] = useState<'updated' | 'name'>(loadSort);

  const togglePin = useCallback((id: string) => {
    setPinnedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(PINNED_KEY, JSON.stringify([...next]));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const load = () =>
    api
      .projects()
      .then((list) => {
        setProjects(list);
        setAuthExpired(false);
      })
      .catch((e) => {
        setAuthExpired(e instanceof AuthExpiredError);
        setError(e.message);
      });

  useEffect(() => {
    load();
    api.templates().then(setTemplates).catch(() => {});
    api.info().then((i) => setTexInfo(i.tex)).catch(() => setTexInfo(null));
  }, []);

  const open = (p: ProjectMeta) => navigate(openUrl(p));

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

  const leave = async (p: ProjectMeta) => {
    const ok = await dialog.confirm({
      title: 'Leave project',
      message: `Remove yourself from "${p.name}"? You will need ${p.owner ?? 'the owner'} to share it again to get back in.`,
      confirmLabel: 'Leave',
      danger: true,
    });
    if (!ok || !session.email) return;
    await api.removeMember(p.id, session.email).catch((e) => setError(e.message));
    load();
  };

  const claim = async (p: ProjectMeta) => {
    await api.claimProject(p.id).catch((e) => setError(e.message));
    load();
  };

  const exportVault = async (p: ProjectMeta) => {
    if (exportingId) return;
    setExportingId(p.id);
    try {
      const created = await api.exportVaultToLatex(p.id, '');
      navigate(`/project/${created.id}`);
    } catch (e) {
      setError((e as Error).message);
      setExportingId(null);
    }
  };

  const mine = useMemo(() => (projects ?? []).filter((p) => kindOf(p) === section), [projects, section]);
  const hasShared = useMemo(() => mine.some((p) => p.role === 'editor' || p.role === 'viewer'), [mine]);
  const activeOwnerFilter = hasShared ? ownerFilter : 'all';
  const foldedQuery = foldText(query.trim());
  const filtered = useMemo(() => {
    const list = mine.filter((p) => {
      if (activeOwnerFilter === 'mine' && (p.role === 'editor' || p.role === 'viewer')) return false;
      if (activeOwnerFilter === 'shared' && p.role !== 'editor' && p.role !== 'viewer') return false;
      if (foldedQuery && !foldText(p.name).includes(foldedQuery)) return false;
      return true;
    });
    return [...list].sort((a, b) => {
      const ap = pinnedIds.has(a.id) ? 0 : 1;
      const bp = pinnedIds.has(b.id) ? 0 : 1;
      if (ap !== bp) return ap - bp;
      if (sortBy === 'name') return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
  }, [mine, activeOwnerFilter, foldedQuery, pinnedIds, sortBy]);
  // Signed in but not invited yet: nothing to start, only what gets shared later.
  const canCreate = session.canCreate !== false;

  return (
    <div className="list-page">
      <header className="list-header">
        <div className="brand-row">
          <div>
            <Wordmark as="h1" />
            <p className="muted">{sec.blurb}</p>
          </div>
        </div>
        {session.email && (
          <div className="account">
            <span className="account-email" title="Signed in">{session.email}</span>
            <a
              className="account-signout"
              href={signOutUrl(session.auth)}
              onClick={(e) => {
                if (session.auth !== 'google' || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                void signOut(session.auth);
              }}
            >
              Sign out
            </a>
          </div>
        )}
        <div className="list-actions">
          <AppearanceToggle className="btn btn-icon" />
          <button className="btn" onClick={() => setGuideOpen(true)} title="Shortcuts, gestures and workspace features">
            <Icon name="bulb" />
            Guide
          </button>
          <button className="btn" onClick={() => setConnecting(true)} title="Let Claude, ChatGPT or Codex work in your projects">
            <Icon name="sparkle" />
            Connect AI
          </button>
          {canCreate && (
            <>
              <button className="btn" onClick={() => setFromGithub(true)} title={`Import a GitHub repository as a ${sec.noun}`}>
                <Icon name="github" />
                GitHub
              </button>
              <button className="btn btn-primary" onClick={() => setCreating(true)}>
                <Icon name="plus" />
                New {sec.noun}
              </button>
            </>
          )}
        </div>
      </header>

      <nav className="section-tabs" aria-label="Sections">
        {(Object.keys(SECTION) as ProjectKind[]).map((k) => (
          <a key={k} className="section-tab" href={SECTION[k].route} aria-current={k === section ? 'page' : undefined}>
            {SECTION[k].tab}
          </a>
        ))}
      </nav>

      {texInfo === null && section === 'latex' && (
        <div className="banner banner-error" role="alert">
          <code>latexmk</code> was not found on the server. Install MiKTeX or TeX Live to compile documents.
        </div>
      )}
      {error && (
        <div className="banner banner-error" role="alert">
          <span>
            {error}
            {authExpired && (
              <>
                {' · '}
                <a className="link-btn" href={signInUrl()}>Sign in again</a>
              </>
            )}
          </span>
          <button className="icon-btn" onClick={() => setError(null)} aria-label="Dismiss">
            <Icon name="close" />
          </button>
        </div>
      )}

      <main className="list-main">
        {mine.length > 0 && (
          <div className="list-controls">
            <label className="search">
              <Icon name="search" className="search-icon" />
              <input
                className="text-input"
                type="search"
                aria-label={`Search ${sec.noun}s`}
                placeholder={`Search ${sec.noun}s…`}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            {hasShared && (
              <div className="filter-pills" role="group" aria-label="Filter by ownership">
                {(['all', 'mine', 'shared'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    className={`filter-pill ${activeOwnerFilter === f ? 'active' : ''}`}
                    onClick={() => setOwnerFilter(f)}
                  >
                    {f === 'all' ? 'All' : f === 'mine' ? 'Mine' : 'Shared with me'}
                  </button>
                ))}
              </div>
            )}
            <select
              className="select select-small list-sort"
              aria-label="Sort order"
              value={sortBy}
              onChange={(e) => {
                const next = e.target.value === 'name' ? 'name' : 'updated';
                setSortBy(next);
                try {
                  localStorage.setItem(SORT_KEY, next);
                } catch {
                  /* ignore */
                }
              }}
            >
              <option value="updated">Last modified</option>
              <option value="name">Name (A–Z)</option>
            </select>
          </div>
        )}
        {projects === null && <p className="muted">Loading…</p>}
        {projects && mine.length === 0 && canCreate && (
          <div className="empty-state">
            <h2>No {sec.noun}s yet</h2>
            <p className="muted">
              {section === 'vault'
                ? 'A vault is a folder of Markdown notes that link to each other. Start an empty one, or import a .zip or .md file.'
                : 'Create your first project from a template, or import a .zip archive or .tex file.'}
            </p>
          </div>
        )}
        {projects && mine.length === 0 && !canCreate && (
          <div className="empty-state">
            <h2>Nothing here yet</h2>
            <p className="muted">Sign in to start projects of your own. Projects shared with your email appear here.</p>
          </div>
        )}
        {mine.length > 0 && filtered.length === 0 && (
          <p className="muted no-results">
            {query.trim() ? `No ${sec.noun} matches “${query.trim()}”.` : `No ${sec.noun} matches the selected filter.`}
          </p>
        )}
        {filtered.length > 0 && (
          <div className={`project-table ${section === 'vault' ? 'vaults' : ''}`} role="table" aria-label={section === 'vault' ? 'Vaults' : 'Projects'}>
            <div className="project-row project-head" role="row">
              <span role="columnheader">{section === 'vault' ? 'Vault' : 'Project'}</span>
              {section === 'latex' && <span role="columnheader">Compiler</span>}
              <span role="columnheader">Last modified</span>
              <span role="columnheader" className="sr-only">Actions</span>
            </div>
            {filtered.map((p) => (
              <div key={p.id} className="project-row" role="row">
                <span role="cell" className="project-title">
                  <a className="project-link" href={openUrl(p)}>{p.name}</a>
                  {(p.role === 'editor' || p.role === 'viewer') && p.owner && (
                    <span className="project-sub">
                      Shared by {p.owner}
                      {p.role === 'viewer' && ' · View only'}
                    </span>
                  )}
                  {p.role === 'admin' && p.owner && <span className="project-sub">Owned by {p.owner}</span>}
                  {session.auth !== 'none' && !p.owner && (
                    <span className="project-sub">
                      No owner yet
                      {session.admin && (
                        <>
                          {' · '}
                          <button className="link-btn" onClick={() => claim(p)} title="Make this project yours so you can share it">
                            Claim it
                          </button>
                        </>
                      )}
                    </span>
                  )}
                </span>
                {section === 'latex' && <span role="cell" className="muted project-engine">{ENGINE_LABEL[p.engine]}</span>}
                <span role="cell" className="muted project-time tabular" title={new Date(p.updatedAt).toLocaleString()}>
                  {relativeTime(p.updatedAt)}
                </span>
                <span role="cell" className="row-actions">
                  <button
                    className={`row-action ${pinnedIds.has(p.id) ? 'pinned' : ''}`}
                    onClick={() => togglePin(p.id)}
                    aria-pressed={pinnedIds.has(p.id)}
                    aria-label={pinnedIds.has(p.id) ? `Unpin ${p.name}` : `Pin ${p.name}`}
                    title={pinnedIds.has(p.id) ? 'Unpin' : 'Pin to top'}
                  >
                    <Icon name="star" />
                  </button>
                  {canEdit(p.role) && (
                    <button className="row-action" onClick={() => rename(p)} aria-label={`Rename ${p.name}`} title="Rename">
                      <Icon name="pencil" />
                    </button>
                  )}
                  <button
                    className="row-action"
                    onClick={() => setHistoryProject(p)}
                    aria-label={`Version history of ${p.name}`}
                    title="Version history"
                  >
                    <Icon name="history" />
                  </button>
                  {section === 'vault' && canCreate && (
                    <button
                      className="row-action"
                      disabled={exportingId === p.id}
                      onClick={() => void exportVault(p)}
                      aria-label={`Export ${p.name} to LaTeX`}
                      title="Export main note to a LaTeX project"
                    >
                      <Icon name="pdf" />
                    </button>
                  )}
                  <button className="row-action" onClick={() => duplicate(p)} aria-label={`Duplicate ${p.name}`} title="Duplicate">
                    <Icon name="copy" />
                  </button>
                  <a className="row-action" href={zipUrl(p.id)} aria-label={`Download ${p.name} as .zip`} title="Download .zip">
                    <Icon name="download" />
                  </a>
                  {canManage(p.role) ? (
                    <button className="row-action danger" onClick={() => remove(p)} aria-label={`Delete ${p.name}`} title="Delete">
                      <Icon name="trash" />
                    </button>
                  ) : (
                    <button className="row-action danger" onClick={() => leave(p)} aria-label={`Leave ${p.name}`} title="Leave project">
                      <Icon name="leave" />
                    </button>
                  )}
                </span>
              </div>
            ))}
          </div>
        )}
      </main>

      {connecting && <ConnectAiDialog onClose={() => setConnecting(false)} />}
      {guideOpen && <GuideDialog onClose={() => setGuideOpen(false)} />}
      {historyProject && (
        <SnapshotsDialog
          projectId={historyProject.id}
          editable={canEdit(historyProject.role)}
          by={session.email ?? displayName(user)}
          onRestored={() => load()}
          onClose={() => setHistoryProject(null)}
        />
      )}
      {fromGithub && (
        <ImportGitHubDialog
          kind={section}
          onClose={() => setFromGithub(false)}
          onImported={(p) => {
            setFromGithub(false);
            navigate(openUrl(p));
          }}
        />
      )}
      {creating && (
        <NewProjectDialog
          kind={section}
          templates={templates.filter((t) => kindOf(t) === section)}
          onClose={() => setCreating(false)}
          onCreated={(created) => open(created)}
        />
      )}
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function primaryImportStem(files: File[], vault: boolean): string {
  const zip = files.find((f) => /\.zip$/i.test(f.name));
  if (zip) return zip.name.replace(/\.zip$/i, '');
  const main = vault
    ? files.find((f) => /\.(md|markdown)$/i.test(f.name))
    : (files.find((f) => /^main\.tex$/i.test(f.name)) ?? files.find((f) => /\.tex$/i.test(f.name)));
  return main ? main.name.replace(/\.(tex|md|markdown)$/i, '') : '';
}

function validateImportFiles(files: File[], vault: boolean): string | null {
  if (files.some((f) => /\.zip$/i.test(f.name))) {
    return files.length === 1 ? null : 'Drop a single .zip archive, or source files without a .zip.';
  }
  if (vault) {
    return files.some((f) => /\.(md|markdown)$/i.test(f.name))
      ? null
      : 'Select a .zip archive or at least one .md file.';
  }
  return files.some((f) => /\.tex$/i.test(f.name))
    ? null
    : 'Select a .zip archive or at least one .tex file.';
}

function NewProjectDialog({
  kind,
  templates,
  onClose,
  onCreated,
}: {
  kind: ProjectKind;
  templates: TemplateInfo[];
  onClose: () => void;
  onCreated: (project: ProjectMeta) => void;
}) {
  const [name, setName] = useState('');
  const vault = kind === 'vault';
  const [template, setTemplate] = useState(templates[0]?.id ?? (vault ? 'vault' : 'blank'));
  const [importFiles, setImportFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);

  const importing = importFiles.length > 0;
  const totalBytes = importFiles.reduce((sum, f) => sum + f.size, 0);
  const primaryStem = primaryImportStem(importFiles, vault);

  const pickFiles = (list: FileList | File[]) => {
    const files = Array.from(list);
    if (!files.length) return;
    const err = validateImportFiles(files, vault);
    if (err) {
      setError(err);
      return;
    }
    setError(null);
    setImportFiles(files);
    if (!name.trim()) {
      const stem = primaryImportStem(files, vault);
      if (stem && !/^main$/i.test(stem)) setName(stem);
    }
  };

  const clearImport = () => {
    setImportFiles([]);
    setError(null);
    if (fileInput.current) fileInput.current.value = '';
  };

  const submit = async (chosenTemplate?: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (!chosenTemplate && importFiles.length > 0) {
        onCreated(await api.importProject(importFiles, { name, kind }));
      } else {
        const finalName = name.trim() || (vault ? 'Untitled vault' : 'Untitled project');
        onCreated(await api.createProject(finalName, chosenTemplate ?? template));
      }
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const summaryTitle =
    importFiles.length === 1
      ? importFiles[0].name
      : `${importFiles.length} files (${primaryStem || importFiles[0]?.name})`;

  return (
    <Modal title={vault ? 'New vault' : 'New project'} onClose={onClose} wide={!vault}>
      <div
        onDragEnter={(e) => {
          e.preventDefault();
          dragDepth.current += 1;
          setDragging(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          dragDepth.current = 0;
          setDragging(false);
          if (e.dataTransfer.files.length) pickFiles(e.dataTransfer.files);
        }}
      >
        <label className="field-label" htmlFor="project-name">{vault ? 'Vault name' : 'Project name'}</label>
        <input
          id="project-name"
          className="text-input"
          autoFocus
          placeholder={vault ? 'e.g. Course notes' : 'e.g. Internship report'}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void submit()}
        />
        {!vault && <div className="field-label">Template</div>}
        {!vault && (
          <div className="template-grid">
            {templates.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`template-card ${!importing && template === t.id ? 'selected' : ''}`}
                aria-pressed={!importing && template === t.id}
                onClick={() => {
                  setTemplate(t.id);
                  setImportFiles([]);
                  setError(null);
                }}
                onDoubleClick={() => {
                  setTemplate(t.id);
                  setImportFiles([]);
                  setError(null);
                  void submit(t.id);
                }}
              >
                <span className="template-name">{t.name}</span>
                <span className="template-desc">{t.description}</span>
              </button>
            ))}
          </div>
        )}

        <div className="field-label">{vault ? 'Or import files' : 'Or import .zip / .tex'}</div>
        <div className={`import-dropzone ${dragging ? 'dragging' : ''} ${importing ? 'has-files' : ''}`}>
          <button
            type="button"
            className="import-dropzone-pick"
            onClick={() => fileInput.current?.click()}
          >
            <Icon name={importing ? 'check' : 'upload'} className="import-dropzone-icon" />
            <span className="import-dropzone-copy">
              <span className="import-dropzone-title">
                {importing
                  ? summaryTitle
                  : vault
                    ? 'Drop a .zip or .md file here, or click to browse'
                    : 'Drop a .zip or .tex file here, or click to browse'}
              </span>
              <span className="import-dropzone-sub">
                {importing
                  ? `${formatBytes(totalBytes)} ready to import`
                  : vault
                    ? 'Single .zip archive or Markdown notes'
                    : 'Single .zip archive, or one or more .tex files'}
              </span>
            </span>
          </button>
          {importing && (
            <button type="button" className="btn-small import-clear" onClick={clearImport}>
              Clear
            </button>
          )}
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            accept={vault ? '.zip,.md,.markdown' : '.zip,.tex,.bib,.cls,.sty,.png,.jpg,.jpeg,.pdf'}
            onChange={(e) => {
              if (e.target.files?.length) pickFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </div>

        {error && <p className="error-text small import-error" role="alert">{error}</p>}

        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={() => void submit()} disabled={busy}>
            {busy
              ? (importing ? 'Importing…' : 'Creating…')
              : importing
                ? (vault ? 'Import vault' : 'Import project')
                : (vault ? 'Create vault' : 'Create project')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function GuideDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Workspace guide & shortcuts" onClose={onClose} wide>
      <div className="guide-grid">
        <section className="guide-section">
          <h3>LaTeX editor</h3>
          <ul className="guide-list">
            <li><kbd>Ctrl</kbd>+<kbd>S</kbd> or <kbd>Ctrl</kbd>+<kbd>Enter</kbd> — Quick 1-pass compile of the open <code>.tex</code> file</li>
            <li><kbd>Ctrl</kbd>+<kbd>P</kbd> / <kbd>Ctrl</kbd>+<kbd>\</kbd> — Quick file switcher / toggle file tree</li>
            <li><kbd>Ctrl</kbd>+<kbd>F</kbd> in PDF / <kbd>Ctrl</kbd>+click — Find text in PDF &amp; SyncTeX jump</li>
            <li><kbd>Ctrl</kbd>+<kbd>V</kbd> screenshot or spreadsheet cells — Save PNGs or paste Excel/Sheets tables as <code>booktabs</code></li>
            <li><code>+ DOI / arXiv</code> in <code>.bib</code> files — Auto-fetch formatted BibTeX entries</li>
            <li>Live lint quick fixes, <code>/</code> slash templates &amp; <kbd>Ctrl</kbd>+<kbd>K</kbd> AI rewrite</li>
          </ul>
        </section>
        <section className="guide-section">
          <h3>Vaults &amp; shared tools</h3>
          <ul className="guide-list">
            <li><kbd>Ctrl</kbd>+<kbd>O</kbd> — Quick switcher to jump to or create any note</li>
            <li><kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> — Accent-insensitive search across all files</li>
            <li><code>[[</code> — Link notes (accent-insensitive) with live backlinks &amp; whole-project outline</li>
            <li><b>Export to LaTeX</b> — Turn any vault note + images into a LaTeX project (icon in row or editor header)</li>
            <li><b>History</b> — Bookmark snapshots, compare line diffs, and safely restore files or whole projects</li>
            <li>Star/pin important projects and filter or sort the home dashboard</li>
          </ul>
        </section>
      </div>
      <div className="dialog-actions">
        <button className="btn btn-primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}
