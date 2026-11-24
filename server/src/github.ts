/**
 * GitHub sync, as in Overleaf: people connect their own GitHub account (an OAuth App), a project can
 * create a repository and push to it, pull changes made on GitHub, and a repository can be imported
 * as a new project. Pushing and pulling are done by hand.
 *
 * Each linked project has its own git directory (data/projects/<id>/github.git) whose work tree is the
 * project's files. git runs with a locked-down configuration: no hooks, symlinks checked out as plain
 * files (so a repository cannot point outside the project), https only, nothing from the system or
 * user config. The GitHub token goes to git through environment variables, never on a command line or
 * into a config file, and never to the browser.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Request, Response, Router } from 'express';
import { canEdit, canManage, type Identity, type Role } from './auth.js';
import { closeForDelete, flushProject, hasOpenRoom, replaceText } from './collab.js';
import {
  DATA_DIR, GITHUB_API, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, GITHUB_GIT, GITHUB_MAX_REPO_MB, GITHUB_WEB,
} from './config.js';
import { broadcast } from './events.js';
import {
  HttpError, createProjectFromFiles, filesRoot, getProject, isTextFile, projectDir, setGithubLink, type GithubLink,
  type ProjectKind,
} from './projects.js';

export const githubConfigured = () => Boolean(GITHUB_CLIENT_ID && GITHUB_CLIENT_SECRET);

// ------------------------------------------------------------ accounts

interface Account {
  token: string;
  login: string;
  id: number;
  name: string | null;
}

const ACCOUNTS = path.join(DATA_DIR, 'github.json');
const accounts: Record<string, Account> = (() => {
  try {
    return existsSync(ACCOUNTS) ? (JSON.parse(readFileSync(ACCOUNTS, 'utf8')).users ?? {}) : {};
  } catch {
    return {};
  }
})();
let saving: Promise<void> = Promise.resolve();
function saveAccounts(): Promise<void> {
  const data = JSON.stringify({ users: accounts });
  saving = saving.then(async () => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const tmp = `${ACCOUNTS}.${process.pid}.tmp`;
    await fs.writeFile(tmp, data, { mode: 0o600 });
    await fs.rename(tmp, ACCOUNTS);
  });
  return saving;
}

const keyOf = (user: Identity) => user.email ?? '';

function accountOf(user: Identity): Account {
  const a = accounts[keyOf(user)];
  if (!a) throw new HttpError(409, 'Connect your GitHub account first.');
  return a;
}

// ------------------------------------------------------------ GitHub's REST API

async function gh<T>(user: Identity, method: string, route: string, body?: unknown): Promise<T> {
  const a = accountOf(user);
  const res = await fetch(GITHUB_API + route, {
    method,
    headers: {
      Authorization: `Bearer ${a.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Latism',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) {
    // Revoked on GitHub's side: forget it, so the person sees "Connect GitHub" again.
    delete accounts[keyOf(user)];
    await saveAccounts();
    throw new HttpError(409, 'Your GitHub sign-in is no longer valid. Connect GitHub again.');
  }
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { message?: string; errors?: { message?: string }[] };
    const detail = j.errors?.[0]?.message ?? j.message ?? `HTTP ${res.status}`;
    if (res.status === 404) throw new HttpError(404, 'That repository was not found on GitHub, or your account cannot see it.');
    if (res.status === 422) throw new HttpError(409, `GitHub: ${detail}`);
    throw new HttpError(502, `GitHub: ${detail}`);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

interface Repo {
  full_name: string;
  name: string;
  private: boolean;
  default_branch: string;
  /** KB */
  size: number;
  html_url: string;
  updated_at: string;
}

// ------------------------------------------------------------ git

class GitError extends Error {
  constructor(readonly stderr: string) {
    super(stderr.trim().split('\n').slice(-3).join(' ') || 'git failed');
  }
}

const NULL_FILE = process.platform === 'win32' ? 'NUL' : '/dev/null';
const NO_HOOKS = path.join(DATA_DIR, '.no-git-hooks'); // never created: no hooks run
const gitDirOf = (id: string) => path.join(projectDir(id), 'github.git');
const remoteUrl = (repo: string) => `${GITHUB_GIT}/${repo}.git`;
const LOCAL_REMOTES = GITHUB_GIT.startsWith('file:'); // tests only

