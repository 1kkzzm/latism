import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(here, '../..');

// Optional .env file at the repository root (variables already set in the environment win).
try {
  process.loadEnvFile(path.join(ROOT, '.env'));
} catch {
  /* no .env file */
}

export const DATA_DIR = path.resolve(process.env.DATA_DIR ?? path.join(ROOT, 'data'));
export const PROJECTS_DIR = path.join(DATA_DIR, 'projects');
export const TEMPLATES_DIR = path.join(ROOT, 'server', 'templates');
export const CLIENT_DIST = path.join(ROOT, 'client', 'dist');

export const PORT = Number(process.env.PORT ?? 3001);
export const HOST = process.env.HOST ?? '0.0.0.0';
export const COMPILE_TIMEOUT_MS = Number(process.env.COMPILE_TIMEOUT_MS ?? 180_000);
/** Max size of a single uploaded file. */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/**
 * Direct Google OAuth 2.0 sign-in. When GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set,
 * Latism signs people in with Google directly and issues its own HttpOnly session cookie
 * (taking precedence over Cloudflare Access).
 */
export const GOOGLE_CLIENT_ID = (process.env.GOOGLE_CLIENT_ID ?? '').trim();
export const GOOGLE_CLIENT_SECRET = (process.env.GOOGLE_CLIENT_SECRET ?? '').trim();
/** Overridden only in tests. */
export const GOOGLE_AUTH_URL = process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
export const GOOGLE_USERINFO_URL = process.env.GOOGLE_USERINFO_URL || 'https://openidconnect.googleapis.com/v1/userinfo';
/** Optional sign-in allowlist (comma-separated emails or domains). Empty allows any verified Google account. */
export const ALLOWED_EMAILS = new Set(
  (process.env.ALLOWED_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),
);
export const ALLOWED_DOMAINS = new Set(
  (process.env.ALLOWED_DOMAINS ?? '').split(',').map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean),
);

/**
 * Cloudflare Access sign-in (optional alternative). When set without Google OAuth credentials,
 * every request must carry a valid Access token. When both Google OAuth and Access are unset,
 * the app is open to anyone who can reach it (LAN use).
 */
export const ACCESS_TEAM_DOMAIN = (process.env.ACCESS_TEAM_DOMAIN ?? '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
export const ACCESS_AUD = process.env.ACCESS_AUD ?? '';
/** Where the Access signing keys are published. Only overridden in tests. */
export const ACCESS_CERTS_URL = process.env.ACCESS_CERTS_URL || `https://${ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`;
/**
 * Where TeX runs: "auto" (Docker sandbox when Docker and the image are available, else the local TeX),
 * "docker" (sandbox only; compiling fails while it is unavailable), or "off" (always the local TeX).
 */
const sandbox = (process.env.TEX_SANDBOX ?? 'auto').toLowerCase();
export const TEX_SANDBOX: 'auto' | 'docker' | 'off' = sandbox === 'docker' || sandbox === 'off' ? sandbox : 'auto';
export const TEX_IMAGE = process.env.TEX_IMAGE || 'texlive/texlive:latest';
/** Host fonts made visible (read-only) inside the sandbox, e.g. Times New Roman. Empty to disable. */
export const TEX_HOST_FONTS =
  process.env.TEX_HOST_FONTS ?? (process.platform === 'win32' ? 'C:\\Windows\\Fonts' : '');
const defaultConcurrency = Math.max(
  1,
  typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length,
);
const parsedMaxConcurrent = Number.parseInt(process.env.TEX_MAX_CONCURRENT ?? '', 10);
/** Maximum concurrent TeX compiles across all projects on the server. */
export const TEX_MAX_CONCURRENT =
  Number.isFinite(parsedMaxConcurrent) && parsedMaxConcurrent > 0 ? parsedMaxConcurrent : defaultConcurrency;

/** Computes a safe per-container memory limit leaving at least 25% (min 1 GB) for the host & Node. */
export function defaultTexMemory(totalBytes: number, maxConcurrent: number): string {
  const totalMb = Math.floor(totalBytes / (1024 * 1024));
  const reserveMb = Math.max(1024, Math.floor(totalMb * 0.25));
  const usableMb = Math.max(512, totalMb - reserveMb);
  const perJobMb = Math.floor(usableMb / Math.max(1, maxConcurrent));
  const rounded = Math.floor(perJobMb / 128) * 128;
  const clamped = Math.min(2048, Math.max(512, rounded));
  return clamped % 1024 === 0 ? `${clamped / 1024}g` : `${clamped}m`;
}

/** A project's container is removed after this many minutes without a compile. */
export const TEX_IDLE_MINUTES = Number(process.env.TEX_IDLE_MINUTES ?? 20);
export const TEX_MEMORY = process.env.TEX_MEMORY || defaultTexMemory(os.totalmem(), TEX_MAX_CONCURRENT);
export const TEX_CPUS = process.env.TEX_CPUS || '1';

/** Emails that can see and manage every project (comma separated). */
export const ADMIN_EMAILS = new Set(
  (process.env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),
);

/**
 * AI assistant: the omp command (https://github.com/can1357/oh-my-pi), "off" to disable. The model
 * answers with omp's own login (`omp login`) or a provider key in the environment (GEMINI_API_KEY...).
 */
export const AI_AGENT = (process.env.AI_AGENT ?? 'omp').trim();
/** Model to use, e.g. gemini-flash-latest (any name omp accepts with --model). Empty: omp's default. */
export const AI_MODEL = process.env.AI_MODEL ?? '';
/** Thinking level passed to omp (off, minimal, low, medium, high). Empty: omp's default. */
export const AI_THINKING = process.env.AI_THINKING ?? 'low';
export const AI_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS ?? 300_000);

// GitHub sync (github.ts): a GitHub OAuth App's client ID and secret. Without them the feature is off.
export const GITHUB_CLIENT_ID = process.env.GITHUB_CLIENT_ID ?? '';
export const GITHUB_CLIENT_SECRET = process.env.GITHUB_CLIENT_SECRET ?? '';
/** For tests against a stand-in: the website (OAuth), the REST API and where git remotes live. */
export const GITHUB_WEB = (process.env.GITHUB_WEB || 'https://github.com').replace(/\/+$/, '');
export const GITHUB_API = (process.env.GITHUB_API || 'https://api.github.com').replace(/\/+$/, '');
export const GITHUB_GIT = (process.env.GITHUB_GIT || 'https://github.com').replace(/\/+$/, '');
/** Repositories larger than this (as GitHub reports them) are not imported. */
export const GITHUB_MAX_REPO_MB = Number(process.env.GITHUB_MAX_REPO_MB ?? 200);
