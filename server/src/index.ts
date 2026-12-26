import express, { type NextFunction, type Request, type Response } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import multer from 'multer';
import AdmZip from 'adm-zip';
import {
  ACCESS_TEAM_DOMAIN, ADMIN_EMAILS, AI_MODEL, CLIENT_DIST, HOST, MAX_UPLOAD_BYTES, PORT, PROJECTS_DIR,
  TEX_CPUS, TEX_MEMORY,
} from './config.js';
import {
  AI_MAX_CHARS, acquireAssistant, assistantVersion, preambleOf, releaseAssistant, runAssistant,
  type AssistEvent, type AssistRequest,
} from './ai.js';
import { lookupBibtex } from './bib.js';
import {
  AUTH_MODE, authenticate, canEdit, canManage, finishGoogleLogin, finishLogout, normalizeEmail, profileNameFor,
  roleFor, setProfileName, startGoogleLogin, type Identity, type Role, type ShareRole,
} from './auth.js';
import {
  CLOSE_RECONNECT, closeForDelete, closeRoomsForMove, createCollabServer, disconnectShareViewers as disconnectShareEditors,
  disconnectUser as disconnectEditor, editText, flushAll, flushProject, moveCollabState, replaceText,
} from './collab.js';
import { broadcast, closeChannel, createEventServer, disconnectShareViewers as disconnectShareEvents, disconnectUser as disconnectEvents } from './events.js';
import { pdfManifest, readChunk, readRest } from './pdfChunks.js';
import { jobsWithPdf, pdfVersion } from './texOutput.js';
import { linkCard, previewFor, sharedProject, withPreview } from './linkPreview.js';
import { relinkAfterMove } from './relink.js';
import { backlinksTo, searchProject } from './search.js';
import { handleMcp } from './mcp.js';
import { githubRoutes } from './github.js';
import { convertNoteToLatex } from './markdownToLatex.js';
import { noteHasText, renderTikz } from './tikz.js';
import {
  createSnapshot, deleteSnapshot, diffSnapshotFile, inspectSnapshot, listSnapshots, maybeAutoSnapshot, restoreSnapshot,
} from './snapshots.js';
import {
  OAuthError, appsFor, authorizationServerMetadata, disconnectApp, checkAuthorize, consentPage, errorPage, exchangeToken, issueCode,
  protectedResourceMetadata, redirectWith, registerClient, siteOrigin, type AuthorizeRequest,
} from './oauth.js';
import {
  checkTexInstallation, clearBuild, compileProject, findOutputPdf, getCompileQueueStats, renameCompiledArtifacts,
  synctexForward, synctexReverse,
} from './compile.js';
import { cleanupContainers, removeContainer, stopAllContainersSync, texRunner, warmFontCaches } from './sandbox.js';
import {
  HttpError, collectLinks, collectSymbols, createEntry, kindOf, createProject, createProjectFromFiles, deleteEntry, deleteProject,
  duplicateProject, filesRoot, getProject, isProjectId, isTextFile, listFiles, listProjects, listTemplates,
  normalizeRel, renameEntry, resolveInProject, setOwner, touchProject, updateProject, updateShareLink, updateSharing,
  updateTeamSharing, verifyShareToken, writeFileData, type ProjectKind, type ProjectMeta,
} from './projects.js';
import {
  addTeamMember, createTeam, deleteTeam, getTeam, isTeamId, removeTeamMember, renameTeam, teamFor, teamsOf, type Team,
} from './teams.js';

const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});
app.use(express.json({ limit: '5mb' }));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES } });

/** Uploads are held in memory until they are saved, so one request may not carry more than this in all. */
const MAX_UPLOAD_TOTAL = 250 * 1024 * 1024;
const uploadSize = (req: Request, _res: Response, next: NextFunction) => {
  const tooBig = () => new HttpError(413, `That is too much at once (at most ${MAX_UPLOAD_TOTAL / 1024 / 1024} MB). Upload fewer files at a time.`);
  if (Number(req.headers['content-length'] ?? 0) > MAX_UPLOAD_TOTAL) throw tooBig();
  if (req.headers['content-length'] === undefined) {
    // Sent without a length: count it as it comes in.
    let bytes = 0;
    req.on('data', (d: Buffer) => {
      bytes += d.length;
      if (bytes > MAX_UPLOAD_TOTAL) req.destroy(tooBig());
    });
  }
  next();
};

const api = express.Router();

/** Express 5 forwards rejected promises to the error handler, so handlers can be async. */
const clientName = (req: Request) => (typeof req.body?.by === 'string' ? req.body.by.slice(0, 40) : null);
const id = (req: Request) => String(req.params.id);

/** multer decodes file names as latin1; restore the UTF-8 name sent by the browser. */
const utf8Name = (name: string) => Buffer.from(name, 'latin1').toString('utf8');

/** Set by the middleware below for every API request. */
const userOf = (res: Response) => res.locals.user as Identity;
/** Set for every /projects/:id request: how the user is related to the project. */
const roleOf = (res: Response) => res.locals.role as Role;

/**
 * Behind Access the session is a cookie, so a page on another site must not be able to make the
 * browser change things here. Reject state-changing requests and WebSockets from other origins.
 */