/** Runs git with a locked-down configuration, authenticated as `token` when given. */
async function git(
  args: string[],
  opts: { gitDir?: string; workTree?: string; cwd?: string; token?: string; author?: { name: string; email: string }; timeout?: number } = {},
): Promise<string> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: NULL_FILE,
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
  };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_CONFIG_KEY_') || k.startsWith('GIT_CONFIG_VALUE_')) delete env[k];
  delete env.GIT_CONFIG_COUNT;
  if (opts.gitDir) env.GIT_DIR = opts.gitDir;
  if (opts.workTree) env.GIT_WORK_TREE = opts.workTree;
  if (opts.token) {
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = `http.${GITHUB_GIT}/.extraheader`;
    env.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${opts.token}`).toString('base64')}`;
  }
  if (opts.author) {
    env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = opts.author.name;
    env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = opts.author.email;
  }
  const locked = [
    '-c', `core.hooksPath=${NO_HOOKS}`,
    '-c', 'core.symlinks=false',
    '-c', 'core.autocrlf=false',
    '-c', 'core.fsmonitor=false',
    '-c', 'core.quotePath=false',
    '-c', 'submodule.recurse=false',
    '-c', 'credential.helper=',
    '-c', 'protocol.allow=never',
    '-c', 'protocol.https.allow=always',
    ...(LOCAL_REMOTES ? ['-c', 'protocol.file.allow=always'] : []),
    '-c', 'init.defaultBranch=main',
    '-c', 'safe.directory=*',
    '-c', 'user.name=Latism',
    '-c', 'user.email=latism@localhost',
  ];
  try {
    const { stdout } = await promisify(execFile)('git', [...locked, ...args], {
      env,
      cwd: opts.cwd,
      timeout: opts.timeout ?? 120_000,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout;
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message: string };
    throw new GitError(`${e.stdout ?? ''}\n${e.stderr ?? e.message}`);
  }
}

/** git on a linked project: its own git directory, the project's files as the work tree. */
const pgit = (id: string, args: string[], extra: Parameters<typeof git>[1] = {}) =>
  git(args, { gitDir: gitDirOf(id), workTree: filesRoot(id), cwd: filesRoot(id), ...extra });

/** Commits as the person's GitHub identity, with GitHub's private e-mail address for them. */
const authorOf = (a: Account) => ({ name: a.name || a.login, email: `${a.id}+${a.login}@users.noreply.github.com` });

/** One git operation per project at a time. */
const locks = new Map<string, Promise<unknown>>();
function locked<T>(id: string, job: () => Promise<T>): Promise<T> {
  const prev = locks.get(id) ?? Promise.resolve();
  const next = prev.then(job);
  // The lock only waits for the job; its failure goes to the caller, not to an unhandled rejection.
  const done = next.then(
    () => {},
    () => {},
  );
  locks.set(id, done);
  void done.then(() => locks.get(id) === done && locks.delete(id));
  return next;
}

/** Commits whatever changed in the project; false when nothing did. */
async function commitAll(id: string, a: Account, message: string): Promise<boolean> {
  await pgit(id, ['add', '-A']);
  const status = await pgit(id, ['status', '--porcelain']);
  if (!status.trim()) return false;
  await pgit(id, ['commit', '-q', '-m', message], { author: authorOf(a) });
  return true;
}

// ------------------------------------------------------------ sync

function linkOf(meta: { github?: GithubLink }): GithubLink {
  if (!meta.github) throw new HttpError(409, 'This project is not linked to a GitHub repository.');
  return meta.github;
}

