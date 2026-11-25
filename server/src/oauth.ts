/**
 * OAuth 2.1 for the remote MCP server, so Claude (a "custom connector") and other MCP clients can
 * connect to Latism with a URL and a sign-in, as the MCP authorization spec describes.
 *
 * - Clients register themselves (dynamic client registration) and use PKCE (S256); there are no
 *   client secrets.
 * - The authorize page lives under /api, so Cloudflare Access signs the person in with Google first;
 *   they then allow the client on a consent page. Everything else (/oauth/token, /oauth/register,
 *   the metadata and /mcp itself) is outside Access, because the client calls it from its own server.
 * - Access tokens last an hour, refresh tokens 60 days and change on every use. Only hashes of tokens
 *   are stored (data/oauth.json); codes live in memory for a minute and work once.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Request } from 'express';
import { ADMIN_EMAILS, DATA_DIR } from './config.js';
import { allowedEmail, type Identity } from './auth.js';

const ACCESS_TTL_S = 60 * 60;
const REFRESH_TTL_S = 60 * 24 * 60 * 60;
const CODE_TTL_MS = 60_000;
const MAX_CLIENTS = 1000;
/** Clients that never got a token are forgotten after a day, others 60 days after their last use. */
const UNUSED_CLIENT_MS = 24 * 60 * 60 * 1000;
const IDLE_CLIENT_MS = 60 * 24 * 60 * 60 * 1000;

interface Client {
  name: string;
  redirectUris: string[];
  createdAt: number;
  usedAt: number | null;
}
interface Grant {
  kind: 'access' | 'refresh';
  email: string | null;
  client: string;
  /** Unix ms. */
  expires: number;
}
interface Store {
  clients: Record<string, Client>;
  tokens: Record<string, Grant>;
}
interface Code {
  client: string;
  redirectUri: string;
  challenge: string;
  email: string | null;
  expires: number;
}

export class OAuthError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
  }
}

// ------------------------------------------------------------ storage

const FILE = path.join(DATA_DIR, 'oauth.json');
const store: Store = load();
const codes = new Map<string, Code>();
let saving: Promise<void> = Promise.resolve();

function load(): Store {
  try {
    if (existsSync(FILE)) {
      const s = JSON.parse(readFileSync(FILE, 'utf8')) as Store;
      return { clients: s.clients ?? {}, tokens: s.tokens ?? {} };
    }
  } catch (err) {
    console.error('[oauth] Could not read oauth.json, starting empty:', err);
  }
  return { clients: {}, tokens: {} };
}

/** Drops what has expired, then writes the store atomically (one write at a time). */
function save(): Promise<void> {
  const now = Date.now();
  for (const [hash, g] of Object.entries(store.tokens)) if (g.expires < now) delete store.tokens[hash];
  for (const [id, c] of Object.entries(store.clients)) {
    const idle = c.usedAt === null ? now - c.createdAt > UNUSED_CLIENT_MS : now - c.usedAt > IDLE_CLIENT_MS;
    if (idle && !Object.values(store.tokens).some((g) => g.client === id)) delete store.clients[id];
  }
  const data = JSON.stringify(store);
  saving = saving.then(async () => {
    try {
      await fs.mkdir(DATA_DIR, { recursive: true });
      const tmp = `${FILE}.${process.pid}.tmp`;
      await fs.writeFile(tmp, data, { mode: 0o600 });
      await fs.rename(tmp, FILE);
    } catch (err) {
      console.error('[oauth] Could not save oauth.json:', err);
    }
  });
  return saving;
}

/**
 * The app's name as people should read it. Clients often add the server's own name, as in
 * "Claude Code (latism)": that part says nothing here, so it goes.
 */
const appName = (name: string) => name.replace(/\s*[([]\s*latism\s*[)\]]\s*$/i, '').trim() || name;

const random = (bytes = 32) => randomBytes(bytes).toString('base64url');
const sha256 = (s: string) => createHash('sha256').update(s).digest('base64url');

// ------------------------------------------------------------ addresses

/** The site's address as the request reached it (behind the tunnel: https://<host>). */
export function siteOrigin(req: Request): string {
  const host = /^[a-z0-9.-]+(:\d+)?$/i.test(req.get('host') ?? '') ? req.get('host')! : 'localhost';
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  return `${local ? 'http' : 'https'}://${host}`;
}

export const mcpResource = (req: Request) => `${siteOrigin(req)}/mcp`;

export function protectedResourceMetadata(req: Request) {
  const origin = siteOrigin(req);
  return {
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    bearer_methods_supported: ['header'],
    resource_name: 'Latism',
  };
}

