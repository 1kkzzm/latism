#!/usr/bin/env node
/**
 * MCP server (stdio) that lets an AI agent on your computer read and edit Latism projects and vaults
 * on the server directly, with your own permissions.
 *
 * Sign-in: the site puts Cloudflare Access in front of /api. After `cloudflared access login <url>/api`
 * once, `cloudflared access token` hands out the stored token, which is sent as the `cf-access-token`
 * header; Cloudflare then passes the signed-in email on to Latism. A server on this computer with
 * sign-in off needs no token.
 */
import { execFile } from 'node:child_process';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ApiError, registerTools } from './tools.js';

const BASE = (process.env.LATISM_URL || 'https://latism.1kkzzm.com').replace(/\/+$/, '');
const API = `${BASE}/api`;
const LOCAL = /^(localhost|127(\.\d+){3}|\[::1\])$/i.test(new URL(BASE).hostname);

const LOGIN = LOCAL
  ? `${BASE} asks for sign-in. Use the HTTP MCP connector (${BASE}/mcp) via "Connect AI" in Latism, or run a local server with sign-in off.`
  : `Not signed in to Latism. Recommended: connect your AI client directly to ${BASE}/mcp with OAuth ("Connect AI" in Latism).\n` +
    `If this server uses Cloudflare Access instead, run:\n` +
    `  cloudflared access login ${API}`;


// ------------------------------------------------------------ HTTP

/** undefined: not looked up yet. */
let token: string | null | undefined;

/** The stored Cloudflare Access token for the API, or null. Never logged or returned to the agent. */
async function accessToken(refresh: boolean): Promise<string | null> {
  if (LOCAL) return null;
  if (token !== undefined && !refresh) return token;
  token = null; // cloudflared missing, or no stored token for this app
  // Right after installing, apps started earlier do not have cloudflared on their PATH yet.
  const candidates = ['cloudflared'];
  if (process.platform === 'win32') {
    candidates.push(
      `${process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'}\\cloudflared\\cloudflared.exe`,
      `${process.env.ProgramFiles ?? 'C:\\Program Files'}\\cloudflared\\cloudflared.exe`,
    );
  }
  for (const exe of candidates) {
    try {
      const { stdout } = await promisify(execFile)(exe, ['access', 'token', `-app=${API}`], {
        timeout: 15_000,
        windowsHide: true,
      });
      const value = stdout.trim();
      token = /^[\w-]+\.[\w-]+\.[\w-]+$/.test(value) ? value : null;
      break;
    } catch {
      /* not here: try the next place */
    }
  }
  return token;
}

async function call(method: string, route: string, body?: unknown): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const auth = await accessToken(attempt > 0);
    const headers: Record<string, string> = {};
    if (auth) headers['cf-access-token'] = auth;
    const form = body instanceof FormData;
    if (body !== undefined && !form) headers['content-type'] = 'application/json';
    let res: Response;
    try {
      res = await fetch(API + route, {
        method,
        headers,
        body: body === undefined ? undefined : form ? body : JSON.stringify(body),
        redirect: 'manual', // Cloudflare answers a missing or expired token with a redirect to its sign-in page
      });
    } catch (err) {
      const cause = (err as { cause?: { message?: string } }).cause?.message ?? (err as Error).message;
      throw new ApiError(`Cannot reach Latism at ${BASE}: ${cause}`);
    }
    const json = res.headers.get('content-type')?.includes('application/json') ?? false;
    const signedOut = (res.status >= 300 && res.status < 400) || res.status === 401 || (res.status === 403 && !json);
    if (!signedOut) {
      if (res.ok) return res;
      const message = json ? ((await res.json()) as { error?: string }).error : undefined;
      throw new ApiError(message || `Latism answered HTTP ${res.status}`, res.status);
    }
    // The cached token may have just expired: ask cloudflared once more before giving up.
    if (LOCAL || attempt > 0) throw new ApiError(LOGIN, res.status);
  }
}

const local = (p: string) => path.resolve(p.replace(/^~(?=[\\/]|$)/, os.homedir()));

/** Saves a download: into the folder when `target` is one (or ends with a slash), otherwise as that file. */
async function writeLocalFile(target: string, name: string, data: Uint8Array): Promise<string> {
  let file = local(target);
  const isDir = /[\\/]$/.test(target) || (await stat(file).catch(() => null))?.isDirectory();
  if (isDir) file = path.join(file, name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, data);
  return file;
}

const server = new McpServer({ name: 'latism', version: '0.2.0' });
registerTools(server, { call, site: BASE, readLocalFile: (p) => readFile(local(p)), writeLocalFile });
await server.connect(new StdioServerTransport());