/** Makes a new GitHub repository from the project and pushes everything to it. */
async function createRepo(id: string, user: Identity, name: string, isPrivate: boolean) {
  const meta = await getProject(id);
  if (meta.github) throw new HttpError(409, `This project is already linked to ${meta.github.repo}.`);
  const clean = name.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 100);
  if (!clean) throw new HttpError(400, 'Give the repository a name (letters, digits, - _ .).');
  const a = accountOf(user);
  const repo = await gh<Repo>(user, 'POST', '/user/repos', {
    name: clean,
    private: isPrivate,
    auto_init: false,
    description: `${meta.name} (Latism)`,
  });
  return locked(id, async () => {
    const dir = gitDirOf(id);
    await fs.rm(dir, { recursive: true, force: true });
    try {
      await pgit(id, ['init', '-q']);
      await pgit(id, ['remote', 'add', 'origin', remoteUrl(repo.full_name)]);
      flushProject(id);
      await commitAll(id, a, `Start ${meta.name} from Latism`);
      await pgit(id, ['push', '-q', 'origin', 'HEAD:refs/heads/main'], { token: a.token });
    } catch (err) {
      await fs.rm(dir, { recursive: true, force: true });
      const why = err instanceof GitError ? err.message : (err as Error).message;
      throw new HttpError(502, `Created ${repo.full_name} on GitHub, but could not push to it: ${why}`);
    }
    const now = new Date().toISOString();
    await setGithubLink(id, () => ({ repo: repo.full_name, branch: 'main', by: user.email, pushedAt: now }));
    broadcast(id, { type: 'project' });
    return { repo: repo.full_name, url: repo.html_url };
  });
}

async function push(id: string, user: Identity, message: string) {
  const a = accountOf(user);
  return locked(id, async () => {
    const link = linkOf(await getProject(id));
    flushProject(id);
    const committed = await commitAll(id, a, message.trim().slice(0, 500) || 'Update from Latism');
    let out: string;
    try {
      out = await pgit(id, ['push', '--porcelain', 'origin', `HEAD:refs/heads/${link.branch}`], { token: a.token });
    } catch (err) {
      const text = err instanceof GitError ? err.stderr : String(err);
      if (/rejected|non-fast-forward|fetch first/i.test(text)) {
        throw new HttpError(409, 'GitHub has changes this project does not have yet. Pull first, then push.');
      }
      throw new HttpError(502, `Could not push: ${err instanceof GitError ? err.message : text}`);
    }
    const pushed = committed || !/\[up to date\]/.test(out);
    const now = new Date().toISOString();
    await setGithubLink(id, (l) => (l ? { ...l, pushedAt: pushed ? now : l.pushedAt } : null));
    broadcast(id, { type: 'project' });
    return { pushed, message: pushed ? `Pushed to ${link.repo}.` : 'Nothing new to push.' };
  });
}

async function pull(id: string, user: Identity) {
  const a = accountOf(user);
  return locked(id, async () => {
    const link = linkOf(await getProject(id));
    flushProject(id);
    const remote = `refs/remotes/origin/${link.branch}`;
    try {
      await pgit(id, ['fetch', '-q', 'origin', `+refs/heads/${link.branch}:${remote}`], { token: a.token });
    } catch (err) {
      throw new HttpError(502, `Could not fetch from GitHub: ${err instanceof GitError ? err.message : String(err)}`);
    }
    // Changes made here since the last sync become a commit, so git can merge both sides.
    await commitAll(id, a, 'Changes made in Latism');
    const before = (await pgit(id, ['rev-parse', 'HEAD'])).trim();
    try {
      await pgit(id, ['merge', '-q', '--no-edit', '-m', `Merge changes from GitHub (${link.repo})`, remote], { author: authorOf(a) });
    } catch (err) {
      const conflicts = (await pgit(id, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean);
      await pgit(id, ['merge', '--abort']).catch(() => {});
      if (conflicts.length) {
        throw new HttpError(
          409,
          `The same lines changed here and on GitHub in ${conflicts.join(', ')}. Nothing was pulled: make the two agree ` +
            '(edit here and push, or edit on GitHub), then pull again.',
        );
      }
      throw new HttpError(502, `Could not merge: ${err instanceof GitError ? err.message : String(err)}`);
    }
    const after = (await pgit(id, ['rev-parse', 'HEAD'])).trim();
    const changed = before === after ? '' : await pgit(id, ['diff', '--name-status', '--no-renames', '-z', before, after]);
    // `git merge` has already updated the working tree on disk; only open Yjs rooms need a live diff,
    // and deleted files close their rooms. Avoids spawning `git show` for every changed file.
    const parts = changed.split('\0').filter(Boolean);
    let files = 0;
    const root = filesRoot(id);
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const [status, rel] = [parts[i], parts[i + 1]];
      files++;
      if (status === 'D') closeForDelete(id, rel);
      else if (isTextFile(rel) && hasOpenRoom(id, rel)) {
        const text = await fs.readFile(path.join(root, rel), 'utf8').catch(() => null);
        if (text !== null) replaceText(id, rel, text);
      }
    }
    const now = new Date().toISOString();
    await setGithubLink(id, (l) => (l ? { ...l, pulledAt: now } : null));
    broadcast(id, { type: 'tree' });
    broadcast(id, { type: 'project' });
    return { files, message: files ? `Pulled ${files} changed file(s) from ${link.repo}.` : 'Already up to date with GitHub.' };
  });
}

