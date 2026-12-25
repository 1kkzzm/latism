import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { navigate } from '../router';
import {
  api, AuthExpiredError, canEdit, canManage, kindOf, zipUrl,
  type AuthMode, type ProjectKind, type ProjectMeta, type TemplateInfo,
} from '../api';
import { Modal, useDialog } from '../components/Dialog';
import { ShareByEmailDialog, ShareDialog } from '../components/Share';
import { ConnectAiDialog } from '../components/ConnectAi';
import { ImportGitHubDialog } from '../components/GitHub';
import { SettingsModal } from '../components/SettingsModal';
import { TeamsDialog } from '../components/Teams';
import { SnapshotsDialog } from '../components/Snapshots';
import { Icon } from '../components/Icon';
import { Wordmark } from '../components/Marks';
import { Menu, MENU_SEPARATOR } from '../components/Menu';
import { nameFromEmail, signInUrl, signOut, signOutUrl, useSession } from '../session';
import { displayName, useUser } from '../user';
import { foldText } from '../vault/links';

const ENGINE_LABEL = { pdflatex: 'pdfLaTeX', xelatex: 'XeLaTeX', lualatex: 'LuaLaTeX' } as const;
const PINNED_KEY = 'latism:pinned-projects';
const SORT_KEY = 'latism:list-sort';
/** Below this many projects, looking is quicker than searching. */
const SEARCH_FROM = 7;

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
  },
  vault: {
    tab: 'Vaults',
    route: '/vaults',
    open: 'vault',
    noun: 'vault',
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
  const [createTemplateId, setCreateTemplateId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [teamsOpen, setTeamsOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [historyProject, setHistoryProject] = useState<ProjectMeta | null>(null);
  const [shareProject, setShareProject] = useState<ProjectMeta | null>(null);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [fromGithub, setFromGithub] = useState(false);
  const [query, setQuery] = useState('');
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(loadPinned);
  const [ownerFilter, setOwnerFilter] = useState<'all' | 'mine' | 'shared'>('all');
  const [sortBy, setSortBy] = useState<'updated' | 'name'>(loadSort);
  const sort = (by: 'updated' | 'name') => {
    setSortBy(by);
    try {
      localStorage.setItem(SORT_KEY, by);
    } catch {
      /* storage blocked */
    }
  };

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
    api
      .info()
      .then((i) => setTexInfo(i.tex))
      .catch(() => setTexInfo(null));
  }, []);

  // Press `?` on the dashboard to open the workspace guide.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      e.preventDefault();
      setGuideOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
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

  const counts = useMemo(
    () => ({
      latex: (projects ?? []).filter((p) => kindOf(p) === 'latex').length,
      vault: (projects ?? []).filter((p) => kindOf(p) === 'vault').length,
    }),
    [projects],
  );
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

  const sectionTemplates = useMemo(() => templates.filter((t) => kindOf(t) === section), [templates, section]);
  // Signed in but not invited yet: nothing to start, only what gets shared later.
  const canCreate = session.canCreate !== false;

  const openNewWithTemplate = (templateId: string | null) => {
    setCreateTemplateId(templateId);
    setCreating(true);
  };

  const renderSubline = (p: ProjectMeta) => {
    if ((p.role === 'editor' || p.role === 'viewer') && p.owner) {
      return (
        <span className="project-sub">
          Shared by {p.owner}
          {p.role === 'viewer' && ' · View only'}
        </span>
      );
    }
    if (p.role === 'admin' && p.owner) return <span className="project-sub">Owned by {p.owner}</span>;
    if (session.auth !== 'none' && !p.owner) {
      return (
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
      );
    }
    return null;
  };

  const actionsOf = (p: ProjectMeta) => (
    <Menu
      className="row-action"
      buttonLabel={`Actions for ${p.name}`}
      title="Actions"
      label={<Icon name="more" />}
      items={[
        { label: pinnedIds.has(p.id) ? 'Unpin' : 'Pin to top', icon: 'star', onSelect: () => togglePin(p.id) },
        { label: 'Share', icon: 'share', onSelect: () => setShareProject(p) },
        canEdit(p.role) && { label: 'Rename', icon: 'pencil', onSelect: () => void rename(p) },
        { label: 'History', icon: 'history', onSelect: () => setHistoryProject(p) },
        { label: 'Duplicate', icon: 'copy', onSelect: () => void duplicate(p) },
        section === 'vault' && canCreate && {
          label: exportingId === p.id ? 'Exporting…' : 'Export to LaTeX', icon: 'pdf', disabled: exportingId !== null, onSelect: () => void exportVault(p),
        },
        { label: 'Download', icon: 'download', hint: '.zip', href: zipUrl(p.id) },
        MENU_SEPARATOR,
        canManage(p.role)
          ? { label: 'Delete', icon: 'trash', danger: true, onSelect: () => void remove(p) }
          : { label: 'Leave', icon: 'leave', danger: true, onSelect: () => void leave(p) },
      ]}
    />
  );

  const accountLabel = user.name || session.name || (session.email ? nameFromEmail(session.email) : (displayName(user) || 'Workspace'));

  return (
    <div className="list-page">
      <header className="list-header">
        <Wordmark as="h1" />
        <div className="list-actions">
          <button className="btn" onClick={() => setConnecting(true)} aria-label="Connect AI" title="Let Claude, ChatGPT or another AI app work in your projects (MCP)">
            <Icon name="plug" />
            <span className="btn-label">Connect AI</span>
          </button>
          <AccountMenu
            email={session.email}
            auth={session.auth}
            label={accountLabel}
            onSettings={() => setSettingsOpen(true)}
            onTeams={() => setTeamsOpen(true)}
            onGuide={() => setGuideOpen(true)}
          />
          {canCreate && (
            <button className="btn btn-primary" onClick={() => openNewWithTemplate(null)} aria-label={`New ${sec.noun}`}>
              <Icon name="plus" />
              {/* The narrowest phones have room for "New" only. */}
              <span>New<span className="btn-noun"> {sec.noun}</span></span>
            </button>
          )}
        </div>
      </header>

      <div className="list-bar">
        <nav className="section-tabs" aria-label="Sections">
          {(Object.keys(SECTION) as ProjectKind[]).map((k) => (
            <a key={k} className="section-tab" href={SECTION[k].route} aria-current={k === section ? 'page' : undefined}>
              <span>{SECTION[k].tab}</span>
              {projects !== null && <span className="section-tab-count tabular">{counts[k]}</span>}
            </a>
          ))}
        </nav>
        {(mine.length >= SEARCH_FROM || hasShared) && (
          <div className="list-controls" role="search">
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
                    aria-pressed={activeOwnerFilter === f}
                    onClick={() => setOwnerFilter(f)}
                  >
                    {f === 'all' ? 'All' : f === 'mine' ? 'Mine' : 'Shared with me'}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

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
        {projects === null && <p className="muted">Loading…</p>}

        {projects && mine.length === 0 && canCreate && (
          <div className="empty-state empty-editorial">
            <h2>No {sec.noun}s yet</h2>
            <p className="muted">
              {section === 'vault'
                ? 'A vault is a folder of Markdown notes that link to each other. Start from a template, or import a repository.'
                : 'Start directly from a typeset template below, drop a .zip/.tex archive, or import from GitHub.'}
            </p>
            {sectionTemplates.length > 0 && (
              <div className="starter-grid">
                {sectionTemplates.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className="starter-card"
                    onClick={() => openNewWithTemplate(t.id)}
                  >
                    <TemplateMiniPreview id={t.id} />
                    <span className="starter-name">{t.name}</span>
                    <span className="starter-desc">{t.description}</span>
                  </button>
                ))}
                <button
                  type="button"
                  className="starter-card"
                  onClick={() => setFromGithub(true)}
                >
                  <div className="starter-preview starter-preview-icon" aria-hidden="true">
                    <Icon name="github" size={22} />
                  </div>
                  <span className="starter-name">Import from GitHub</span>
                  <span className="starter-desc">Clone an existing repository with push &amp; pull sync.</span>
                </button>
              </div>
            )}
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
              <span role="columnheader" aria-sort={sortBy === 'name' ? 'ascending' : 'none'}>
                <button type="button" onClick={() => sort('name')} title="Sort by name">
                  Name
                  {sortBy === 'name' && <Icon name="chevronDown" size={14} />}
                </button>
              </span>
              {section === 'latex' && <span role="columnheader" className="project-engine">Compiler</span>}
              <span role="columnheader" aria-sort={sortBy === 'updated' ? 'descending' : 'none'}>
                <button type="button" onClick={() => sort('updated')} title="Sort by last change">
                  Changed
                  {sortBy === 'updated' && <Icon name="chevronDown" size={14} />}
                </button>
              </span>
              <span role="columnheader" className="sr-only">Actions</span>
            </div>
            {filtered.map((p) => (
              <div key={p.id} className="project-row" role="row">
                <span role="cell" className="project-title">
                  <span className="project-name-line">
                    <a className="project-link" href={openUrl(p)}>{p.name}</a>
                    {pinnedIds.has(p.id) && <Icon name="star" size={13} className="pin-mark" />}
                  </span>
                  {renderSubline(p)}
                </span>
                {section === 'latex' && <span role="cell" className="muted project-engine">{ENGINE_LABEL[p.engine]}</span>}
                <span role="cell" className="muted project-time tabular" title={new Date(p.updatedAt).toLocaleString()}>
                  {relativeTime(p.updatedAt)}
                </span>
                <span role="cell" className="row-actions">{actionsOf(p)}</span>
              </div>
            ))}
          </div>
        )}
      </main>

      {connecting && <ConnectAiDialog onClose={() => setConnecting(false)} />}
      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} />}
      {teamsOpen && session.email && (
        <TeamsDialog
          me={session.email}
          onClose={() => {
            setTeamsOpen(false);
            load(); // leaving or deleting a team can take projects away
          }}
        />
      )}
      {guideOpen && <GuideDialog onClose={() => setGuideOpen(false)} />}
      {shareProject &&
        (session.auth !== 'none' ? (
          <ShareByEmailDialog
            projectId={shareProject.id}
            role={shareProject.role}
            me={session.email}
            version={0}
            route={kindOf(shareProject) === 'vault' ? 'vault' : 'project'}
            onClose={() => setShareProject(null)}
          />
        ) : (
          <ShareDialog
            projectId={shareProject.id}
            route={kindOf(shareProject) === 'vault' ? 'vault' : 'project'}
            onClose={() => setShareProject(null)}
          />
        ))}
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
          templates={sectionTemplates}
          initialTemplate={createTemplateId}
          onGithub={() => {
            setCreating(false);
            setFromGithub(true);
          }}
          onClose={() => {
            setCreating(false);
            setCreateTemplateId(null);
          }}
          onCreated={(created) => open(created)}
        />
      )}
    </div>
  );
}

