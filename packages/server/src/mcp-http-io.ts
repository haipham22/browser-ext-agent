import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import type { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

/** Request / response plumbing of MCP over HTTP (D31): body reading with a size cap, JSON-RPC errors, bearer check. */

export const MAX_BODY_BYTES = 1_000_000;
/** read and dropped up to here, or the client gets a reset connection instead of the 413 */
const MAX_DISCARDED_BYTES = 64_000_000;

export function rpcError(
  res: ServerResponse,
  status: number,
  message: string,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}

export function bearerOk(header: string | undefined, token: string): boolean {
  if (!header || !/^Bearer\s/i.test(header)) return false;
  const got = Buffer.from(header.slice(7).trim());
  if (got.length === 0) return false;
  const want = Buffer.from(token);
  return got.length === want.length && timingSafeEqual(got, want);
}

export class BodyTooLargeError extends Error {}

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

export function wireAbortCancel(res: ServerResponse, t: StreamableHTTPServerTransport, body: unknown): void {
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

export function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        if (size > MAX_DISCARDED_BYTES) {
          req.pause();
          reject(new BodyTooLargeError('body too large'));
        }
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) return reject(new BodyTooLargeError('body too large'));
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
    req.on('error', (e) => {
      reject(e);
    });
  });
}