export function authorizationServerMetadata(req: Request) {
  const origin = siteOrigin(req);
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/api/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  };
}

// ------------------------------------------------------------ registration

/** https anywhere, or http only back to this computer (desktop and command-line clients). */
function validRedirect(uri: unknown): uri is string {
  if (typeof uri !== 'string' || uri.length > 2000) return false;
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
  } catch {
    return false;
  }
}

export async function registerClient(body: unknown) {
  const b = (body ?? {}) as Record<string, unknown>;
  const uris = b.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10 || !uris.every(validRedirect)) {
    throw new OAuthError('invalid_redirect_uri', 'redirect_uris must list https addresses (or http on localhost)');
  }
  if (b.token_endpoint_auth_method !== undefined && b.token_endpoint_auth_method !== 'none') {
    throw new OAuthError('invalid_client_metadata', 'Only public clients (token_endpoint_auth_method "none") are supported');
  }
  if (Object.keys(store.clients).length >= MAX_CLIENTS) await save();
  if (Object.keys(store.clients).length >= MAX_CLIENTS) {
    // Evict the oldest unauthenticated registration that has never completed a token exchange.
    const usedClients = new Set(Object.values(store.tokens).map((g) => g.client));
    const evictable = Object.entries(store.clients)
      .filter(([cid, c]) => c.usedAt === null && !usedClients.has(cid))
      .sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
    if (evictable) delete store.clients[evictable[0]];
  }
  if (Object.keys(store.clients).length >= MAX_CLIENTS) {
    throw new OAuthError('temporarily_unavailable', 'Too many registered clients, try again later', 503);
  }
  const name = typeof b.client_name === 'string' && b.client_name.trim() ? b.client_name.trim().slice(0, 80) : 'An MCP client';
  const id = random(16);
  const now = Date.now();
  store.clients[id] = { name, redirectUris: uris as string[], createdAt: now, usedAt: null };
  await save();
  return {
    client_id: id,
    client_id_issued_at: Math.floor(now / 1000),
    client_name: name,
    redirect_uris: uris,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  };
}

// ------------------------------------------------------------ authorization

export interface AuthorizeRequest {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string | null;
  challenge: string;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * Checks an authorization request. Errors about the client or its redirect address are shown on the
 * page (never redirected to an address we cannot trust); the rest go back to the client.
 */
export function checkAuthorize(q: Record<string, unknown>, req: Request): AuthorizeRequest {
  const clientId = str(q.client_id);
  const client = store.clients[clientId];
  if (!client) throw new OAuthError('invalid_client', 'This app is not registered with Latism. Add the connector again.');
  const redirectUri = str(q.redirect_uri) || (client.redirectUris.length === 1 ? client.redirectUris[0] : '');
  if (!client.redirectUris.includes(redirectUri)) {
    throw new OAuthError('invalid_request', 'The return address does not match the one this app registered.');
  }
  const back = (code: string, message: string) => Object.assign(new OAuthError(code, message), { redirectUri, state: str(q.state) || null });
  if (str(q.response_type) !== 'code') throw back('unsupported_response_type', 'Only response_type=code is supported');
  const challenge = str(q.code_challenge);
  if (str(q.code_challenge_method) !== 'S256' || !/^[\w-]{43,128}$/.test(challenge)) {
    throw back('invalid_request', 'PKCE with code_challenge_method=S256 is required');
  }
  const resource = str(q.resource);
  if (resource && resource.replace(/\/+$/, '') !== mcpResource(req) && resource.replace(/\/+$/, '') !== siteOrigin(req)) {
    throw back('invalid_target', 'Unknown resource');
  }
  return { clientId, clientName: appName(client.name), redirectUri, state: str(q.state) || null, challenge };
}

/** After the person allowed it: a one-time code for the client to exchange. */
export function issueCode(a: AuthorizeRequest, user: Identity): string {
  const now = Date.now();
  for (const [c, v] of codes) if (v.expires < now) codes.delete(c);
  const code = random();
  codes.set(code, { client: a.clientId, redirectUri: a.redirectUri, challenge: a.challenge, email: user.email, expires: now + CODE_TTL_MS });
  return code;
}

export function redirectWith(uri: string, params: Record<string, string | null>): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== null) u.searchParams.set(k, v);
  return u.toString();
}

// ------------------------------------------------------------ tokens

