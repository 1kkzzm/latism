/**
 * Identity & sign-in:
 * - `'google'`: Direct first-party Google OAuth 2.0 (Authorization Code + PKCE S256 + browser-bound
 *   state) with hashed server-side sessions (`data/sessions.json`) and `__Host-` HttpOnly cookies.
 * - `'access'`: Cloudflare Access JWT verification against the team's public keys.
 * - `'none'`: Open access for local / LAN single-team use.
 */
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import type { Request, Response } from 'express';
import {
  ACCESS_AUD, ACCESS_CERTS_URL, ACCESS_TEAM_DOMAIN, ADMIN_EMAILS, ALLOWED_DOMAINS, ALLOWED_EMAILS, DATA_DIR,
  GOOGLE_AUTH_URL, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_TOKEN_URL, GOOGLE_USERINFO_URL,
} from './config.js';
import { HttpError, type ProjectMeta } from './projects.js';
import { getTeam, inTeam } from './teams.js';

export type AuthMode = 'google' | 'access' | 'none';
export const AUTH_MODE: AuthMode =
  GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET
    ? 'google'
    : ACCESS_TEAM_DOMAIN && ACCESS_AUD
      ? 'access'
      : 'none';

export interface Identity {
  /** Signed-in email; null when sign-in is not configured. */
  email: string | null;
  admin: boolean;
}

/** Without sign-in everyone is treated as an administrator: the original single-team behaviour. */
const OPEN: Identity = { email: null, admin: true };

/**
 * Requests this server makes to its own API on someone's behalf (the remote MCP server, after that
 * person signed in through OAuth) carry this key. It is made at start-up and never leaves the process.
 */
const INTERNAL_KEY = Buffer.from(randomBytes(32).toString('base64url'));
export const internalHeaders = (email: string | null): Record<string, string> => ({
  'x-latism-internal': INTERNAL_KEY.toString(),
  ...(email ? { 'x-latism-user': email } : {}),
});

function internalIdentity(req: IncomingMessage): Identity | null {
  const key = req.headers['x-latism-internal'];
  if (typeof key !== 'string') return null;
  const given = Buffer.from(key);
  if (given.length !== INTERNAL_KEY.length || !timingSafeEqual(given, INTERNAL_KEY)) return null;
  const email = normalizeEmail(req.headers['x-latism-user']);
  return email ? { email, admin: ADMIN_EMAILS.has(email) } : null;
}

export type Role = 'owner' | 'editor' | 'viewer' | 'admin';
export type ShareRole = 'editor' | 'viewer';

export function roleFor(meta: ProjectMeta, user: Identity): Role | null {
  if (user.email && meta.owner === user.email) return 'owner';
  if (user.admin) return 'admin';
  if (!user.email) return null;
  const email = user.email;
  if (meta.members?.includes(email)) return 'editor';
  // Through a team: the best role of any team the person is in.
  let viaTeam: ShareRole | null = null;
  for (const share of meta.teams ?? []) {
    const team = getTeam(share.id);
    if (!team || !inTeam(team, email)) continue;
    if (share.role === 'editor') return 'editor';
    viaTeam = 'viewer';
  }
  if (viaTeam || meta.viewers?.includes(email)) return 'viewer';
  return null;
}

/** Viewers can read everything but change nothing (files, settings, builds). */
export const canEdit = (role: Role | null) => role !== null && role !== 'viewer';

/** Owners and admins can delete a project and change who it is shared with. */
export const canManage = (role: Role | null) => role === 'owner' || role === 'admin';

export function allowedEmail(email: string): boolean {
  if (ADMIN_EMAILS.has(email)) return true;
  if (ALLOWED_EMAILS.size === 0 && ALLOWED_DOMAINS.size === 0) return true;
  if (ALLOWED_EMAILS.has(email)) return true;
  const domain = email.split('@')[1] ?? '';
  return ALLOWED_DOMAINS.has(domain);
}

// ------------------------------------------------------------ first-party sessions & Google OAuth

const SESSION_TTL_S = 30 * 24 * 60 * 60;
const SESSION_TTL_MS = SESSION_TTL_S * 1000;
const SESSION_RENEW_MS = 6 * 60 * 60 * 1000;
const MAX_USER_SESSIONS = 20;
const LOGIN_STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_LOGINS = 500;

