/**
 * Identity from Cloudflare Access.
 *
 * Access sits in front of the tunnel and signs every request it lets through with a JWT
 * (header `Cf-Access-Jwt-Assertion`, cookie `CF_Authorization`). We verify that signature
 * against the team's public keys instead of trusting the plain email header, so a request
 * that reaches the server some other way (LAN, a misconfigured tunnel) cannot pretend to be
 * someone else.
 */
import { createPublicKey, randomBytes, timingSafeEqual, verify, type KeyObject } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { ACCESS_AUD, ACCESS_CERTS_URL, ACCESS_TEAM_DOMAIN, ADMIN_EMAILS } from './config.js';
import type { ProjectMeta } from './projects.js';

export type AuthMode = 'access' | 'none';
export const AUTH_MODE: AuthMode = ACCESS_TEAM_DOMAIN && ACCESS_AUD ? 'access' : 'none';

export interface Identity {
  /** Signed-in email; null when sign-in is not configured. */
  email: string | null;
  admin: boolean;
}

/** Without Access everyone is treated as an administrator: the original single-team behaviour. */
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
  if (user.email && meta.members?.includes(user.email)) return 'editor';
  if (user.email && meta.viewers?.includes(user.email)) return 'viewer';
  return null;
}

/** Viewers can read everything but change nothing (files, settings, builds). */
export const canEdit = (role: Role | null) => role !== null && role !== 'viewer';

/** Owners and admins can delete a project and change who it is shared with. */
export const canManage = (role: Role | null) => role === 'owner' || role === 'admin';

// ------------------------------------------------------------ signing keys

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

// ------------------------------------------------------------ tokens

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
      // Signed by our team but meant for something else: almost always a settings mistake.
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