async function issueTokens(client: string, email: string | null) {
  const now = Date.now();
  const access = random();
  const refresh = random();
  store.tokens[sha256(access)] = { kind: 'access', email, client, expires: now + ACCESS_TTL_S * 1000 };
  store.tokens[sha256(refresh)] = { kind: 'refresh', email, client, expires: now + REFRESH_TTL_S * 1000 };
  const c = store.clients[client];
  if (c) c.usedAt = now;
  await save();
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_S, refresh_token: refresh };
}

export async function exchangeToken(body: Record<string, unknown>) {
  const grant = str(body.grant_type);
  const clientId = str(body.client_id);
  if (grant === 'authorization_code') {
    const code = codes.get(str(body.code));
    codes.delete(str(body.code)); // one use, even when the rest is wrong
    if (!code || code.expires < Date.now()) throw new OAuthError('invalid_grant', 'The code is invalid or has expired');
    if (clientId && clientId !== code.client) throw new OAuthError('invalid_grant', 'The code was issued to another client');
    if (str(body.redirect_uri) && str(body.redirect_uri) !== code.redirectUri) {
      throw new OAuthError('invalid_grant', 'redirect_uri does not match');
    }
    if (sha256(str(body.code_verifier)) !== code.challenge) throw new OAuthError('invalid_grant', 'PKCE verification failed');
    if (!store.clients[code.client]) throw new OAuthError('invalid_client', 'Unknown client', 401);
    return issueTokens(code.client, code.email);
  }
  if (grant === 'refresh_token') {
    const hash = sha256(str(body.refresh_token));
    const g = store.tokens[hash];
    if (!g || g.kind !== 'refresh' || g.expires < Date.now()) throw new OAuthError('invalid_grant', 'The refresh token is invalid or has expired');
    if (g.email !== null && !allowedEmail(g.email)) {
      delete store.tokens[hash];
      await save();
      throw new OAuthError('invalid_grant', 'Access is not allowed for this email');
    }
    if (clientId && clientId !== g.client) throw new OAuthError('invalid_grant', 'The refresh token was issued to another client');
    delete store.tokens[hash]; // refresh tokens change on every use
    return issueTokens(g.client, g.email);
  }
  throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
}

/**
 * The person and app behind a bearer token for /mcp, or null. Admin rights come from the current
 * settings.
 */
export function identityForToken(token: string): { user: Identity; clientId: string; clientName: string } | null {
  const g = store.tokens[sha256(token)];
  if (!g || g.kind !== 'access' || g.expires < Date.now()) return null;
  if (g.email !== null && !allowedEmail(g.email)) return null;
  return {
    user: { email: g.email, admin: g.email === null ? true : ADMIN_EMAILS.has(g.email) },
    clientId: g.client,
    clientName: appName(store.clients[g.client]?.name ?? 'An MCP client'),
  };
}

// ------------------------------------------------------------ connected apps

export interface ConnectedApp {
  /** The app's name, which is also how it is disconnected: signing in again makes a new client. */
  id: string;
  name: string;
  /** Unix ms of the last sign-in or token refresh. */
  lastUsed: number | null;
}

/** The apps someone has allowed and that still hold a token for them, one entry per app name. */
export function appsFor(email: string | null): ConnectedApp[] {
  const now = Date.now();
  const apps = new Map<string, ConnectedApp>();
  for (const g of Object.values(store.tokens)) {
    if (g.email !== email || g.expires <= now) continue;
    const name = appName(store.clients[g.client]?.name ?? 'An MCP client');
    const used = store.clients[g.client]?.usedAt ?? null;
    const app = apps.get(name);
    if (!app) apps.set(name, { id: name, name, lastUsed: used });
    else if ((used ?? 0) > (app.lastUsed ?? 0)) app.lastUsed = used;
  }
  return [...apps.values()].sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0));
}

/** Takes back an app's access: every token it holds for this person stops working at once. */
export async function disconnectApp(email: string | null, name: string): Promise<boolean> {
  let removed = false;
  for (const [hash, g] of Object.entries(store.tokens)) {
    if (g.email === email && appName(store.clients[g.client]?.name ?? 'An MCP client') === name) {
      delete store.tokens[hash];
      removed = true;
    }
  }
  if (removed) await save();
  return removed;
}