/** Imports a repository as a new project, linked to it. */
async function importRepo(user: Identity, full: string, kind: ProjectKind) {
  const a = accountOf(user);
  // GitHub owners start with a letter or digit; a repository name is never "." or ".." (".github" is fine).
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.\.?$)[\w.-]+$/.test(full)) throw new HttpError(400, 'Give the repository as owner/name.');
  const repo = await gh<Repo>(user, 'GET', `/repos/${full}`);
  if (repo.size / 1024 > GITHUB_MAX_REPO_MB) {
    throw new HttpError(413, `${repo.full_name} is ${Math.round(repo.size / 1024)} MB; Latism imports repositories up to ${GITHUB_MAX_REPO_MB} MB.`);
  }
  const tmp = await fs.mkdtemp(path.join(DATA_DIR, '.import-'));
  try {
    const work = path.join(tmp, 'repo');
    try {
      await git(['clone', '-q', '--branch', repo.default_branch, '--single-branch', remoteUrl(repo.full_name), work], {
        token: a.token,
        timeout: 300_000,
      });
    } catch (err) {
      const text = err instanceof GitError ? err.stderr : String(err);
      if (/empty repository/i.test(text)) throw new HttpError(409, `${repo.full_name} is empty: create a project and push to it instead.`);
      throw new HttpError(502, `Could not clone ${repo.full_name}: ${err instanceof GitError ? err.message : text}`);
    }
    const files: { path: string; data: Buffer }[] = [];
    const walk = async (dir: string, rel: string) => {
      for (const e of await fs.readdir(dir, { withFileTypes: true })) {
        if (e.name === '.git') continue;
        const abs = path.join(dir, e.name);
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) await walk(abs, r);
        else if (e.isFile()) files.push({ path: r, data: await fs.readFile(abs) });
      }
    };
    await walk(work, '');
    const meta = await createProjectFromFiles(repo.name, files, user.email, kind);
    // The clone's history becomes the project's: same files, so the work tree is clean.
    await fs.rename(path.join(work, '.git'), gitDirOf(meta.id));
    await pgit(meta.id, ['config', 'core.bare', 'false']);
    await pgit(meta.id, ['reset', '-q']);
    const now = new Date().toISOString();
    await setGithubLink(meta.id, () => ({ repo: repo.full_name, branch: repo.default_branch, by: user.email, pulledAt: now }));
    return getProject(meta.id);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

async function unlink(id: string) {
  return locked(id, async () => {
    await fs.rm(gitDirOf(id), { recursive: true, force: true });
    await setGithubLink(id, () => null);
    broadcast(id, { type: 'project' });
  });
}

// ------------------------------------------------------------ routes

interface Deps {
  userOf: (res: Response) => Identity;
  roleOf: (res: Response) => Role;
  mayCreate: (user: Identity) => Promise<boolean>;
  siteOrigin: (req: Request) => string;
  /** A page of the app to come back to (never another site). */
  appPath: (next: unknown) => string;
}

/** OAuth states waiting for GitHub to send the person back. */
const pending = new Map<string, { key: string; next: string; expires: number }>();