function AccountMenu({
  email,
  auth,
  label,
  onSettings,
  onTeams,
  onGuide,
}: {
  email: string | null;
  auth: AuthMode;
  label: string;
  onSettings: () => void;
  onTeams: () => void;
  onGuide: () => void;
}) {
  return (
    <Menu
      className="btn account-trigger"
      buttonLabel={`Account: ${label}`}
      title={email ?? 'Workspace menu'}
      label={
        <>
          <Icon name="user" />
          <span className="account-trigger-label">{label}</span>
          <Icon name="chevronDown" size={14} className="menu-caret" />
        </>
      }
      items={[
        email ? { label: email, disabled: true } : null,
        MENU_SEPARATOR,
        { label: 'Settings', icon: 'settings', onSelect: onSettings },
        email !== null && { label: 'Teams', icon: 'share', onSelect: onTeams },
        { label: 'Shortcuts and tips', icon: 'bulb', hint: '?', onSelect: onGuide },
        MENU_SEPARATOR,
        email !== null && {
          label: 'Sign out',
          icon: 'leave',
          onSelect: () => {
            if (auth === 'google') void signOut(auth);
            else location.href = signOutUrl(auth);
          },
        },
      ]}
    />
  );
}

function TemplateMiniPreview({ id }: { id: string }) {
  return (
    <div className="starter-preview" aria-hidden="true">
      {id === 'slide' ? (
        <svg viewBox="0 0 80 56" fill="none">
          <rect x="6" y="8" width="68" height="40" rx="2" stroke="currentColor" strokeOpacity="0.32" />
          <rect x="11" y="13" width="38" height="4" rx="1" fill="currentColor" fillOpacity="0.65" />
          <circle cx="13" cy="25" r="1.5" fill="var(--accent)" />
          <path d="M18 25h36M18 32h44M18 39h28" stroke="currentColor" strokeOpacity="0.35" strokeWidth="2" strokeLinecap="round" />
        </svg>
      ) : id === 'report' ? (
        <svg viewBox="0 0 80 56" fill="none">
          <rect x="14" y="4" width="52" height="48" rx="1.5" stroke="currentColor" strokeOpacity="0.3" />
          <path d="M22 12h36" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeOpacity="0.7" />
          <path d="M26 17h28" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" />
          <path d="M20 25h17M41 25h19M20 31h17M41 31h19M20 37h17M41 37h15M20 43h17" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      ) : id === 'vault' ? (
        <svg viewBox="0 0 80 56" fill="none">
          <path d="M24 20l16 8m0 0l16-8m-16 8v15" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.5" />
          <circle cx="24" cy="20" r="5" fill="var(--surface)" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="40" cy="28" r="5.5" fill="var(--accent-soft)" stroke="var(--accent)" strokeWidth="1.5" />
          <circle cx="56" cy="20" r="4.5" fill="var(--surface)" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="40" cy="43" r="4.5" fill="var(--surface)" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      ) : (
        <svg viewBox="0 0 80 56" fill="none">
          <rect x="14" y="4" width="52" height="48" rx="1.5" stroke="currentColor" strokeOpacity="0.3" />
          <path d="M23 13h34" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeOpacity="0.7" />
          <path d="M21 21h38M21 27h38M27 34h26M21 41h32" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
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
  initialTemplate,
  onGithub,
  onClose,
  onCreated,
}: {
  kind: ProjectKind;
  templates: TemplateInfo[];
  initialTemplate?: string | null;
  onGithub: () => void;
  onClose: () => void;
  onCreated: (project: ProjectMeta) => void;
}) {
  const [name, setName] = useState('');
  const vault = kind === 'vault';
  const [template, setTemplate] = useState(initialTemplate || templates[0]?.id || (vault ? 'vault' : 'blank'));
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
            accept={vault ? '.zip,.md,.markdown,.pdf,.png,.jpg,.jpeg,.webp,.svg' : '.zip,.tex,.bib,.cls,.sty,.png,.jpg,.jpeg,.pdf'}
            onChange={(e) => {
              if (e.target.files?.length) pickFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </div>

        {error && <p className="error-text small import-error" role="alert">{error}</p>}

        <div className="dialog-actions">
          <button type="button" className="btn dialog-aside" onClick={onGithub}>
            <Icon name="github" />
            Import from GitHub
          </button>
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
            <li><b>Export to LaTeX</b> — Turn any vault note + images into a LaTeX project (the ⋯ menu of a vault or a note)</li>
            <li><b>History</b> — Bookmark snapshots, compare line diffs, and safely restore files or whole projects</li>
            <li>Pin important projects (⋯ menu) to keep them at the top; click a column title to sort by it</li>
          </ul>
        </section>
      </div>
      <div className="dialog-actions">
        <button className="btn btn-primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}