function sameOrigin(req: import('node:http').IncomingMessage): boolean {
  if (AUTH_MODE === 'none') return true;
  const origin = req.headers.origin;
  if (!origin) return true; // not sent by browsers for same-origin GETs; non-browser clients still need a token
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function cleanShareToken(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed.length <= 128 ? trimmed : null;
}

function extractShareToken(req: Request): string | null {
  return cleanShareToken(req.headers['x-latism-share']) ?? cleanShareToken(req.query.share);
}

function extractShareTokenFromUrl(rawUrl: string | undefined): string | null {
  try {
    return cleanShareToken(new URL(rawUrl ?? '', 'http://localhost').searchParams.get('share'));
  } catch {
    return null;
  }
}

function sanitizeMeta(meta: ProjectMeta, viaShareLink = false) {
  const { shareToken, ...rest } = meta;
  if (viaShareLink) {
    const { owner: _owner, members: _members, viewers: _viewers, teams: _teams, github: _github, shareRole: _shareRole, ...publicFields } = rest;
    return { ...publicFields, linkSharing: Boolean(shareToken), viaShareLink: true };
  }
  return { ...rest, linkSharing: Boolean(shareToken) };
}

/**
 * A page of the app to send someone back to after a sign-in: "/", "/vaults", "/project/<id>" or
 * "/vault/<id>" (an older "#/…" form is accepted too). Anything else, such as another site, is "/".
 */
export function appPath(next: unknown): string {
  const p = typeof next === 'string' ? next.replace(/^#/, '') : '';
  return /^\/(?:(?:project|vault)\/[a-z0-9]{12}(?:\?share=[A-Za-z0-9_-]{8,128})?|vaults)?$/.test(p) ? p : '/';
}

/** Safe same-site destination after Google OAuth: an app page, or an in-progress MCP OAuth authorize URL. */
function returnPath(next: unknown): string {
  if (typeof next === 'string' && /^\/api\/oauth\/authorize(?:\?[A-Za-z0-9_.!~*'()%;/?:@&=+$,#-]+)?$/.test(next) && !next.startsWith('//')) {
    return next;
  }
  return appPath(next);
}

api.use((req, _res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) throw new HttpError(403, 'Cross-site request refused');
  next();
});

// Public first-party Google OAuth endpoints (must run before the 401 session check below).
if (AUTH_MODE === 'google') {
  api.get(['/login', '/auth/google'], async (req, res) => {
    const dest = returnPath(req.query.next);
    if (await authenticate(req)) return res.redirect(dest);
    startGoogleLogin(req, res, siteOrigin, dest);
  });
  api.get('/auth/google/callback', (req, res) => finishGoogleLogin(req, res, siteOrigin));
  api.post('/auth/logout', (req, res) => finishLogout(req, res));
  api.get('/auth/logout', (req, res) => finishLogout(req, res));
} else {
  api.get('/auth/logout', (_req, res) => res.redirect(AUTH_MODE === 'access' ? '/cdn-cgi/access/logout' : '/'));
}

// Every API call needs a signed-in user (always true when sign-in is off),
// except read-only project requests carrying a share token (checked per project below). Drawing a
// note's TikZ picture is one of them, though its source makes it a POST.
api.use(async (req, res, next) => {
  const user = await authenticate(req);
  if (user) {
    res.locals.user = user;
    return next();
  }
  // An AI connector opening /api/oauth/authorize in the browser should sign in with Google first, then continue.
  if (AUTH_MODE === 'google' && req.method === 'GET' && req.path === '/oauth/authorize') {
    return res.redirect(`/api/login?next=${encodeURIComponent(req.originalUrl)}`);
  }
  const reads =
    ((req.method === 'GET' || req.method === 'HEAD') && /^\/projects\/[a-z0-9]{12}(?:\/|$)/.test(req.path)) ||
    (req.method === 'POST' && /^\/projects\/[a-z0-9]{12}\/tikz$/.test(req.path));
  if (reads && extractShareToken(req)) {
    res.locals.user = { email: null, admin: false };
    res.locals.unauthenticated = true;
    return next();
  }
  throw new HttpError(401, 'Your sign-in has expired. Reload the page to sign in again.');
});

// Project routes are only reachable by the owner, people it is shared with, admins, or a valid link-share viewer.
// Everyone else gets 404, so project IDs cannot be probed.
api.use('/projects/:id', async (req, res, next) => {
  if (!isProjectId(id(req))) return next(); // e.g. /projects/import
  const meta = await getProject(id(req));
  const unauth = Boolean(res.locals.unauthenticated);
  let role = unauth ? null : roleFor(meta, userOf(res));
  let viaShareLink = false;
  // Like Canva: someone who opens an edit link signed in joins the project as an editor.
  const joiner = unauth ? null : userOf(res).email;
  if (
    (!role || role === 'viewer') && joiner && meta.owner && meta.shareRole === 'editor' &&
    verifyShareToken(meta, extractShareToken(req))
  ) {
    await withAccessChange([id(req)], [joiner], () =>
      updateSharing(id(req), ({ editors, viewers }) => ({ editors: [...editors, joiner], viewers: viewers.filter((m) => m !== joiner) })),
    );
    role = 'editor';
  }
  if (!role) {
    if (verifyShareToken(meta, extractShareToken(req))) {
      role = 'viewer';
      viaShareLink = true;
    } else {
      throw new HttpError(404, 'Project not found');
    }
  }
  res.locals.role = role;
  res.locals.viaShareLink = viaShareLink;
  if (viaShareLink) {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.path === '/members') {
      throw new HttpError(403, 'Only project members can view the sharing list');
    }
    if (req.path === '/snapshots' || req.path.startsWith('/snapshots/')) {
      throw new HttpError(403, 'Version history is only available to project members');
    }
    const shareViewerAllowed =
      req.method === 'GET' ||
      req.method === 'HEAD' ||
      (req.method === 'POST' && req.path === '/tikz') ||
      (!unauth && !!userOf(res).email && req.method === 'POST' && (req.path === '/duplicate' || req.path === '/export-latex'));
    if (!shareViewerAllowed) throw new HttpError(403, 'You can only view this project');
    return next();
  }
  // Viewers only read. They may still copy the project for themselves, export a note as their own project, and leave it.
  const viewerAllowed =
    req.method === 'GET' ||
    (req.method === 'POST' && (req.path === '/duplicate' || req.path === '/export-latex' || req.path === '/download-link' || req.path === '/tikz')) ||
    (req.method === 'DELETE' && req.path === '/members');
  if (!canEdit(role) && !viewerAllowed) throw new HttpError(403, 'You can only view this project');
  next();
});

/**
 * Who may start projects of their own (and so compile them and use the assistant): everyone who signs
 * in. Who can sign in at all is set in Cloudflare Access.
 */
async function mayCreate(user: Identity): Promise<boolean> {
  return user.admin || !!user.email;
}
const INVITE_ONLY = 'Sign in to start projects of your own.';

api.get('/me', async (_req, res) => {
  const user = userOf(res);
  const canCreate = await mayCreate(user);
  res.json({
    ...user,
    name: profileNameFor(user.email),
    auth: AUTH_MODE,
    canCreate,
    ai: canCreate && (await assistantVersion()) !== null,
  });
});

api.patch('/me', async (req, res) => {
  const user = userOf(res);
  if (!user.email) throw new HttpError(400, 'Sign in required to save a display name');
  const name = await setProfileName(user.email, req.body?.name);
  res.json({ name });
});

// The home page's "Sign in" link. Cloudflare Access guards /api, so it signs the person in first and
// then lets them through to here, and they go back to the page they were on.
// ------------------------------------------------------------ OAuth for the remote MCP server (see oauth.ts)

/** The consent page may only post to us, and only be followed by a redirect to the client. */
function sendOAuthPage(res: Response, html: string, redirectUri?: string) {
  const back = redirectUri ? ` ${new URL(redirectUri).origin}` : '';
  res.set({
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; form-action 'self'${back}; frame-ancestors 'none'; base-uri 'none'`,
    'Cache-Control': 'no-store',
    // same-origin, not no-referrer: with no-referrer browsers post the form with "Origin: null", which the cross-site check refuses.
    'Referrer-Policy': 'same-origin',
  });
  res.type('html').send(html);
}

/** Problems with the client itself are shown here; the rest are sent back to the client. */
function oauthFailure(res: Response, err: unknown) {
  if (!(err instanceof OAuthError)) throw err;
  const back = err as OAuthError & { redirectUri?: string; state?: string | null };
  if (back.redirectUri) return res.redirect(redirectWith(back.redirectUri, { error: err.code, error_description: err.message, state: back.state ?? null }));
  res.status(400);
  sendOAuthPage(res, errorPage(err.message));
}

// Behind Access: the person is signed in by the time this runs.
api.get('/oauth/authorize', (req, res) => {
  let a: AuthorizeRequest;
  try {
    a = checkAuthorize(req.query, req);
  } catch (err) {
    return oauthFailure(res, err);
  }
  sendOAuthPage(res, consentPage(a, userOf(res)), a.redirectUri);
});

api.post('/oauth/authorize', express.urlencoded({ extended: false, limit: '16kb' }), (req, res) => {
  let a: AuthorizeRequest;
  try {
    a = checkAuthorize(req.body ?? {}, req);
  } catch (err) {
    return oauthFailure(res, err);
  }
  if (req.body?.decision !== 'allow') {
    return res.redirect(redirectWith(a.redirectUri, { error: 'access_denied', error_description: 'The request was declined', state: a.state }));
  }
  res.redirect(redirectWith(a.redirectUri, { code: issueCode(a, userOf(res)), state: a.state }));
});

// The AI apps (MCP clients) this person has connected, and taking one's access back.
api.get('/oauth/apps', (_req, res) => res.json(appsFor(userOf(res).email)));
api.delete('/oauth/apps/:client', async (req, res) => {
  if (!(await disconnectApp(userOf(res).email, String(req.params.client)))) throw new HttpError(404, 'That app is not connected');
  res.status(204).end();
});

// Cloudflare Access treats /api as the application's address and may land people there after sign-in.
api.get('/', (_req, res) => res.redirect('/'));

api.get('/login', (req, res) => res.redirect(returnPath(req.query.next)));

api.get('/info', async (_req, res) => {
  // LAN addresses are only useful (and only shown) when the app is not behind sign-in.
  const addresses =
    AUTH_MODE === 'none'
      ? Object.values(os.networkInterfaces())
          .flat()
          .filter((a) => a && a.family === 'IPv4' && !a.internal)
          .map((a) => a!.address)
      : [];
  res.json({
    addresses,
    port: PORT,
    tex: await checkTexInstallation(),
    compile: { ...getCompileQueueStats(), cpus: TEX_CPUS, memory: TEX_MEMORY },
  });
});

api.get('/templates', async (_req, res) => res.json(await listTemplates()));

api.get('/projects', async (_req, res) => {
  const user = userOf(res);
  const visible = (await listProjects()).flatMap((p) => {
    const role = roleFor(p, user);
    return role ? [{ ...sanitizeMeta(p), role }] : [];
  });
  const enriched = await Promise.all(
    visible.map(async (p) => ({
      ...p,
      hasPdf: kindOf(p) === 'latex' && (await jobsWithPdf(p.id)).length > 0,
    })),
  );
  res.json(enriched);
});

api.post('/projects', async (req, res) => {
  if (!(await mayCreate(userOf(res)))) throw new HttpError(403, INVITE_ONLY);
  res.status(201).json(await createProject(String(req.body?.name ?? ''), req.body?.template, userOf(res).email));
});

const SAFE_TEX_BASE_RE = /^[a-zA-Z0-9._-]+\.tex$/i;

function sanitizeImportedName(rawName: string, kind: ProjectKind): string {
  const base = path.posix.basename(rawName.replace(/\\/g, '/').trim());
  if (kind === 'vault') {
    const cleaned = base
      .replace(/\.markdown$/i, '.md')
      .replace(/[\\/:*?"<>|#^\[\]\x00-\x1f]/g, '')
      .trim();
    return cleaned || 'Untitled.md';
  }
  if (/\.tex$/i.test(base)) {
    return SAFE_TEX_BASE_RE.test(base) ? base : 'main.tex';
  }
  return base.replace(/[\\/:*?"<>|\x00-\x1f]/g, '').trim() || 'file';
}

function uniqueRelPath(rawName: string, kind: ProjectKind, used: Set<string>): string {
  const clean = sanitizeImportedName(rawName, kind);
  let candidate = normalizeRel(clean);
  if (!used.has(candidate.toLowerCase())) {
    used.add(candidate.toLowerCase());
    return candidate;
  }
  const dot = clean.lastIndexOf('.');
  const stem = dot > 0 ? clean.slice(0, dot) : clean;
  const ext = dot > 0 ? clean.slice(dot) : '';
  for (let n = 2; ; n++) {
    candidate = normalizeRel(`${stem}-${n}${ext}`);
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
  }
}

api.post('/projects/import', uploadSize, upload.fields([{ name: 'file', maxCount: 1 }, { name: 'files', maxCount: 50 }]), async (req, res) => {
  if (!(await mayCreate(userOf(res)))) throw new HttpError(403, INVITE_ONLY);
  const uploaded = req.files as Record<string, Express.Multer.File[]> | undefined;
  const incoming = [...(uploaded?.files ?? []), ...(uploaded?.file ?? [])];
  if (incoming.length === 0) throw new HttpError(400, 'No file selected');

  const kind: ProjectKind = req.body?.kind === 'vault' ? 'vault' : 'latex';
  const requestedName = String(req.body?.name ?? '').trim();

  if (incoming.length === 1 && /\.zip$/i.test(utf8Name(incoming[0].originalname))) {
    let zip: AdmZip;
    try {
      zip = new AdmZip(incoming[0].buffer);
    } catch {
      throw new HttpError(400, 'Invalid .zip file');
    }
    const MAX_ZIP_ENTRIES = 2000;
    const MAX_ZIP_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;
    const entries = zip.getEntries().filter((e) => !e.isDirectory && !/(^|\/)(__MACOSX|\.git)\//.test(e.entryName));
    if (entries.length === 0) throw new HttpError(400, 'The .zip archive is empty');
    if (entries.length > MAX_ZIP_ENTRIES) {
      throw new HttpError(413, `Archive contains too many files (at most ${MAX_ZIP_ENTRIES})`);
    }
    // If everything sits inside a single top-level folder, strip it.
    const tops = new Set(entries.map((e) => e.entryName.split('/')[0]));
    const strip = tops.size === 1 && entries.every((e) => e.entryName.includes('/')) ? [...tops][0].length + 1 : 0;
    let totalBytes = 0;
    const files: { path: string; data: Buffer }[] = [];
    for (const e of entries) {
      totalBytes += e.header.size || 0;
      if (totalBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
        throw new HttpError(413, 'Extracted archive is too large (at most 200 MB)');
      }
      const data = e.getData();
      totalBytes += data.length - (e.header.size || 0);
      if (totalBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
        throw new HttpError(413, 'Extracted archive is too large (at most 200 MB)');
      }
      files.push({ path: normalizeRel(e.entryName.slice(strip)), data });
    }
    const name = requestedName || utf8Name(incoming[0].originalname).replace(/\.zip$/i, '');
    res.status(201).json(await createProjectFromFiles(name, files, userOf(res).email, kind));
    return;
  }

  const named = incoming.map((f) => ({ orig: utf8Name(f.originalname), data: f.buffer }));
  if (named.some((f) => /\.zip$/i.test(f.orig))) {
    throw new HttpError(400, 'Upload a single .zip archive or source files separately');
  }
  if (kind === 'latex' && !named.some((f) => /\.tex$/i.test(f.orig))) {
    throw new HttpError(400, 'Select a .zip archive or a .tex file');
  }
  if (kind === 'vault' && !named.some((f) => /\.(md|markdown)$/i.test(f.orig))) {
    throw new HttpError(400, 'Select a .zip archive or a .md file');
  }

  const used = new Set<string>();
  const files = named.map((f) => ({ path: uniqueRelPath(f.orig, kind, used), data: f.data }));
  const primary =
    kind === 'vault'
      ? named.find((f) => /\.(md|markdown)$/i.test(f.orig))
      : (named.find((f) => /\.tex$/i.test(f.orig) && /\\documentclass\b/.test(f.data.toString('utf8'))) ??
          named.find((f) => /\.tex$/i.test(f.orig)));
  const stem = primary ? path.posix.basename(primary.orig.replace(/\\/g, '/')).replace(/\.(tex|md|markdown)$/i, '') : '';
  const name = requestedName || (kind === 'latex' && /^main$/i.test(stem) ? '' : stem);
  res.status(201).json(await createProjectFromFiles(name, files, userOf(res).email, kind));
});

api.get('/projects/:id', async (req, res) => {
  const meta = await getProject(id(req));
  const foundPdf = kindOf(meta) === 'latex' ? await findOutputPdf(id(req)) : null;
  res.json({
    ...sanitizeMeta(meta, Boolean(res.locals.viaShareLink)),
    role: roleOf(res),
    files: await listFiles(id(req)),
    hasPdf: foundPdf !== null,
    pdfVersion: foundPdf && (await pdfVersion(foundPdf.pdfPath)),
    compiledFile: foundPdf?.mainFile ?? null,
  });
});

api.patch('/projects/:id', async (req, res) => {
  const { name, mainFile, engine } = req.body ?? {};
  const meta = await updateProject(id(req), { name, mainFile, engine });
  broadcast(id(req), { type: 'project' });
  res.json(sanitizeMeta(meta));
});

api.delete('/projects/:id', async (req, res) => {
  if (!canManage(roleOf(res))) throw new HttpError(403, 'Only the owner can delete this project');
  closeChannel(id(req)); // tells everyone who has it open, then disconnects them
  closeForDelete(id(req));
  await removeContainer(id(req)); // its sandbox mounts the folder that is about to go
  await deleteProject(id(req));
  res.status(204).end();
});

api.post('/projects/:id/duplicate', async (req, res) => {
  if (!(await mayCreate(userOf(res)))) throw new HttpError(403, INVITE_ONLY);
  flushProject(id(req));
  res.status(201).json(await duplicateProject(id(req), userOf(res).email));
});

// ------------------------------------------------------------ sharing

const membersOf = (meta: ProjectMeta, includeShareToken: boolean) => ({
  owner: meta.owner ?? null,
  members: [
    ...(meta.members ?? []).map((email) => ({ email, role: 'editor' as ShareRole })),
    ...(meta.viewers ?? []).map((email) => ({ email, role: 'viewer' as ShareRole })),
  ].sort((a, b) => a.email.localeCompare(b.email)),
  // Name and size only: people outside a team do not see who is in it.
  teams: (meta.teams ?? []).flatMap((share) => {
    const team = getTeam(share.id);
    return team ? [{ id: team.id, name: team.name, role: share.role, size: team.members.length + 1 }] : [];
  }),
  shareLink: {
    enabled: Boolean(meta.shareToken),
    role: meta.shareRole === 'editor' ? ('editor' as ShareRole) : ('viewer' as ShareRole),
    ...(includeShareToken && meta.shareToken ? { token: meta.shareToken } : {}),
  },
});

api.get('/projects/:id/members', async (req, res) =>
  res.json(membersOf(await getProject(id(req)), canManage(roleOf(res)))),
);

api.post('/projects/:id/members', async (req, res) => {
  if (AUTH_MODE === 'none') throw new HttpError(400, 'Sharing by email needs sign-in to be enabled');
  if (!canManage(roleOf(res))) throw new HttpError(403, 'Only the owner can share this project');
  const email = normalizeEmail(req.body?.email);
  if (!email) throw new HttpError(400, 'Enter a valid email address');
  const role: ShareRole = req.body?.role === 'viewer' ? 'viewer' : 'editor';
  let wasShared = false;
  const updated = await updateSharing(id(req), (current, meta) => {
    if (!meta.owner) throw new HttpError(400, 'This project has no owner yet. Claim it first.');
    if (email === meta.owner) throw new HttpError(400, 'That person already owns this project');
    // Adding someone who is already shared changes their role.
    wasShared = current.editors.includes(email) || current.viewers.includes(email);
    const editors = current.editors.filter((m) => m !== email);
    const viewers = current.viewers.filter((m) => m !== email);
    return role === 'editor' ? { editors: [...editors, email], viewers } : { editors, viewers: [...viewers, email] };
  });
  // Open editors reconnect so the new permissions apply right away.
  if (wasShared) disconnectEditor(id(req), email, CLOSE_RECONNECT, 'role changed');
  broadcast(id(req), { type: 'project' });
  res.status(201).json(membersOf(updated, true));
});

// The owner removes anyone; anyone else can only remove themselves (leave the project).
api.delete('/projects/:id/members', async (req, res) => {
  const email = normalizeEmail(req.query.email);
  if (!email) throw new HttpError(400, 'Enter a valid email address');
  if (!canManage(roleOf(res)) && email !== userOf(res).email) {
    throw new HttpError(403, 'Only the owner can remove people from this project');
  }
  const updated = await updateSharing(id(req), ({ editors, viewers }) => ({
    editors: editors.filter((m) => m !== email),
    viewers: viewers.filter((m) => m !== email),
  }));
  // An admin removed from the list still has access, and so does someone in a team it is shared with;
  // only disconnect people who lost it.
  const still = roleFor(updated, { email, admin: ADMIN_EMAILS.has(email) });
  if (!still) {
    disconnectEditor(id(req), email);
    disconnectEvents(id(req), email);
  }
  broadcast(id(req), { type: 'project' });
  if (still && still !== 'admin' && email === userOf(res).email) {
    throw new HttpError(400, 'You have access through a team. Leave the team (Teams, in the account menu) to leave this project.');
  }
  res.json(membersOf(updated, canManage(roleOf(res))));
});

api.put('/projects/:id/share-link', async (req, res) => {
  if (AUTH_MODE === 'none') throw new HttpError(400, 'Link sharing is only needed when sign-in is enabled');
  if (!canManage(roleOf(res))) throw new HttpError(403, 'Only the owner can manage link sharing');
  const { enabled, rotate, role } = req.body ?? {};
  let action: 'enable' | 'disable' | 'rotate';
  if (rotate === true) action = 'rotate';
  else if (enabled === true) action = 'enable';
  else if (enabled === false) action = 'disable';
  else throw new HttpError(400, 'Specify enabled or rotate');
  const linkRole = role === 'editor' || role === 'viewer' ? role : undefined;
  const updated = await updateShareLink(id(req), action, linkRole);
  // Visitors who opened an edit link without signing in only view, so a role change needs no reconnect.
  if (action === 'disable' || action === 'rotate') {
    disconnectShareEditors(id(req));
    disconnectShareEvents(id(req));
  }
  broadcast(id(req), { type: 'project' });
  res.json(membersOf(updated, true));
});

/**
 * Runs a change to who may open which projects, then applies it to open connections: people who lost
 * a project are disconnected, and people whose role changed reconnect with the new one.
 */
async function withAccessChange<T>(projectIds: string[], emails: string[], change: () => Promise<T>): Promise<T> {
  const roles = async () => {
    const out = new Map<string, Role | null>();
    for (const pid of projectIds) {
      const meta = await getProject(pid).catch(() => null);
      for (const email of emails) {
        out.set(`${pid} ${email}`, meta ? roleFor(meta, { email, admin: ADMIN_EMAILS.has(email) }) : null);
      }
    }
    return out;
  };
  const before = await roles();
  const result = await change();
  const after = await roles();
  for (const pid of projectIds) {
    for (const email of emails) {
      const was = before.get(`${pid} ${email}`);
      const now = after.get(`${pid} ${email}`);
      if (was === now) continue;
      if (!now) {
        disconnectEditor(pid, email);
        disconnectEvents(pid, email);
      } else if (was) {
        disconnectEditor(pid, email, CLOSE_RECONNECT, 'role changed');
      }
    }
    broadcast(pid, { type: 'project' });
  }
  return result;
}

const peopleOf = (team: Team) => [team.owner, ...team.members];
const projectsSharedWith = async (teamId: string) =>
  (await listProjects()).filter((p) => p.teams?.some((t) => t.id === teamId)).map((p) => p.id);

// Shares the project with a team the sharer is in, or changes the team's role.
api.post('/projects/:id/teams', async (req, res) => {
  if (AUTH_MODE === 'none') throw new HttpError(400, 'Sharing with a team needs sign-in to be enabled');
  if (!canManage(roleOf(res))) throw new HttpError(403, 'Only the owner can share this project');
  const team = teamFor(String(req.body?.team ?? ''), userOf(res).email ?? '');
  const role: ShareRole = req.body?.role === 'viewer' ? 'viewer' : 'editor';
  const updated = await withAccessChange([id(req)], peopleOf(team), () =>
    updateTeamSharing(id(req), (current, meta) => {
      if (!meta.owner) throw new HttpError(400, 'This project has no owner yet. Claim it first.');
      return [...current.filter((t) => t.id !== team.id), { id: team.id, role }];
    }),
  );
  res.status(201).json(membersOf(updated, true));
});

api.delete('/projects/:id/teams', async (req, res) => {
  if (!canManage(roleOf(res))) throw new HttpError(403, 'Only the owner can remove a team from this project');
  const teamId = String(req.query.team ?? '');
  const team = getTeam(teamId);
  const updated = await withAccessChange([id(req)], team ? peopleOf(team) : [], () =>
    updateTeamSharing(id(req), (current) => current.filter((t) => t.id !== teamId)),
  );
  res.json(membersOf(updated, true));
});

// ------------------------------------------------------------ teams (teams.ts)

const myEmail = (res: Response) => {
  const email = userOf(res).email;
  if (!email) throw new HttpError(400, 'Teams need sign-in to be enabled');
  return email;
};
const ownTeam = (req: Request, res: Response) => {
  const teamId = String(req.params.team);
  const team = teamFor(isTeamId(teamId) ? teamId : '', myEmail(res));
  if (team.owner !== myEmail(res)) throw new HttpError(403, 'Only the team owner can do that');
  return team;
};

api.get('/teams', (_req, res) => res.json(userOf(res).email ? teamsOf(userOf(res).email!) : []));

api.post('/teams', async (req, res) => {
  res.status(201).json(await createTeam(myEmail(res), req.body?.name));
});

api.patch('/teams/:team', async (req, res) => {
  const team = await renameTeam(ownTeam(req, res), req.body?.name);
  for (const pid of await projectsSharedWith(team.id)) broadcast(pid, { type: 'project' });
  res.json(team);
});

api.delete('/teams/:team', async (req, res) => {
  const team = ownTeam(req, res);
  const pids = await projectsSharedWith(team.id);
  await withAccessChange(pids, peopleOf(team), async () => {
    await deleteTeam(team);
    for (const pid of pids) await updateTeamSharing(pid, (current) => current.filter((t) => t.id !== team.id)).catch(() => {});
  });
  res.status(204).end();
});

api.post('/teams/:team/members', async (req, res) => {
  const team = ownTeam(req, res);
  const email = normalizeEmail(req.body?.email);
  if (!email) throw new HttpError(400, 'Enter a valid email address');
  res.status(201).json(await withAccessChange(await projectsSharedWith(team.id), [email], () => addTeamMember(team, email)));
});

// The owner removes anyone; anyone else can only remove themselves (leave the team).
api.delete('/teams/:team/members', async (req, res) => {
  const teamId = String(req.params.team);
  const team = teamFor(isTeamId(teamId) ? teamId : '', myEmail(res));
  const email = normalizeEmail(req.query.email);
  if (!email) throw new HttpError(400, 'Enter a valid email address');
  if (team.owner !== myEmail(res) && email !== myEmail(res)) throw new HttpError(403, 'Only the team owner can remove people');
  const updated = await withAccessChange(await projectsSharedWith(team.id), [email], () => removeTeamMember(team, email));
  if (email === myEmail(res)) return res.status(204).end();
  res.json(updated);
});

// Admins take over projects that have no owner (created before sign-in was turned on).
api.post('/projects/:id/claim', async (req, res) => {
  const user = userOf(res);
  if (!user.admin || !user.email) throw new HttpError(403, 'Only an admin can claim a project');
  const updated = await setOwner(id(req), user.email);
  broadcast(id(req), { type: 'project' });
  res.json({ ...sanitizeMeta(updated), role: 'owner' });
});

api.get('/projects/:id/files', async (req, res) => res.json(await listFiles(id(req))));

api.post('/projects/:id/files', async (req, res) => {
  const { path: rel, type = 'file', content = '' } = req.body ?? {};
  const created = await createEntry(id(req), rel, type === 'folder' ? 'folder' : 'file', String(content));
  broadcast(id(req), { type: 'tree' });
  res.status(201).json({ path: created });
});

/** Same cap as the JSON body limit above. */
const MAX_TEXT_BYTES = 5 * 1024 * 1024;

// Replaces the content of an existing text file as a normal edit, so anyone who has it open sees the
// change live (an upload would close their editors instead). New files go through POST /files.
api.put('/projects/:id/text', async (req, res) => {
  const { path: rel, content } = req.body ?? {};
  if (typeof content !== 'string') throw new HttpError(400, 'Missing content');
  if (Buffer.byteLength(content) > MAX_TEXT_BYTES) throw new HttpError(413, 'That file is too large (at most 5 MB)');
  const file = resolveInProject(id(req), String(rel ?? ''));
  if (!(await fs.stat(file.abs).catch(() => null))?.isFile()) throw new HttpError(404, `"${file.rel}" not found`);
  if (!isTextFile(file.rel)) throw new HttpError(400, `"${file.rel}" is not a text file`);
  const changed = replaceText(id(req), file.rel, content);
  if (changed) await touchProject(id(req));
  res.json({ path: file.rel, changed });
});

/**
 * Replaces one exact piece of a text file (or every copy of it), for agents that change a few lines
 * without sending the whole file. Applied to the live document in one step, so edits others make at the
 * same moment are kept.
 */
api.patch('/projects/:id/text', async (req, res) => {
  const { path: rel, old_string: oldRaw, new_string: newRaw, replace_all: all } = req.body ?? {};
  if (typeof oldRaw !== 'string' || !oldRaw) throw new HttpError(400, 'old_string must be the exact text to replace');
  if (typeof newRaw !== 'string') throw new HttpError(400, 'new_string is missing');
  if (oldRaw === newRaw) throw new HttpError(400, 'old_string and new_string are the same');
  const file = resolveInProject(id(req), String(rel ?? ''));
  if (!(await fs.stat(file.abs).catch(() => null))?.isFile()) throw new HttpError(404, `"${file.rel}" not found`);
  if (!isTextFile(file.rel)) throw new HttpError(400, `"${file.rel}" is not a text file`);
  let count = 0;
  let line = 0;
  editText(id(req), file.rel, (text) => {
    // Agents write "\n"; files saved on Windows may use "\r\n".
    const crlf = !text.includes(oldRaw) && text.includes('\r\n') && oldRaw.includes('\n');
    const find = crlf ? oldRaw.replace(/\r?\n/g, '\r\n') : oldRaw;
    const insert = crlf ? newRaw.replace(/\r?\n/g, '\r\n') : newRaw;
    const at: number[] = [];
    for (let i = text.indexOf(find); i !== -1; i = text.indexOf(find, i + find.length)) at.push(i);
    if (!at.length) throw new HttpError(404, `old_string was not found in ${file.rel}. Read the file again: it may have changed.`);
    if (at.length > 1 && all !== true) {
      throw new HttpError(409, `old_string appears ${at.length} times in ${file.rel}. Include more of the surrounding text, or set replace_all.`);
    }
    const next = text.length + at.length * (insert.length - find.length);
    if (next > MAX_TEXT_BYTES) throw new HttpError(413, 'That file would be too large (at most 5 MB)');
    count = at.length;
    line = text.slice(0, at[0]).split('\n').length;
    return at.map((from) => ({ from, to: from + find.length, insert }));
  });
  await touchProject(id(req));
  res.json({ path: file.rel, replaced: count, line });
});

// ------------------------------------------------------------ one-time upload links (upload_file in MCP)

/**
 * An agent whose file is on its own computer cannot hand the remote MCP server the bytes. It asks for one
 * of these links and sends the file to it with curl. A link works once, for one file path, for 15 minutes.
 */
interface UploadLink {
  projectId: string;
  path: string;
  user: Identity;
  expires: number;
}
const uploadLinks = new Map<string, UploadLink>();
const UPLOAD_LINK_MS = 15 * 60 * 1000;

api.post('/projects/:id/upload-link', (req, res) => {
  const { rel } = resolveInProject(id(req), String(req.body?.path ?? ''));
  if (!rel || rel.endsWith('/')) throw new HttpError(400, 'path must end with a file name, e.g. "images/figure1.png"');
  const now = Date.now();
  for (const [t, l] of uploadLinks) if (l.expires < now) uploadLinks.delete(t);
  if (uploadLinks.size >= 1000) throw new HttpError(429, 'Too many upload links are open. Try again in a few minutes.');
  const token = randomBytes(24).toString('base64url');
  uploadLinks.set(token, { projectId: id(req), path: rel, user: userOf(res), expires: now + UPLOAD_LINK_MS });
  res.status(201).json({ url: `${siteOrigin(req)}/mcp/upload/${token}`, path: rel, expiresInMinutes: UPLOAD_LINK_MS / 60000 });
});

// ------------------------------------------------------------ download links (download_file in MCP)

/**
 * The remote MCP server cannot put a file on the agent's own computer either. The agent asks for one of
 * these links (a file, the compiled PDF or the whole project as a .zip) and fetches it with curl. A link
 * works for 15 minutes, as the person who asked, while they can still open the project.
 */
interface DownloadLink {
  projectId: string;
  what: 'file' | 'pdf' | 'zip';
  /** The file, or for a PDF the .tex file it was compiled from (null: the main file). */
  path: string | null;
  user: Identity;
  expires: number;
}
const downloadLinks = new Map<string, DownloadLink>();
const DOWNLOAD_LINK_MS = 15 * 60 * 1000;

const safeFileName = (name: string, fallback: string) => name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').trim() || fallback;

async function zipProject(projectId: string): Promise<{ name: string; data: Buffer }> {
  flushProject(projectId);
  const meta = await getProject(projectId);
  const zip = new AdmZip();
  zip.addLocalFolder(filesRoot(projectId));
  return { name: `${safeFileName(meta.name || '', 'project')}.zip`, data: zip.toBuffer() };
}

api.post('/projects/:id/download-link', async (req, res) => {
  const meta = await getProject(id(req));
  const what: DownloadLink['what'] = req.body?.what === 'pdf' || req.body?.what === 'zip' ? req.body.what : 'file';
  let rel: string | null = null;
  let name: string;
  let bytes: number | null = null;
  if (what === 'file') {
    const file = resolveInProject(id(req), String(req.body?.path ?? ''));
    const st = file.rel ? await fs.stat(file.abs).catch(() => null) : null;
    if (!st?.isFile()) throw new HttpError(404, `"${file.rel}" is not a file in this project`);
    if (isTextFile(file.rel)) flushProject(id(req));
    rel = file.rel;
    name = path.posix.basename(rel);
    bytes = st.size;
  } else if (what === 'pdf') {
    if (kindOf(meta) !== 'latex') throw new HttpError(400, 'Only LaTeX projects have a compiled PDF');
    const target = typeof req.body?.file === 'string' && req.body.file.trim() ? normalizeRel(req.body.file) : null;
    const found = await findOutputPdf(id(req), target);
    if (!found) throw new HttpError(404, 'No PDF yet, compile the project first');
    rel = found.mainFile ?? target;
    const base = rel && rel !== meta.mainFile ? path.posix.basename(rel, '.tex') : meta.name;
    name = `${safeFileName(base || '', 'document')}.pdf`;
    bytes = (await fs.stat(found.pdfPath)).size;
  } else {
    name = `${safeFileName(meta.name || '', 'project')}.zip`;
  }
  const now = Date.now();
  for (const [t, l] of downloadLinks) if (l.expires < now) downloadLinks.delete(t);
  if (downloadLinks.size >= 1000) throw new HttpError(429, 'Too many download links are open. Try again in a few minutes.');
  const token = randomBytes(24).toString('base64url');
  downloadLinks.set(token, { projectId: id(req), what, path: rel, user: userOf(res), expires: now + DOWNLOAD_LINK_MS });
  res.status(201).json({ url: `${siteOrigin(req)}/mcp/download/${token}`, name, bytes, expiresInMinutes: DOWNLOAD_LINK_MS / 60000 });
});

api.post('/projects/:id/upload', uploadSize, upload.array('files', 200), async (req, res) => {
  const dir = req.body?.dir ? normalizeRel(String(req.body.dir)) : '';
  const saved: string[] = [];
  for (const f of (req.files as Express.Multer.File[]) ?? []) {
    const name = utf8Name(f.originalname);
    const rel = normalizeRel(dir ? `${dir}/${name}` : name);
    closeForDelete(id(req), rel); // an open editor for an overwritten file must reload
    saved.push(await writeFileData(id(req), rel, f.buffer));
  }
  broadcast(id(req), { type: 'tree' });
  res.status(201).json({ paths: saved });
});

api.post('/projects/:id/rename', async (req, res) => {
  const { from, to } = req.body ?? {};
  const src = normalizeRel(from);
  const dst = normalizeRel(to);
  const vault = kindOf(await getProject(id(req))) === 'vault';
  const before = vault ? (await listFiles(id(req))).filter((f) => f.type === 'file').map((f) => f.path) : [];
  // Flush & close matching collab rooms right before the disk rename so no in-flight WS edit resurrects the old file.
  const result = await renameEntry(id(req), src, dst, () => closeRoomsForMove(id(req), src));
  moveCollabState(id(req), result.from, result.to);
  if (!vault) await renameCompiledArtifacts(id(req), result.from, result.to);
  // In a vault, links to the moved note (or anything in a moved folder) follow it.
  const relinked = vault ? relinkAfterMove(id(req), before, result.from, result.to) : 0;
  broadcast(id(req), { type: 'renamed', ...result });
  broadcast(id(req), { type: 'tree' });
  res.json({ ...result, relinked });
});

api.delete('/projects/:id/files', async (req, res) => {
  const rel = normalizeRel(String(req.query.path ?? ''));
  closeForDelete(id(req), rel);
  await deleteEntry(id(req), rel);
  broadcast(id(req), { type: 'deleted', path: rel });
  broadcast(id(req), { type: 'tree' });
  res.status(204).end();
});

api.get('/projects/:id/raw/*path', async (req, res) => {
  const rel = (req.params as any).path.join('/');
  const { abs } = resolveInProject(id(req), rel);
  const st = await fs.stat(abs).catch(() => null);
  if (!st?.isFile()) throw new HttpError(404, 'File not found');
  if (isTextFile(rel)) flushProject(id(req));
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // An uploaded .html or .svg opened in its own tab must not run scripts as this site. PDFs are left
  // out: browsers refuse to show a sandboxed PDF. Images shown with <img> are not affected.
  if (!/\.pdf$/i.test(rel)) res.setHeader('Content-Security-Policy', 'sandbox');
  if (req.query.download === '1') res.attachment(path.basename(abs));
  res.sendFile(abs, { dotfiles: 'allow' });
});

api.get('/projects/:id/symbols', async (req, res) => {
  flushProject(id(req));
  res.json(await collectSymbols(id(req)));
});

/** Links between the notes of a vault, for backlinks. */
api.get('/projects/:id/links', async (req, res) => {
  if (kindOf(await getProject(id(req))) !== 'vault') throw new HttpError(400, 'Only vaults have note links');
  flushProject(id(req));
  res.json(await collectLinks(id(req)));
});

async function noteContains(projectId: string, text: string): Promise<boolean> {
  if (!text.trim()) return false;
  flushProject(projectId);
  for (const f of await listFiles(projectId)) {
    if (f.type !== 'file' || !/\.(md|markdown)$/i.test(f.path)) continue;
    const body = await fs.readFile(resolveInProject(projectId, f.path).abs, 'utf8').catch(() => '');
    if (noteHasText(body, text)) return true;
  }
  return false;
}

// A ```tikz block of a note, drawn as SVG (cached by its source).
api.post('/projects/:id/tikz', async (req, res) => {
  const source = typeof req.body?.source === 'string' ? req.body.source : '';
  // Someone who can only view may draw the pictures the notes hold, not run TeX on anything else.
  if (!canEdit(res.locals.role) && !(await noteContains(id(req), source))) throw new HttpError(403, 'You can only view this project');
  res.json({ svg: await renderTikz(id(req), source) });
});

// Text search across a project or vault (case and accents ignored).
api.get('/projects/:id/search', async (req, res) => {
  flushProject(id(req));
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  res.json(await searchProject(id(req), String(req.query.q ?? ''), limit));
});

// The notes that link to one note.
api.get('/projects/:id/backlinks', async (req, res) => {
  if (kindOf(await getProject(id(req))) !== 'vault') throw new HttpError(400, 'Only vaults have note links');
  flushProject(id(req));
  res.json(await backlinksTo(id(req), String(req.query.note ?? '')));
});

/** Compiling, SyncTeX and the assistant are for LaTeX projects; a vault has nothing to compile. */
async function latexOnly(req: Request) {
  if (kindOf(await getProject(id(req))) === 'vault') throw new HttpError(400, 'This is a vault of Markdown notes, not a LaTeX project');
}

api.post('/projects/:id/compile', async (req, res) => {
  await latexOnly(req);
  const requestedFile = typeof req.body?.file === 'string' && req.body.file.trim() ? resolveInProject(id(req), req.body.file).rel : null;
  const clientId = typeof req.body?.clientId === 'string' ? req.body.clientId.slice(0, 40) : null;
  const by = userOf(res).email ?? clientName(req);
  broadcast(id(req), { type: 'compiling', by, ...(requestedFile ? { mainFile: requestedFile } : {}), ...(clientId ? { clientId } : {}) });
  const result = await compileProject(id(req), { quick: req.body?.quick === true, file: requestedFile });
  broadcast(id(req), { type: 'compiled', by, buildId: result.buildId, pdfVersion: result.pdfVersion, status: result.status, mainFile: result.mainFile, ...(clientId ? { clientId } : {}) });
  if (result.pdf && !result.stale) void maybeAutoSnapshot(id(req), by);
  res.json(result);
});

// ------------------------------------------------------------ version history (snapshots)

api.get('/projects/:id/snapshots', async (req, res) => res.json(await listSnapshots(id(req))));
api.post('/projects/:id/snapshots', async (req, res) =>
  res.status(201).json(
    await createSnapshot(id(req), {
      label: typeof req.body?.label === 'string' ? req.body.label : undefined,
      by: userOf(res).email ?? clientName(req),
    }),
  ),
);
api.get('/projects/:id/snapshots/:snapId', async (req, res) =>
  res.json(await inspectSnapshot(id(req), String(req.params.snapId))),
);
api.get('/projects/:id/snapshots/:snapId/diff', async (req, res) =>
  res.json(await diffSnapshotFile(id(req), String(req.params.snapId), String(req.query.path ?? ''))),
);
api.post('/projects/:id/snapshots/:snapId/restore', async (req, res) =>
  res.json(
    await restoreSnapshot(id(req), String(req.params.snapId), {
      path: typeof req.body?.path === 'string' ? req.body.path : undefined,
      by: userOf(res).email ?? clientName(req),
    }),
  ),
);
api.delete('/projects/:id/snapshots/:snapId', async (req, res) => {
  await deleteSnapshot(id(req), String(req.params.snapId));
  res.status(204).end();
});

// ------------------------------------------------------------ Vault -> LaTeX export

api.post('/projects/:id/export-latex', async (req, res) => {
  if (!(await mayCreate(userOf(res)))) throw new HttpError(403, INVITE_ONLY);
  const meta = await getProject(id(req));
  if (kindOf(meta) !== 'vault') throw new HttpError(400, 'Only vault notes can be exported to LaTeX');
  flushProject(id(req));
  const noteRel = normalizeRel(typeof req.body?.note === 'string' && req.body.note.trim() ? req.body.note : meta.mainFile);
  const note = resolveInProject(id(req), noteRel);
  const markdown = await fs.readFile(note.abs, 'utf8').catch(() => {
    throw new HttpError(404, `"${note.rel}" not found`);
  });
  const title = path.posix.basename(note.rel, '.md');
  const vaultFiles = (await listFiles(id(req))).filter((f) => f.type === 'file').map((f) => f.path);
  const { mainTex, assets } = await convertNoteToLatex({
    title,
    markdown,
    notePath: note.rel,
    vaultFiles,
    readVaultFile: (rel) => fs.readFile(resolveInProject(id(req), rel).abs).catch(() => null),
  });
  const created = await createProjectFromFiles(
    title,
    [{ path: 'main.tex', data: Buffer.from(mainTex, 'utf8') }, ...assets],
    userOf(res).email,
    'latex',
  );
  res.status(201).json(created);
});

api.post('/projects/:id/clear-cache', async (req, res) => {
  await clearBuild(id(req));
  res.status(204).end();
});

/**
 * An address that names the version it wants (v) can be kept: opening an unchanged project again then
 * downloads nothing. Private, and never through a share link, which can be turned off.
 */
function pdfCaching(req: Request, res: Response, version: string | null) {
  const keep = version !== null && req.query.v === version && !res.locals.viaShareLink;
  res.setHeader('Cache-Control', keep ? 'private, max-age=2592000, immutable' : 'no-store');
}

api.get('/projects/:id/output.pdf', async (req, res) => {
  const target = typeof req.query.file === 'string' && req.query.file ? req.query.file : null;
  const found = await findOutputPdf(id(req), target);
  if (!found) throw new HttpError(404, 'No PDF yet, compile the project first');
  const version = await pdfVersion(found.pdfPath);
  pdfCaching(req, res, version);
  // The viewer asks for pieces of one version of the PDF (pdf-manifest below); never mix in another one.
  if (typeof req.query.pv === 'string' && req.query.pv !== version) {
    throw new HttpError(412, 'The PDF has changed');
  }
  if (req.query.download) {
    const meta = await getProject(id(req));
    const effective = found.mainFile ?? target;
    const rawName = effective && effective !== meta.mainFile ? path.posix.basename(effective, '.tex') : meta.name;
    const safeName = (rawName || 'document').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').trim() || 'document';
    res.attachment(`${safeName}.pdf`);
  }
  res.sendFile(found.pdfPath, { cacheControl: false });
});

// PDF caching (pdfChunks.ts): which large streams the current PDF has, and each of them by its hash.
api.get('/projects/:id/pdf-manifest', async (req, res) => {
  const target = typeof req.query.file === 'string' && req.query.file ? req.query.file : null;
  const found = await findOutputPdf(id(req), target);
  if (!found) throw new HttpError(404, 'No PDF yet, compile the project first');
  const manifest = await pdfManifest(found.pdfPath);
  if (!manifest) throw new HttpError(409, 'The PDF is being written, try again');
  pdfCaching(req, res, manifest.version);
  res.json(manifest);
});

api.get('/projects/:id/pdf-rest', async (req, res) => {
  const target = typeof req.query.file === 'string' && req.query.file ? req.query.file : null;
  const found = await findOutputPdf(id(req), target);
  const version = String(req.query.v ?? '');
  const data = found && (await readRest(found.pdfPath, version));
  if (!data) throw new HttpError(412, 'The PDF has changed');
  pdfCaching(req, res, version);
  res.type('application/octet-stream').send(data);
});

api.get('/projects/:id/pdf-chunk/:hash', async (req, res) => {
  const hash = String(req.params.hash);
  if (!/^[0-9a-f]{32}$/.test(hash)) throw new HttpError(400, 'Bad chunk name');
  const target = typeof req.query.file === 'string' && req.query.file ? req.query.file : null;
  const found = await findOutputPdf(id(req), target);
  const data = found && (await readChunk(found.pdfPath, hash));
  if (!data) throw new HttpError(404, 'The PDF no longer has this chunk');
  // Named by its content, so it never changes. Private: it comes from someone's project.
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.type('application/octet-stream').send(data);
});

api.post('/projects/:id/bib-lookup', async (req, res) => {
  await latexOnly(req);
  const query = typeof req.body?.query === 'string' ? req.body.query : '';
  res.json(await lookupBibtex(query));
});

api.get('/projects/:id/download.zip', async (req, res) => {
  const { name, data } = await zipProject(id(req));
  res.attachment(name);
  res.send(data);
});

// ------------------------------------------------------------ AI assistant

const lineRange = (v: unknown): AssistRequest['lines'] => {
  const r = v as { from?: unknown; to?: unknown; total?: unknown } | null;
  const ok = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1;
  return r && ok(r.from) && ok(r.to) && ok(r.total) ? { from: r.from, to: r.to, total: r.total } : null;
};

/** Streams the assistant's progress as server-sent events; the last one is "done" or "error". */
api.post('/projects/:id/ai', async (req, res) => {
  if (!(await assistantVersion())) throw new HttpError(404, 'The assistant is not set up on this server');
  if (!(await mayCreate(userOf(res)))) throw new HttpError(403, INVITE_ONLY);
  await latexOnly(req);
  const { file, text, instruction, lines, errors } = req.body ?? {};
  const rel = normalizeRel(String(file ?? ''));
  if (typeof instruction !== 'string' || !instruction.trim()) throw new HttpError(400, 'Describe what the assistant should do');
  if (typeof text !== 'string') throw new HttpError(400, 'Missing text');
  if (text.length > AI_MAX_CHARS) {
    throw new HttpError(413, `That is too long for the assistant (${Math.round(text.length / 1000)}k characters, at most ${AI_MAX_CHARS / 1000}k). Select a smaller part of the file.`);
  }
  const who = userOf(res).email ?? req.socket.remoteAddress ?? 'local';
  const busy = acquireAssistant(who);
  if (busy) throw new HttpError(429, busy);

  try {
    // Unless the piece is the preamble itself, send the main file's preamble along with it.
    const meta = await getProject(id(req));
    let preamble: AssistRequest['preamble'] = null;
    if (!(rel === meta.mainFile && !lineRange(lines)) && !/\\documentclass/.test(text)) {
      flushProject(id(req));
      const source = await fs.readFile(resolveInProject(id(req), meta.mainFile).abs, 'utf8').catch(() => '');
      const found = preambleOf(source);
      if (found) preamble = { file: meta.mainFile, text: found };
    }
    const request: AssistRequest = {
      instruction: instruction.slice(0, 4000),
      file: rel,
      text,
      lines: lineRange(lines),
      preamble,
      errors: (Array.isArray(errors) ? errors : []).slice(0, 30).map((e) => ({
        line: Number.isInteger(e?.line) ? e.line : null,
        message: String(e?.message ?? '').slice(0, 500),
      })),
    };

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    const abort = new AbortController();
    res.on('close', () => !res.writableEnded && abort.abort());
    // Comments keep proxies (Cloudflare closes idle requests after 100 s) from giving up while the model thinks.
    const keepAlive = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n');
    }, 15_000);
    const started = Date.now();
    let outcome = 'stopped';
    try {
      await runAssistant(
        who,
        request,
        (e: AssistEvent) => {
          if (e.type === 'done') outcome = `done (${e.model ?? 'unknown model'})`;
          if (e.type === 'error') outcome = `error: ${e.message}`;
          if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(e)}\n\n`);
        },
        abort.signal,
      );
    } finally {
      clearInterval(keepAlive);
    }
    if (!res.writableEnded) res.end();
    console.log(`[ai] ${who} ${id(req)}/${rel} ${text.length} chars: ${outcome}, ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } finally {
    releaseAssistant(who);
  }
});

api.get('/projects/:id/synctex/forward', async (req, res) => {
  const file = normalizeRel(String(req.query.file ?? ''));
  const target = typeof req.query.target === 'string' && req.query.target ? req.query.target : null;
  res.json(await synctexForward(id(req), file, Number(req.query.line) || 1, Number(req.query.column) || 0, target));
});

api.get('/projects/:id/synctex/reverse', async (req, res) => {
  const target = typeof req.query.target === 'string' && req.query.target ? req.query.target : null;
  const result = await synctexReverse(id(req), Number(req.query.page), Number(req.query.x), Number(req.query.y), target);
  res.json(result);
});

// GitHub sync: connecting accounts, creating, pushing, pulling and importing repositories.
githubRoutes(api, { userOf, roleOf, mayCreate, siteOrigin, appPath });

// Outside Access: MCP clients call these from their own servers. /mcp checks its own bearer tokens.
app.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (req, res) =>
  res.json(protectedResourceMetadata(req)),
);
app.get(
  ['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/mcp', '/.well-known/openid-configuration'],
  (req, res) => res.json(authorizationServerMetadata(req)),
);
// Crash breadcrumbs from iPhones and iPads (client/src/clientLog.ts), written to the server log. Open to anyone,
// so each address may send only a few small messages a minute.
const clientLogHits = new Map<string, { minute: number; count: number }>();
app.post('/client-log', express.text({ type: () => true, limit: '4kb' }), (req, res) => {
  res.status(204).end();
  const ip = req.get('cf-connecting-ip') ?? req.socket.remoteAddress ?? '?';
  const minute = Math.floor(Date.now() / 60_000);
  const hit = clientLogHits.get(ip);
  if (hit && hit.minute === minute && ++hit.count > 60) return;
  if (!hit || hit.minute !== minute) {
    if (clientLogHits.size > 5000) clientLogHits.clear();
    clientLogHits.set(ip, { minute, count: 1 });
  }
  let entry: unknown;
  try {
    entry = JSON.parse(String(req.body));
  } catch {
    return;
  }
  const ua = (req.get('user-agent') ?? '').replace(/^Mozilla\/5\.0 /, '').slice(0, 140);
  console.log('[client]', ip, JSON.stringify(entry).slice(0, 1000), '|', ua);
});

app.post('/oauth/register', async (req, res) => {
  res.set('Cache-Control', 'no-store').status(201).json(await registerClient(req.body));
});
app.post('/oauth/token', express.urlencoded({ extended: false, limit: '16kb' }), async (req, res) => {
  res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' }).json(await exchangeToken(req.body ?? {}));
});
// The file body of a one-time upload link (see upload-link above). Outside /api: the token is the credential.
app.use('/mcp/upload/:token', express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }), async (req, res) => {
  if (req.method !== 'PUT' && req.method !== 'POST') return res.set('Allow', 'PUT, POST').status(405).json({ error: 'Use PUT' });
  const token = String(req.params.token);
  const link = uploadLinks.get(token);
  if (!link || link.expires < Date.now()) throw new HttpError(404, 'This upload link has expired or was already used. Ask for a new one.');
  const data = req.body;
  if (!Buffer.isBuffer(data) || !data.length) throw new HttpError(400, 'Send the file as the request body: curl -T <file> <link>');
  uploadLinks.delete(token);
  const meta = await getProject(link.projectId);
  if (!canEdit(roleFor(meta, link.user))) throw new HttpError(403, 'You can no longer edit this project');
  closeForDelete(link.projectId, link.path); // an open editor for an overwritten file must reload
  const saved = await writeFileData(link.projectId, link.path, data);
  broadcast(link.projectId, { type: 'tree' });
  res.status(201).json({ path: saved, bytes: data.length });
});

// A download link (see download-link above). Outside /api: the token is the credential.
app.get('/mcp/download/:token', async (req, res) => {
  const link = downloadLinks.get(String(req.params.token));
  if (!link || link.expires < Date.now()) throw new HttpError(404, 'This download link has expired. Ask for a new one.');
  const meta = await getProject(link.projectId);
  if (!roleFor(meta, link.user)) throw new HttpError(403, 'You can no longer open this project');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (link.what === 'zip') {
    const { name, data } = await zipProject(link.projectId);
    res.attachment(name);
    return res.send(data);
  }
  if (link.what === 'pdf') {
    const found = await findOutputPdf(link.projectId, link.path);
    if (!found) throw new HttpError(404, 'The PDF is gone. Compile the project again.');
    const rel = found.mainFile ?? link.path;
    const base = rel && rel !== meta.mainFile ? path.posix.basename(rel, '.tex') : meta.name;
    res.attachment(`${safeFileName(base || '', 'document')}.pdf`);
    return res.sendFile(found.pdfPath);
  }
  const { abs } = resolveInProject(link.projectId, link.path!);
  if (!(await fs.stat(abs).catch(() => null))?.isFile()) throw new HttpError(404, 'That file is no longer in the project');
  if (isTextFile(link.path!)) flushProject(link.projectId);
  res.setHeader('Content-Security-Policy', 'sandbox');
  res.attachment(path.basename(abs));
  res.sendFile(abs, { dotfiles: 'allow' });
});

// The picture in a share link's preview (linkPreview.ts). Outside /api: chat apps fetch it, and the share token is the credential.
app.get('/preview/:name', async (req, res) => {
  const projectId = /^([a-z0-9]{12})\.jpg$/.exec(String(req.params.name))?.[1];
  const meta = projectId ? await sharedProject(projectId, cleanShareToken(req.query.share)) : null;
  if (!meta) throw new HttpError(404, 'Not found');
  const image = await linkCard(meta);
  if (!image) return res.redirect('/og.png');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.type('jpeg').send(image);
});

app.all('/mcp', handleMcp);

app.use('/api', api);
app.use('/api', (_req, res) => res.status(404).json({ error: 'API not found' }));

// Serve the built client (npm run build) when available.
let clientBuildVersion: string | undefined;
if (existsSync(CLIENT_DIST)) {
  // Build output names carry a content hash, so browsers (and Cloudflare) can keep them for good;
  // index.html is always revalidated so a new release is picked up on the next load.
  app.use('/assets', express.static(path.join(CLIENT_DIST, 'assets'), { immutable: true, maxAge: '1y' }));
  app.use(
    express.static(CLIENT_DIST, {
      index: false, // the page itself comes from the route below
      maxAge: '7d',
      setHeaders: (res, file) => {
        if (file.endsWith('.html')) {
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Referrer-Policy', 'same-origin');
        }
      },
    }),
  );
  // Link previews need absolute URLs (og:image), so the page carries the address it was asked for.
  const page = await fs.readFile(path.join(CLIENT_DIST, 'index.html'), 'utf8');
  clientBuildVersion = createHash('sha1').update(page).digest('hex').slice(0, 12);
  // Only the app's own scripts run, whatever ends up in a note or a file name, and no other site can frame
  // the app. The page's one inline script (theme before first paint) is allowed by its hash; pdf.js needs WebAssembly.
  const inline = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`);
  const csp = [
    `script-src 'self' 'wasm-unsafe-eval' ${inline.join(' ')}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
  app.get('/{*splat}', async (req, res) => {
    // A missing hashed file (from an older release) must not come back as the HTML page.
    if (req.path.startsWith('/assets/')) return res.status(404).end();
    const host = /^[a-z0-9.-]+(:\d+)?$/i.test(req.get('host') ?? '') ? req.get('host')! : 'localhost';
    const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', csp);
    if (!local) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    const origin = `${local ? 'http' : 'https'}://${host}`;
    const html = page.replaceAll('__ORIGIN__', origin);
    // A link to a project or vault says what it opens.
    const opens = /^\/(project|vault)\/([a-z0-9]{12})\/?$/.exec(req.path);
    const preview = opens && (await previewFor(origin, opens[1] as 'project' | 'vault', opens[2], cleanShareToken(req.query.share)).catch(() => null));
    res.type('html').send(preview ? withPreview(html, preview) : html);
  });
}

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err instanceof OAuthError) return res.status(err.status).json({ error: err.code, error_description: err.message });
  if (err instanceof multer.MulterError) return res.status(400).json({ error: `Upload error: ${err.message}` });
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});