/** The routes, on the /api router: they come after its sign-in and per-project checks. */
export function githubRoutes(api: Router, d: Deps): void {
  api.get('/github', (_req, res) => {
    const a = accounts[keyOf(d.userOf(res))];
    res.json({ configured: githubConfigured(), login: a?.login ?? null });
  });

  api.get('/github/connect', (req, res) => {
    if (!githubConfigured()) throw new HttpError(404, 'GitHub sync is not set up on this server.');
    const now = Date.now();
    for (const [s, p] of pending) if (p.expires < now) pending.delete(s);
    const state = randomBytes(24).toString('base64url');
    const next = d.appPath(req.query.next);
    pending.set(state, { key: keyOf(d.userOf(res)), next, expires: now + 10 * 60_000 });
    const q = new URLSearchParams({
      client_id: GITHUB_CLIENT_ID,
      redirect_uri: `${d.siteOrigin(req)}/api/github/callback`,
      scope: 'repo',
      state,
      allow_signup: 'true',
    });
    res.redirect(`${GITHUB_WEB}/login/oauth/authorize?${q}`);
  });

  api.get('/github/callback', async (req, res) => {
    const state = String(req.query.state ?? '');
    const p = pending.get(state);
    pending.delete(state);
    const user = d.userOf(res);
    if (!p || p.expires < Date.now() || p.key !== keyOf(user)) throw new HttpError(400, 'This GitHub sign-in has expired. Try Connect GitHub again.');
    if (req.query.error) return res.redirect(p.next);
    const r = await fetch(`${GITHUB_WEB}/login/oauth/access_token`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'Latism' },
      body: JSON.stringify({
        client_id: GITHUB_CLIENT_ID,
        client_secret: GITHUB_CLIENT_SECRET,
        code: String(req.query.code ?? ''),
        redirect_uri: `${d.siteOrigin(req)}/api/github/callback`,
      }),
    });
    const t = (await r.json().catch(() => ({}))) as { access_token?: string; error_description?: string };
    if (!t.access_token) throw new HttpError(502, `GitHub did not sign you in: ${t.error_description ?? 'no token'}`);
    const me = (await (
      await fetch(`${GITHUB_API}/user`, { headers: { Authorization: `Bearer ${t.access_token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'Latism' } })
    ).json()) as { login: string; id: number; name: string | null };
    accounts[keyOf(user)] = { token: t.access_token, login: me.login, id: me.id, name: me.name };
    await saveAccounts();
    res.redirect(p.next);
  });

  api.delete('/github', async (_req, res) => {
    const key = keyOf(d.userOf(res));
    const a = accounts[key];
    if (a && githubConfigured()) {
      // Also take the grant back on GitHub's side; best effort.
      await fetch(`${GITHUB_API}/applications/${GITHUB_CLIENT_ID}/grant`, {
        method: 'DELETE',
        headers: {
          Authorization: `Basic ${Buffer.from(`${GITHUB_CLIENT_ID}:${GITHUB_CLIENT_SECRET}`).toString('base64')}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'User-Agent': 'Latism',
        },
        body: JSON.stringify({ access_token: a.token }),
      }).catch(() => {});
    }
    delete accounts[key];
    await saveAccounts();
    res.status(204).end();
  });

  api.get('/github/repos', async (_req, res) => {
    const list = await gh<Repo[]>(d.userOf(res), 'GET', '/user/repos?sort=updated&per_page=100&affiliation=owner,collaborator,organization_member');
    res.json(list.map((r) => ({ repo: r.full_name, private: r.private, updatedAt: r.updated_at })));
  });

  api.post('/github/import', async (req, res) => {
    const user = d.userOf(res);
    if (!(await d.mayCreate(user))) throw new HttpError(403, 'Sign in to start projects of your own.');
    const kind: ProjectKind = req.body?.kind === 'vault' ? 'vault' : 'latex';
    res.status(201).json(await importRepo(user, String(req.body?.repo ?? '').trim(), kind));
  });

  const pid = (req: Request) => String(req.params.id);

  api.post('/projects/:id/github/create', async (req, res) => {
    if (!canManage(d.roleOf(res))) throw new HttpError(403, 'Only the owner can link this project to GitHub.');
    res.status(201).json(await createRepo(pid(req), d.userOf(res), String(req.body?.name ?? ''), req.body?.private !== false));
  });

  api.post('/projects/:id/github/push', async (req, res) => {
    if (!canEdit(d.roleOf(res))) throw new HttpError(403, 'You can only view this project');
    res.json(await push(pid(req), d.userOf(res), String(req.body?.message ?? '')));
  });

  api.post('/projects/:id/github/pull', async (req, res) => {
    if (!canEdit(d.roleOf(res))) throw new HttpError(403, 'You can only view this project');
    res.json(await pull(pid(req), d.userOf(res)));
  });

  api.delete('/projects/:id/github', async (req, res) => {
    if (!canManage(d.roleOf(res))) throw new HttpError(403, 'Only the owner can unlink this project.');
    await unlink(pid(req));
    res.status(204).end();
  });
}
