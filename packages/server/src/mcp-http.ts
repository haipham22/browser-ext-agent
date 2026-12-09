import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';

export type HttpHandler = (req: IncomingMessage, res: ServerResponse) => void;

export const MCP_HTTP_PATH = '/mcp';
const MAX_BODY_BYTES = 1_000_000;

function rpcError(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}

function bearerOk(header: string | undefined, token: string): boolean {
  const m = /^Bearer\s+(.+)$/i.exec(header ?? '');
  if (!m) return false;
  const got = Buffer.from(m[1]!.trim());
  const want = Buffer.from(token);
  return got.length === want.length && timingSafeEqual(got, want);
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(e as Error);
      }
    });
    req.on('error', reject);
  });
}

/**
 * MCP over streamable HTTP (D31): one McpServer + transport per session, all
 * sharing the same extension bridge. Auth = Bearer <EXT_TOKEN>; any request
 * carrying an Origin header is refused (a web page must never reach /mcp —
 * CLI MCP clients never send Origin).
 */
export interface McpHttpOptions {
  token?: string;
  makeServer: () => McpServer;
  /** agent session opened/closed — for the server log */
  onSession?: (event: 'open' | 'close', info: { id: string; remote?: string }) => void;
}

export function createMcpHttpHandler(opts: McpHttpOptions): HttpHandler {
  const sessions = new Map<string, StreamableHTTPServerTransport>();

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname !== MCP_HTTP_PATH) return rpcError(res, 404, 'not found');
    if (req.headers.origin) return rpcError(res, 403, 'cross-origin requests are not allowed');
    if (opts.token && !bearerOk(req.headers.authorization, opts.token)) {
      return rpcError(res, 401, 'missing or invalid bearer token', { 'www-authenticate': 'Bearer' });
    }

    const sid = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(sid) ? sid[0] : sid;

    if (req.method === 'POST') {
      let body: unknown;
      try {
        body = await readJson(req);
      } catch {
        return rpcError(res, 400, 'invalid JSON body');
      }
      if (sessionId) {
        const t = sessions.get(sessionId);
        if (!t) return rpcError(res, 404, 'unknown session');
        return t.handleRequest(req, res, body);
      }
      if (!isInitializeRequest(body)) return rpcError(res, 400, 'no session: send initialize first');
      const t: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: randomUUID,
        onsessioninitialized: (id) => {
          sessions.set(id, t);
          opts.onSession?.('open', { id, remote: req.socket.remoteAddress });
        },
      });
      t.onclose = () => {
        if (!t.sessionId) return;
        sessions.delete(t.sessionId);
        opts.onSession?.('close', { id: t.sessionId });
      };
      await opts.makeServer().connect(t);
      return t.handleRequest(req, res, body);
    }

    if (req.method === 'GET' || req.method === 'DELETE') {
      if (!sessionId) return rpcError(res, 400, 'missing mcp-session-id');
      const t = sessions.get(sessionId);
      if (!t) return rpcError(res, 404, 'unknown session');
      return t.handleRequest(req, res);
    }

    res.writeHead(405, { allow: 'GET, POST, DELETE' }).end();
  }

  return (req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) rpcError(res, 500, 'internal error');
      else res.end();
    });
  };
}