const server = createServer(app);
const collab = createCollabServer();
const events = createEventServer(clientBuildVersion);

function rejectUpgrade(socket: Duplex, status: number, text: string) {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

async function resolveWsAccess(
  projectId: string,
  user: Identity | null,
  shareToken: string | null,
): Promise<{ role: Role; viaShareLink: boolean } | null> {
  try {
    if (!isProjectId(projectId)) return null;
    const meta = await getProject(projectId);
    if (user) {
      const role = roleFor(meta, user);
      if (role) return { role, viaShareLink: false };
    }
    if (verifyShareToken(meta, shareToken)) return { role: 'viewer', viaShareLink: true };
    return null;
  } catch {
    return null; // no such project
  }
}

server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => socket.destroy());
  // Same rules as the API. The handshake is not complete yet, so the client cannot send
  // anything while this check runs. Any failure closes the socket; it never reaches the process.
  (async () => {
    // The sockets live under /api with every other private endpoint, so Cloudflare Access only has to
    // guard /api and the home page stays public. /collab and /events still work for older clients.
    req.url = (req.url ?? '').replace(/^\/api(?=\/(collab|events)\/)/, '');
    const pathname = req.url.split('?')[0];
    const target = pathname.startsWith('/collab/') ? collab : pathname.startsWith('/events/') ? events : null;
    if (!target) return socket.destroy();
    if (!sameOrigin(req)) return rejectUpgrade(socket, 403, 'Forbidden');
    const shareToken = extractShareTokenFromUrl(req.url);
    const user = await authenticate(req);
    if (!user && !shareToken) return rejectUpgrade(socket, 401, 'Unauthorized');
    const projectId = pathname.split('/')[2] ?? '';
    const access = await resolveWsAccess(projectId, user, shareToken);
    if (!access) return rejectUpgrade(socket, 404, 'Not Found');
    Object.assign(req, { userEmail: user?.email ?? null, userRole: access.role, viaShareLink: access.viaShareLink });
    target.handleUpgrade(req, socket, head, (ws) => {
      target.emit('connection', ws, req);
      // Sharing may have changed while we were checking: confirm once the socket is registered.
      resolveWsAccess(projectId, user, shareToken).then((now) => {
        if (!now) {
          ws.close(4403, 'access removed');
        } else if (now.role !== access.role || now.viaShareLink !== access.viaShareLink) {
          ws.close(CLOSE_RECONNECT, 'role changed');
        }
      });
    });
  })().catch((err) => {
    console.error('[upgrade]', err);
    socket.destroy();
  });
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    flushAll();
    stopAllContainersSync();
    process.exit(0);
  });
}