interface StoredSession {
  email: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

interface PendingLogin {
  nonceHash: string;
  verifier: string;
  next: string;
  expires: number;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('base64url');

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const sessions: Record<string, StoredSession> = (() => {
  try {
    if (existsSync(SESSIONS_FILE)) {
      const parsed = JSON.parse(readFileSync(SESSIONS_FILE, 'utf8')) as { sessions?: Record<string, StoredSession> };
      return parsed.sessions ?? {};
    }
  } catch (err) {
    console.error('[auth] Could not read sessions.json, starting empty:', err);
  }
  return {};
})();

interface StoredProfile {
  name: string;
  updatedAt: string;
}

const PROFILES_FILE = path.join(DATA_DIR, 'profiles.json');
const profiles: Record<string, StoredProfile> = (() => {
  try {
    if (existsSync(PROFILES_FILE)) {
      const parsed = JSON.parse(readFileSync(PROFILES_FILE, 'utf8')) as { profiles?: Record<string, StoredProfile> };
      return parsed.profiles ?? {};
    }
  } catch (err) {
    console.error('[auth] Could not read profiles.json, starting empty:', err);
  }
  return {};
})();

let savingProfiles: Promise<void> = Promise.resolve();
function saveProfiles(): Promise<void> {
  const data = JSON.stringify({ profiles }, null, 2);
  savingProfiles = savingProfiles.then(async () => {
    try {
      await fs.mkdir(DATA_DIR, { recursive: true });
      const tmp = `${PROFILES_FILE}.${process.pid}.tmp`;
      await fs.writeFile(tmp, data, { mode: 0o600 });
      await fs.rename(tmp, PROFILES_FILE);
    } catch (err) {
      console.error('[auth] Could not save profiles.json:', err);
    }
  });
  return savingProfiles;
}

export function profileNameFor(email: string | null): string | null {
  if (!email) return null;
  return profiles[email.toLowerCase()]?.name ?? null;
}

export function sanitizeProfileName(raw: unknown): string {
  if (typeof raw !== 'string') throw new HttpError(400, 'Please enter a display name');
  const cleaned = raw
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim();
  if (!cleaned) throw new HttpError(400, 'Please enter a display name');
  return cleaned;
}

export async function setProfileName(email: string, raw: unknown): Promise<string> {
  const key = normalizeEmail(email);
  if (!key) throw new HttpError(400, 'Valid email required');
  const name = sanitizeProfileName(raw);
  profiles[key] = { name, updatedAt: new Date().toISOString() };
  await saveProfiles();
  return name;
}

let savingSessions: Promise<void> = Promise.resolve();
function saveSessions(): Promise<void> {
  const now = Date.now();
  for (const [hash, s] of Object.entries(sessions)) {
    if (!s || s.expiresAt <= now) delete sessions[hash];
  }
  const data = JSON.stringify({ sessions });
  savingSessions = savingSessions.then(async () => {
    try {
      await fs.mkdir(DATA_DIR, { recursive: true });
      const tmp = `${SESSIONS_FILE}.${process.pid}.tmp`;
      await fs.writeFile(tmp, data, { mode: 0o600 });
      await fs.rename(tmp, SESSIONS_FILE);
    } catch (err) {
      console.error('[auth] Could not save sessions.json:', err);
    }
  });
  return savingSessions;
}

function isLocalHost(req: IncomingMessage): boolean {
  const host = typeof req.headers.host === 'string' ? req.headers.host : '';
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
}

// On HTTPS we use the RFC 6265bis `__Host-` prefix (Secure, Path=/, no Domain), so sibling
// subdomains on the same parent domain can never read or overwrite Latism's cookies.
const sessionCookieName = (req: IncomingMessage) => (isLocalHost(req) ? 'latism_session' : '__Host-latism_session');
const oauthCookieName = (req: IncomingMessage) => (isLocalHost(req) ? 'latism_oauth' : '__Host-latism_oauth');

function cookieFrom(req: IncomingMessage, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

function formatCookie(name: string, value: string, maxAge: number, secure: boolean): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

async function createSession(email: string): Promise<string> {
  const now = Date.now();
  const token = randomBytes(32).toString('base64url');
  const mine = Object.entries(sessions)
    .filter(([, s]) => s.email === email && s.expiresAt > now)
    .sort((a, b) => b[1].lastSeenAt - a[1].lastSeenAt);
  for (const [oldHash] of mine.slice(MAX_USER_SESSIONS - 1)) delete sessions[oldHash];
  sessions[sha256(token)] = {
    email,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: now + SESSION_TTL_MS,
  };
  await saveSessions();
  return token;
}

function sessionIdentity(req: IncomingMessage): Identity | null {
  const raw = cookieFrom(req, sessionCookieName(req));
  if (!raw) return null;
  const hash = sha256(raw);
  const s = sessions[hash];
  const now = Date.now();
  if (!s || s.expiresAt <= now || !allowedEmail(s.email)) {
    if (s) {
      delete sessions[hash];
      void saveSessions();
    }
    return null;
  }
  if (now - s.lastSeenAt > SESSION_RENEW_MS) {
    s.lastSeenAt = now;
    s.expiresAt = now + SESSION_TTL_MS;
    void saveSessions();
  }
  return { email: s.email, admin: ADMIN_EMAILS.has(s.email) };
}

const pendingLogins = new Map<string, PendingLogin>();
const authBuckets = new Map<string, { count: number; resetAt: number }>();

function clientKey(req: IncomingMessage): string {
  const sock = req.socket.remoteAddress ?? '';
  const loopback = sock === '127.0.0.1' || sock === '::1' || sock === '::ffff:127.0.0.1';
  if (loopback) {
    const cf = req.headers['cf-connecting-ip'];
    if (typeof cf === 'string' && cf.trim()) return cf.trim();
    return 'loopback';
  }
  return sock || 'unknown';
}

function checkAuthRateLimit(req: IncomingMessage): void {
  const now = Date.now();
  if (authBuckets.size > 2000) {
    for (const [k, b] of authBuckets) if (b.resetAt <= now) authBuckets.delete(k);
  }
  const key = clientKey(req);
  const limit = key === 'loopback' ? 120 : 30;
  const windowMs = 5 * 60 * 1000;
  let b = authBuckets.get(key);
  if (!b || b.resetAt <= now) {
    b = { count: 0, resetAt: now + windowMs };
    authBuckets.set(key, b);
  }
  b.count += 1;
  if (b.count > limit) throw new HttpError(429, 'Too many sign-in attempts. Wait a minute and try again.');
}

const escapeHtml = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

function sendAuthErrorPage(res: Response, status: number, title: string, detail: string) {
  res
    .status(status)
    .set({
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      'Cache-Control': 'no-store',
    })
    .type('html')
    .send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} — Latism</title>
<style>
  :root { color-scheme: light dark; --bg: #edeae4; --sheet: #faf9f7; --ink: #1b1917; --muted: #65605a; --line: #dcd7ce; --accent: #2d5a45; --accent-ink: #fff; }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #141312; --sheet: #1d1b19; --ink: #ece8e1; --muted: #9c958c; --line: #302d29; --accent: #3d7a5e; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: var(--bg); color: var(--ink); font: 15px/1.55 system-ui, -apple-system, sans-serif; }
  main { max-width: 420px; width: 100%; background: var(--sheet); border: 1px solid var(--line); border-radius: 10px; padding: 28px; box-shadow: 0 12px 32px rgba(0,0,0,.08); }
  h1 { margin: 0 0 8px; font-size: 20px; }
  p { margin: 0 0 20px; color: var(--muted); }
  .actions { display: flex; gap: 10px; flex-wrap: wrap; }
  a { display: inline-flex; align-items: center; padding: 8px 14px; border-radius: 7px; text-decoration: none; font-weight: 600; font-size: 14px; border: 1px solid var(--line); color: var(--ink); }
  a.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
</style>
</head>
<body>
  <main>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(detail)}</p>
    <div class="actions">
      <a class="primary" href="/api/login">Sign in with Google</a>
      <a href="/">Back to Latism</a>
    </div>
  </main>
</body>
</html>`);
}

export function startGoogleLogin(req: Request, res: Response, siteOrigin: (r: Request) => string, nextUrl: string): void {
  checkAuthRateLimit(req);
  const now = Date.now();
  for (const [k, p] of pendingLogins) if (p.expires <= now) pendingLogins.delete(k);
  while (pendingLogins.size >= MAX_PENDING_LOGINS) {
    const oldest = pendingLogins.keys().next().value;
    if (!oldest) break;
    pendingLogins.delete(oldest);
  }
  const state = randomBytes(24).toString('base64url');
  const nonce = randomBytes(24).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  pendingLogins.set(state, {
    nonceHash: sha256(nonce),
    verifier,
    next: nextUrl,
    expires: now + LOGIN_STATE_TTL_MS,
  });
  const secure = !isLocalHost(req);
  res.append('Set-Cookie', formatCookie(oauthCookieName(req), nonce, 600, secure));
  res.set('Cache-Control', 'no-store');
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: `${siteOrigin(req)}/api/auth/google/callback`,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: sha256(verifier),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  res.redirect(`${GOOGLE_AUTH_URL}?${params}`);
}

export async function finishGoogleLogin(req: Request, res: Response, siteOrigin: (r: Request) => string): Promise<void> {
  checkAuthRateLimit(req);
  const secure = !isLocalHost(req);
  const nonce = cookieFrom(req, oauthCookieName(req));
  res.append('Set-Cookie', formatCookie(oauthCookieName(req), '', 0, secure));

  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const pending = pendingLogins.get(state);
  pendingLogins.delete(state);
  if (!pending || pending.expires <= Date.now() || !nonce || !safeEqual(sha256(nonce), pending.nonceHash)) {
    sendAuthErrorPage(res, 400, 'Sign-in expired', 'This sign-in link has already been used or timed out. Try signing in again.');
    return;
  }
  if (req.query.error) {
    res.set('Cache-Control', 'no-store').redirect(pending.next.startsWith('/api/oauth/authorize') ? '/' : pending.next);
    return;
  }
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  if (!code) {
    sendAuthErrorPage(res, 400, 'Could not sign in', 'Google did not return an authorization code.');
    return;
  }

  let accessToken: string | undefined;
  try {
    const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        code,
        code_verifier: pending.verifier,
        grant_type: 'authorization_code',
        redirect_uri: `${siteOrigin(req)}/api/auth/google/callback`,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await tokenRes.json().catch(() => ({}))) as { access_token?: string; error_description?: string };
    if (!tokenRes.ok || typeof body.access_token !== 'string') {
      console.error('[auth] Google token exchange failed:', tokenRes.status, body.error_description ?? '');
      sendAuthErrorPage(res, 502, 'Could not sign in with Google', 'Google refused the sign-in code. Try signing in again.');
      return;
    }
    accessToken = body.access_token;
  } catch (err) {
    console.error('[auth] Google token request failed:', err);
    sendAuthErrorPage(res, 502, 'Could not reach Google', 'Check the server connection and try signing in again.');
    return;
  }

  let email: string | null = null;
  let verified = false;
  try {
    const infoRes = await fetch(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    const info = (await infoRes.json().catch(() => ({}))) as { email?: unknown; email_verified?: unknown };
    if (!infoRes.ok) {
      sendAuthErrorPage(res, 502, 'Could not read Google profile', 'Google did not return your account email.');
      return;
    }
    email = normalizeEmail(info.email);
    verified = info.email_verified === true;
  } catch (err) {
    console.error('[auth] Google userinfo request failed:', err);
    sendAuthErrorPage(res, 502, 'Could not reach Google', 'Check the server connection and try signing in again.');
    return;
  }

  if (!email || !verified) {
    sendAuthErrorPage(res, 403, 'Verified email required', 'Your Google account must have a verified email address to sign in.');
    return;
  }
  if (!allowedEmail(email)) {
    sendAuthErrorPage(res, 403, 'Access restricted', `${email} is not on the allowed list for this Latism server.`);
    return;
  }

  const sessionToken = await createSession(email);
  res.append('Set-Cookie', formatCookie(sessionCookieName(req), sessionToken, SESSION_TTL_S, secure));
  res.set('Cache-Control', 'no-store').redirect(pending.next);
}

export async function finishLogout(req: Request, res: Response): Promise<void> {
  if (req.method === 'GET' && req.headers['sec-fetch-site'] === 'cross-site') {
    res.set('Cache-Control', 'no-store').redirect('/');
    return;
  }
  const raw = cookieFrom(req, sessionCookieName(req));
  if (raw) {
    const hash = sha256(raw);
    if (sessions[hash]) {
      delete sessions[hash];
      await saveSessions();
    }
  }
  res.append('Set-Cookie', formatCookie(sessionCookieName(req), '', 0, !isLocalHost(req)));
  res.set('Cache-Control', 'no-store');
  if (req.method === 'POST') res.status(204).end();
  else res.redirect('/');
}

// ------------------------------------------------------------ Cloudflare Access signing keys

let keys = new Map<string, KeyObject>();
let fetchedAt = 0;
/** Last attempt, successful or not: failures are rate-limited too, so a slow or unreachable
 * Cloudflare cannot make every request wait on a new fetch. */
let attemptedAt = 0;
let loading: Promise<void> | null = null;
const KEY_TTL_MS = 60 * 60 * 1000;
const MIN_REFETCH_MS = 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;

async function fetchKeys(): Promise<void> {
  attemptedAt = Date.now();
  const res = await fetch(ACCESS_CERTS_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Access certs: HTTP ${res.status}`);
  const body = (await res.json()) as { keys?: (JsonWebKey & { kid?: string })[] };
  const next = new Map<string, KeyObject>();
  for (const jwk of body.keys ?? []) {
    if (!jwk.kid || jwk.kty !== 'RSA') continue;
    try {
      next.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }));
    } catch {
      console.error(`[auth] Ignoring an unreadable Access key (${jwk.kid})`);
    }
  }
  if (next.size === 0) throw new Error('Access certs: no usable keys');
  keys = next;
  fetchedAt = Date.now();
}

