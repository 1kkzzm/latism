import { useEffect, useState } from 'react';
import { api, canManage, type GithubStatus, type ProjectKind, type ProjectMeta } from '../api';
import { Modal } from './Dialog';
import { Icon } from './Icon';

/** "3 min ago", for the last push and pull. */
function since(iso?: string): string | null {
  if (!iso) return null;
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

/** A repository name GitHub accepts, from the project's name. */
const repoName = (name: string) =>
  name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/gi, 'd')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .toLowerCase() || 'latism-project';

/** Loads whether GitHub sync is set up and which GitHub account this person connected. */
function useGithubStatus() {
  const [status, setStatus] = useState<GithubStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => api.github().then(setStatus).catch((e: Error) => setError(e.message));
  useEffect(() => void load(), []);
  return { status, error, setError, reload: load };
}

/** The account line, or what to do when GitHub is not connected; null when connected. */
function Account({ status, onDisconnect }: { status: GithubStatus; onDisconnect: () => void }) {
  if (!status.configured) {
    return (
      <p className="dialog-message">
        GitHub sync is not set up on this server yet. An administrator adds a GitHub OAuth App (see the README).
      </p>
    );
  }
  if (!status.login) {
    return (
      <>
        <p className="dialog-message">Connect your GitHub account to push to a repository and pull changes made there.</p>
        <a className="btn btn-primary" href={api.githubConnectUrl(location.hash || '#/')}>
          <Icon name="github" />
          Connect GitHub
        </a>
      </>
    );
  }
  return (
    <p className="github-account muted small">
      <Icon name="github" size={14} />
      Connected as <b>{status.login}</b>
      <button className="link-btn" onClick={onDisconnect}>
        Disconnect
      </button>
    </p>
  );
}

/** Sync a project or vault with GitHub: create its repository, push, pull. */
export function GitHubDialog({ project, onClose, onChanged }: { project: ProjectMeta; onClose: () => void; onChanged: () => void }) {
  const { status, error, setError, reload } = useGithubStatus();
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);
  const [message, setMessage] = useState('');
  const [name, setName] = useState(() => repoName(project.name));
  const [isPrivate, setPrivate] = useState(true);
  const link = project.github;
  const manage = canManage(project.role);

  const run = async (label: string, job: () => Promise<string>) => {
    setBusy(label);
    setNote(null);
    setError(null);
    try {
      setNote({ text: await job(), ok: true });
      onChanged();
    } catch (e) {
      setNote({ text: (e as Error).message, ok: false });
      void reload();
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async () => {
    await api.githubDisconnect().catch((e: Error) => setError(e.message));
    void reload();
  };

  return (
    <Modal title="GitHub" onClose={onClose}>
      {error && <p className="error-text small" role="alert">{error}</p>}
      {!status && !error && <p className="muted small">Loading…</p>}
      {status && <Account status={status} onDisconnect={disconnect} />}

      {status?.login && !link && (
        manage ? (
          <form
            className="github-form"
            onSubmit={(e) => {
              e.preventDefault();
              void run('Creating…', async () => {
                const r = await api.githubCreate(project.id, name, isPrivate);
                return `Created ${r.repo} and pushed this project to it.`;
              });
            }}
          >
            <p className="dialog-message">Create a GitHub repository with this {project.kind === 'vault' ? 'vault' : 'project'} in it.</p>
            <label className="field-label" htmlFor="gh-name">Repository name</label>
            <div className="share-row">
              <input id="gh-name" className="text-input" value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} />
            </div>
            <label className="checkbox small">
              <input type="checkbox" checked={isPrivate} onChange={(e) => setPrivate(e.target.checked)} />
              Private
            </label>
            <div className="dialog-actions">
              <button className="btn btn-primary" disabled={!!busy || !name.trim()}>
                {busy ?? 'Create repository'}
              </button>
            </div>
          </form>
        ) : (
          <p className="dialog-message">Not linked to GitHub. The owner can create a repository for it.</p>
        )
      )}

      {status?.login && link && (
        <>
          <p className="dialog-message github-link">
            Linked to{' '}
            <a href={`https://github.com/${link.repo}`} target="_blank" rel="noopener noreferrer">
              {link.repo}
            </a>{' '}
            <span className="muted small">({link.branch})</span>
          </p>
          <p className="muted small github-times">
            {[since(link.pushedAt) && `Pushed ${since(link.pushedAt)}`, since(link.pulledAt) && `pulled ${since(link.pulledAt)}`]
              .filter(Boolean)
              .join(', ') || 'Not synced yet.'}
          </p>
          <label className="field-label" htmlFor="gh-message">Message for the push</label>
          <div className="share-row">
            <input
              id="gh-message"
              className="text-input"
              value={message}
              placeholder="What changed (optional)"
              onChange={(e) => setMessage(e.target.value)}
            />
          </div>
          <div className="dialog-actions github-actions">
            {manage && (
              <button
                className="btn-small danger"
                disabled={!!busy}
                onClick={() =>
                  void run('Unlinking…', async () => {
                    await api.githubUnlink(project.id);
                    return `Unlinked from ${link.repo}. The repository stays on GitHub.`;
                  })
                }
              >
                Unlink
              </button>
            )}
            <span className="spacer" />
            <button
              className="btn"
              disabled={!!busy}
              onClick={() => void run('Pulling…', async () => (await api.githubPull(project.id)).message)}
              title="Bring in changes made on GitHub"
            >
              <Icon name="download" />
              {busy === 'Pulling…' ? busy : 'Pull'}
            </button>
            <button
              className="btn btn-primary"
              disabled={!!busy}
              onClick={() =>
                void run('Pushing…', async () => {
                  const r = await api.githubPush(project.id, message);
                  if (r.pushed) setMessage('');
                  return r.message;
                })
              }
              title="Commit the changes here and send them to GitHub"
            >
              <Icon name="upload" />
              {busy === 'Pushing…' ? busy : 'Push'}
            </button>
          </div>
        </>
      )}
      {note && (
        <p className={`small github-note ${note.ok ? 'ok' : 'error-text'}`} role={note.ok ? 'status' : 'alert'}>
          {note.text}
        </p>
      )}
    </Modal>
  );
}