server.listen(PORT, HOST, async () => {
  void cleanupContainers(); // leftovers from a previous run; never delays start-up
  void warmFontCaches();
  const tex = await checkTexInstallation();
  const { runner, problem } = await texRunner();
  console.log(`Latism is running at http://localhost:${PORT}`);
  console.log(
    runner?.kind === 'docker'
      ? `Compilation: Docker sandbox (each project sees only its own files)`
      : runner
        ? `Compilation: local TeX, not sandboxed${problem ? ` (sandbox unavailable: ${problem})` : ''}`
        : `Compilation: unavailable until the sandbox is ready (${problem})`,
  );
  console.log(
    AUTH_MODE === 'google'
      ? `Sign-in: Google OAuth, admins: ${[...ADMIN_EMAILS].join(', ') || '(none set)'}`
      : AUTH_MODE === 'access'
        ? `Sign-in: Cloudflare Access (${ACCESS_TEAM_DOMAIN}), admins: ${[...ADMIN_EMAILS].join(', ') || '(none set)'}`
        : 'Sign-in: off. Anyone who can reach this server can open every project.',
  );
  if (AUTH_MODE !== 'none' && runner?.kind === 'local') {
    console.warn(
      'WARNING: compilation is not sandboxed. A signed-in user can make TeX read files outside their project,' +
        ' including other projects. Start Docker and run `npm run sandbox:pull` to isolate compiles.',
    );
  }
  const agent = await assistantVersion();
  console.log(agent ? `Assistant: ${agent}${AI_MODEL ? `, model ${AI_MODEL}` : ''}` : 'Assistant: off (omp not found)');
  console.log(`Project data: ${PROJECTS_DIR}`);
  if (!tex && runner?.kind !== 'docker') console.warn('WARNING: latexmk not found. Install MiKTeX or TeX Live, or use the Docker sandbox.');
});
