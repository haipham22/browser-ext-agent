import { timingSafeEqual } from 'node:crypto';

import { isLoopback } from './banner.js';

/** Who may open the WebSocket: origin allowlist (A1, D50), token compare (D13), frame size cap (D73). */

// largest frame the server accepts (screenshots are base64 PNG, a few MB); ws default is 100 MiB
export const WS_MAX_PAYLOAD = 32 * 1024 * 1024;

/**
 * A web page must never open the WS (A1): browsers always send Origin, so only
 * a missing Origin (Node peer, tests) or an extension origin may upgrade.
 */
export function wsOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  return /^(chrome|moz)-extension:\/\/[^/]+\/?$/i.test(origin);
}

/** Constant-time token compare (same as bearerOk in mcp-http.ts). */
export function wsTokenOk(got: string | null, want: string): boolean {
  if (got === null) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * R43: bound to loopback, only a loopback `Host` may reach the WS or /mcp (DNS rebinding, defence in
 * depth beside the Origin checks). No Host header = not a browser; any Host when bound elsewhere.
 */
export function hostAllowed(host: string | undefined, boundHost: string): boolean {
  if (!host || !isLoopback(boundHost)) return true;
  const name = host
    .replace(/:\d+$/, '')
    .replace(/^\[(.*)\]$/, '$1')
    .toLowerCase();
  return isLoopback(name);
}