/** Import a GitHub repository as a new project or vault, linked to it. */
export function ImportGitHubDialog({ kind, onClose, onImported }: { kind: ProjectKind; onClose: () => void; onImported: (p: ProjectMeta) => void }) {
  const { status, error, setError, reload } = useGithubStatus();
  const [repos, setRepos] = useState<{ repo: string; private: boolean }[] | null>(null);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (status?.login) api.githubRepos().then(setRepos).catch((e: Error) => setError(e.message));
  }, [status?.login]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = async (repo: string) => {
    setBusy(repo);
    setError(null);
    try {
      onImported(await api.githubImport(repo, kind));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const q = filter.trim().toLowerCase();
  const shown = (repos ?? []).filter((r) => r.repo.toLowerCase().includes(q)).slice(0, 50);
  const typed = /^[\w-]+\/[\w.-]+$/.test(filter.trim()) && !shown.some((r) => r.repo === filter.trim());

  return (
    <Modal title={`Import a ${kind === 'vault' ? 'vault' : 'project'} from GitHub`} onClose={onClose}>
      {status && <Account status={status} onDisconnect={() => void api.githubDisconnect().then(reload)} />}
      {error && <p className="error-text small" role="alert">{error}</p>}
      {status?.login && (
        <>
          <div className="share-row">
            <input
              className="text-input"
              autoFocus
              value={filter}
              placeholder="Search your repositories, or type owner/name"
              onChange={(e) => setFilter(e.target.value)}
              aria-label="Repository"
            />
          </div>
          {repos === null && !error && <p className="muted small">Loading your repositories…</p>}
          <ul className="github-repos">
            {typed && (
              <li>
                <button className="github-repo" disabled={!!busy} onClick={() => void pick(filter.trim())}>
                  <Icon name="github" size={14} />
                  {filter.trim()}
                  <span className="muted small">{busy === filter.trim() ? 'Importing…' : 'Import'}</span>
                </button>
              </li>
            )}
            {shown.map((r) => (
              <li key={r.repo}>
                <button className="github-repo" disabled={!!busy} onClick={() => void pick(r.repo)}>
                  <Icon name="github" size={14} />
                  {r.repo}
                  <span className="muted small">{busy === r.repo ? 'Importing…' : r.private ? 'private' : 'public'}</span>
                </button>
              </li>
            ))}
          </ul>
          {repos && !shown.length && !typed && <p className="muted small">No repository matches.</p>}
        </>
      )}
    </Modal>
  );
}