/**
 * Returns the key for `kid`. The cached set is refreshed when it is old or the key is unknown
 * (rotation). A refresh of a still-valid set happens in the background; only an unknown key waits.
 */
async function keyFor(kid: string): Promise<KeyObject | undefined> {
  const canRetry = Date.now() - attemptedAt > MIN_REFETCH_MS;
  const stale = Date.now() - fetchedAt > KEY_TTL_MS;
  const unknown = !keys.has(kid);
  if ((stale || unknown) && (canRetry || keys.size === 0)) {
    loading ??= fetchKeys()
      .catch((err) => console.error('[auth] Could not load Cloudflare Access keys:', err))
      .finally(() => (loading = null));
  }
  if (unknown && loading) await loading;
  return keys.get(kid);
}

// ------------------------------------------------------------ Access tokens

const b64json = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

const warned = new Set<string>();
function warnOnce(message: string) {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(message);
}

/** Verifies an Access JWT and returns the signed-in email, or null. */
export async function verifyAccessToken(token: string): Promise<string | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const header = b64json(parts[0]);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') return null;
    const key = await keyFor(header.kid);
    if (!key) return null;
    const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
    if (!verify('RSA-SHA256', signed, key, Buffer.from(parts[2], 'base64url'))) return null;

    const claims = b64json(parts[1]);
    const now = Date.now() / 1000;
    const aud: unknown[] = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(ACCESS_AUD) || claims.iss !== `https://${ACCESS_TEAM_DOMAIN}`) {
      warnOnce(`[auth] Refused an Access token for aud ${JSON.stringify(claims.aud)} from ${claims.iss}: check ACCESS_AUD and ACCESS_TEAM_DOMAIN`);
      return null;
    }
    if (typeof claims.exp !== 'number' || claims.exp < now - 30) return null;
    if (typeof claims.nbf === 'number' && claims.nbf > now + 30) return null;
    if (typeof claims.email !== 'string' || !claims.email.includes('@')) return null;
    return claims.email.trim().toLowerCase();
  } catch {
    return null;
  }
}

function tokenFrom(req: IncomingMessage): string | null {
  const header = req.headers['cf-access-jwt-assertion'];
  if (typeof header === 'string' && header) return header;
  const cookie = req.headers.cookie ?? '';
  const match = /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(cookie);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null; // malformed cookie: treat as signed out, never throw
  }
}

/** Works for both Express requests and raw WebSocket upgrade requests. Null means "not signed in". */
export async function authenticate(req: IncomingMessage): Promise<Identity | null> {
  if (AUTH_MODE === 'none') return OPEN;
  const internal = internalIdentity(req);
  if (internal) return internal;
  if (AUTH_MODE === 'google') return sessionIdentity(req);
  const token = tokenFrom(req);
  const email = token ? await verifyAccessToken(token) : null;
  return email ? { email, admin: ADMIN_EMAILS.has(email) } : null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && EMAIL_RE.test(email) ? email : null;
}
