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
  if (!header || !/^Bearer\s/i.test(header)) return false;
  const got = Buffer.from(header.slice(7).trim());
  if (got.length === 0) return false;
  const want = Buffer.from(token);
  return got.length === want.length && timingSafeEqual(got, want);
}

class BodyTooLargeError extends Error {}

function extractRequestIds(body: unknown): Array<string | number> {
  const items = Array.isArray(body) ? body : [body];
  const ids: Array<string | number> = [];
  for (const item of items) {
    if (item && typeof item === 'object' && 'id' in item) {
      const id = (item as { id?: unknown }).id;
      if (typeof id === 'string' || typeof id === 'number') ids.push(id);
    }
  }
  return ids;
}

function wireAbortCancel(res: ServerResponse, t: StreamableHTTPServerTransport, body: unknown): void {
  const reqIds = extractRequestIds(body);
  if (reqIds.length === 0) return;
  // client dropped HTTP mid-call -> synthesize MCP cancellation so extra.signal aborts WS waits & scenarios
  res.once('close', () => {
    if (res.writableEnded) return;
    for (const requestId of reqIds) {
      t.onmessage?.({
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { requestId, reason: 'HTTP client disconnected' },
      });
    }
  });
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (c: Buffer) => {
      if (tooLarge) return;
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        req.pause();
        reject(new BodyTooLargeError('body too large'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
    req.on('error', (e) => {
      if (!tooLarge) reject(e);
    });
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
  /** a session with no request for this long is closed (B5); default 30 min */
  idleMs?: number;
  /** open sessions cap — an initialize beyond it gets 503 (B5); default 32 */
  maxSessions?: number;
  now?: () => number;
  makeServer: () => McpServer;
  /** agent session opened/closed — for the server log */
  onSession?: (event: 'open' | 'close', info: { id: string; remote?: string }) => void;
}

export const DEFAULT_IDLE_MS = 30 * 60_000;
export const DEFAULT_MAX_SESSIONS = 32;
/** at the cap, a session quiet this long gives its slot to a new one (dogfood r4) */
export const EVICT_IDLE_MS = 60_000;

export function createMcpHttpHandler(opts: McpHttpOptions): HttpHandler {
  const idleMs = opts.idleMs ?? DEFAULT_IDLE_MS;
  const maxSessions = opts.maxSessions ?? DEFAULT_MAX_SESSIONS;
  const now = opts.now ?? Date.now;
  // B5: sessions used to live forever — a client that never sent DELETE leaked one McpServer each
  // active = requests still open (an SSE stream counts) — such a session is never idle
  const sessions = new Map<string, { t: StreamableHTTPServerTransport; last: number; active: number }>();

  function sweep(): void {
    const cutoff = now() - idleMs;
    for (const [id, s] of sessions) {
      if (s.active > 0 || s.last >= cutoff) continue;
      sessions.delete(id);
      // close() fires onclose, which logs the session as closed
      void s.t.close().catch(() => {});
    }
  }
  // lazy sweep on every request + a slow timer for an idle server; unref'd so it never holds the process
  setInterval(sweep, Math.min(idleMs, 60_000)).unref();

  /**
   * The MCP SDK's Client.close() sends no DELETE, so 32 finished agents held every slot for the 30 min idle
   * expiry: at the cap, the least recently used session quiet for EVICT_IDLE_MS is closed instead of a 503.
   */
  function evictOne(): boolean {
    let oldest: [string, { t: StreamableHTTPServerTransport; last: number }] | undefined;
    for (const entry of sessions) {
      const s = entry[1];
      if (s.active > 0 || now() - s.last < EVICT_IDLE_MS) continue;
      if (!oldest || s.last < oldest[1].last) oldest = entry;
    }
    if (!oldest) return false;
    sessions.delete(oldest[0]);
    void oldest[1].t.close().catch(() => {});
    return true;
  }

  /** Looks the session up and marks it busy until this response ends. */
  function session(id: string, res: ServerResponse): StreamableHTTPServerTransport | undefined {
    const s = sessions.get(id);
    if (!s) return undefined;
    s.active++;
    s.last = now();
    res.once('close', () => {
      s.active--;
      s.last = now();
    });
    return s.t;
  }

  async function handlePost(req: IncomingMessage, res: ServerResponse, sessionId: string | undefined): Promise<void> {
    let body: unknown;
    try {
      body = await readJson(req);
    } catch (e) {
      if (e instanceof BodyTooLargeError) {
        return rpcError(res, 413, `payload too large (max ${MAX_BODY_BYTES} bytes)`, { connection: 'close' });
      }
      return rpcError(res, 400, 'invalid JSON body');
    }
    if (sessionId) {
      const t = session(sessionId, res);
      if (!t) return rpcError(res, 404, 'unknown session');
      wireAbortCancel(res, t, body);
      return t.handleRequest(req, res, body);
    }
    if (!isInitializeRequest(body)) return rpcError(res, 400, 'no session: send initialize first');
    if (sessions.size >= maxSessions && !evictOne()) {
      return rpcError(
        res,
        503,
        `too many open MCP sessions (${maxSessions}) — close one or wait for idle ones to expire`,
        { 'retry-after': '60' },
      );
    }
    const t: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => {
        sessions.set(id, { t, last: now(), active: 0 });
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

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'https://localhost');
    if (url.pathname !== MCP_HTTP_PATH) {
      rpcError(res, 404, 'not found');
      return;
    }
    if (req.headers.origin) {
      rpcError(res, 403, 'cross-origin requests are not allowed');
      return;
    }
    if (opts.token && !bearerOk(req.headers.authorization, opts.token)) {
      rpcError(res, 401, 'missing or invalid bearer token', { 'www-authenticate': 'Bearer' });
      return;
    }

    sweep();
    const sid = req.headers['mcp-session-id'];
    const sessionId = Array.isArray(sid) ? sid[0] : sid;

    if (req.method === 'POST') {
      await handlePost(req, res, sessionId);
      return;
    }
    if (req.method === 'GET' || req.method === 'DELETE') {
      if (!sessionId) {
        rpcError(res, 400, 'missing mcp-session-id');
        return;
      }
      const t = session(sessionId, res);
      if (!t) {
        rpcError(res, 404, 'unknown session');
        return;
      }
      await t.handleRequest(req, res);
      return;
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