// ------------------------------------------------------------ consent page

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** The page that asks the signed-in person to allow (or not) the client. */
export function consentPage(a: AuthorizeRequest, user: Identity): string {
  const who = user.email ? esc(user.email) : 'this server';
  const host = esc(new URL(a.redirectUri).host);
  const hidden = (name: string, value: string | null) =>
    value === null ? '' : `<input type="hidden" name="${name}" value="${esc(value)}">`;
  return page(
    'Allow access',
    `<h1>Allow ${esc(a.clientName)} to use Latism?</h1>
    <p>It will be able to list, read, edit, rename and delete files, and compile, in the projects and vaults
    ${who} can open, with the same permissions.</p>
    <p class="note">Signed in as ${who}. After this you return to ${host}.</p>
    <form method="post" action="/api/oauth/authorize">
      ${hidden('client_id', a.clientId)}${hidden('redirect_uri', a.redirectUri)}${hidden('state', a.state)}
      ${hidden('code_challenge', a.challenge)}${hidden('code_challenge_method', 'S256')}${hidden('response_type', 'code')}
      <button class="primary" name="decision" value="allow" autofocus>Allow</button>
      <button name="decision" value="deny">Cancel</button>
    </form>`,
  );
}

export function errorPage(message: string): string {
  return page('Cannot connect', `<h1>Cannot connect</h1><p>${esc(message)}</p>`);
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} – Latism</title>
<style>
  @font-face { font-family: LM; src: url(/fonts/latin-modern-roman-400.otf); font-display: swap; }
  @font-face { font-family: LMCaps; src: url(/fonts/latin-modern-roman-caps-400.otf); font-display: swap; }
  @font-face { font-family: Sans; font-weight: 400; src: url(/fonts/source-sans-3-400-latin.woff2) format('woff2'); font-display: swap; }
  @font-face { font-family: Sans; font-weight: 600; src: url(/fonts/source-sans-3-600-latin.woff2) format('woff2'); font-display: swap; }
  :root {
    --ground: #e6e7e2; --sheet: #ffffff; --edge: #d2d3ce; --ink: #16181d; --ink-2: #565a62;
    --btn-bg: linear-gradient(180deg, #ffffff 0%, #fafaf8 100%); --btn-border: #c4c6c0;
    --primary-bg: linear-gradient(180deg, #3557c2 0%, #2a47a6 100%); --primary-hover: linear-gradient(180deg, #2d4db3 0%, #233d94 100%);
    --primary-border: #243e94; --primary-text: #ffffff; --focus: #2f4fb3;
    color-scheme: light dark;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --ground: #0f1115; --sheet: #15181d; --edge: #272b33; --ink: #e4e6ea; --ink-2: #a7acb5;
      --btn-bg: linear-gradient(180deg, #1c2027 0%, #161a20 100%); --btn-border: #363b45;
      --primary-bg: linear-gradient(180deg, #a2b4ff 0%, #879dff 100%); --primary-hover: linear-gradient(180deg, #b2c1ff 0%, #98abff 100%);
      --primary-border: #879dff; --primary-text: #0f1115; --focus: #93a8ff;
    }
  }
  body { margin: 0; min-height: 100vh; display: flex; justify-content: center; align-items: flex-start; padding: 48px 16px; box-sizing: border-box; background: var(--ground); color: var(--ink); font: 16px/1.55 Sans, system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
  main { width: min(100%, 540px); background: var(--sheet); box-shadow: 0 0 0 1px var(--edge); border-radius: 5px; padding: 40px 48px 36px; box-sizing: border-box; }
  header { padding-bottom: 6px; border-bottom: 1px solid var(--ink); font: 16px LMCaps, serif; letter-spacing: .04em; text-transform: lowercase; }
  h1 { margin: 36px 0 14px; font: 400 22px/1.25 LM, serif; text-wrap: balance; }
  p { margin: 0 0 12px; font-size: 14px; text-wrap: pretty; }
  .note { color: var(--ink-2); font-size: 12px; }
  form { display: flex; gap: 10px; margin-top: 28px; }
  button { height: 36px; padding: 0 18px; border: 1px solid var(--btn-border); border-radius: 5px; background: var(--btn-bg); color: var(--ink); font: 600 14px/1 Sans, system-ui, sans-serif; box-shadow: inset 0 1px 0 rgba(255,255,255,0.12), 0 1px 2px rgba(0,0,0,0.06); cursor: pointer; transition: transform .08s, filter .14s, border-color .14s; }
  button:hover { filter: brightness(0.98); }
  button:active { transform: translateY(0.5px); }
  button.primary { background: var(--primary-bg); border-color: var(--primary-border); color: var(--primary-text); box-shadow: inset 0 1px 0 rgba(255,255,255,0.22), 0 1px 2px rgba(16,24,48,0.2); }
  button.primary:hover { background: var(--primary-hover); filter: none; }
  button:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  @media (max-width: 520px) { body { padding: 12px 8px; } main { padding: 28px 22px; } form { flex-direction: column; } button { height: 40px; } }
</style></head>
<body><main><header>Latism</header>${body}</main></body></html>`;
}
