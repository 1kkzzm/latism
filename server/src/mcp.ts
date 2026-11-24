/**
 * The remote MCP server (POST /mcp, Streamable HTTP): the same tools as the stdio server in mcp/, for
 * clients that connect by URL, such as a Claude custom connector. People sign in through OAuth
 * (oauth.ts); every tool then calls this server's own API as that person, so the usual permission
 * checks apply exactly as in the browser.
 */
import type { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ApiError, registerTools } from '../../mcp/src/tools.js';
import { internalHeaders } from './auth.js';
import { HOST, PORT } from './config.js';
import { identityForToken, siteOrigin } from './oauth.js';

/** This server's own API, reached directly rather than through the tunnel. */
const API = `http://${HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : HOST}:${PORT}/api`;

async function callApi(email: string | null, method: string, route: string, body?: unknown): Promise<globalThis.Response> {
  const headers: Record<string, string> = internalHeaders(email);
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(API + route, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  if (res.ok) return res;
  const json = res.headers.get('content-type')?.includes('application/json') ?? false;
  const message = json ? ((await res.json()) as { error?: string }).error : undefined;
  throw new ApiError(message || `Latism answered HTTP ${res.status}`, res.status);
}

export async function handleMcp(req: Request, res: Response): Promise<void> {
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '')?.[1];
  const user = bearer ? identityForToken(bearer) : null;
  if (!user) {
    // Tells the client where to sign in (MCP authorization spec).
    res.set(
      'WWW-Authenticate',
      `Bearer resource_metadata="${siteOrigin(req)}/.well-known/oauth-protected-resource/mcp"` +
        (bearer ? ', error="invalid_token"' : ''),
    );
    res.status(401).json({ error: bearer ? 'invalid_token' : 'Sign in to Latism to use its MCP server' });
    return;
  }
  // Stateless: every request stands alone, so there is no stream to open (GET) or session to end (DELETE).
  if (req.method !== 'POST') {
    res.set('Allow', 'POST').status(405).json({ error: 'Use POST' });
    return;
  }
  const server = new McpServer({ name: 'latism', version: '0.2.0' });
  registerTools(server, { site: siteOrigin(req), call: (method, route, body) => callApi(user.email, method, route, body) });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
