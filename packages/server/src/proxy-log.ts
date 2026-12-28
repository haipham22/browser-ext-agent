import { MCP_HTTP_PATH } from './mcp-http.js';
import { log } from './log.js';

/** What a proxy-mode server (D23, D59, D60) tells the user about the owner it forwards to. */

export const TOKEN_REJECTED_ERROR =
  "EXTENSION_NOT_CONNECTED: the browser-ext-agent server that owns the port rejected this server's token — start this one with the same --token, or stop the other one";

export function proxyMode(url: string): void {
  log.info('proxy mode — another browser-ext-agent owns the port', {
    forward: url.replace(/token=[^&]*/, 'token=***'),
  });
}

export function httpNotServed(port: number): void {
  log.warn(`port ${port} is held by another process; ${MCP_HTTP_PATH} is not served here`);
}

/** D60: an owner that never answers the handshake is too old to yield — say how to take the port back. */
export function oldOwner(port: number): void {
  log.warn(
    `the owner did not answer the version handshake — it is probably an older browser-ext-agent that cannot hand over port ${port}; stop it with: lsof -ti tcp:${port}  (then: kill <pid>)`,
  );
}

export function handedOver(port: number): void {
  log.info(`the old owner handed over port ${port} — becoming the owner`);
}

export function tokenRejected(port: number, tokenSetHere: boolean): void {
  log.error(
    `the server that owns port ${port} rejected this server's token (${tokenSetHere ? 'token set here' : 'no --token here'}) — start this one with the same --token as the owner (an older version defaults to --token auto: pass bare --token), or stop the owner: find its pid with lsof -ti tcp:${port}  (then: kill <pid>); tool calls fail until then`,
  );
}

export function givingUp(host: string, port: number, attempts: number): void {
  log.error(
    `giving up: port ${port} is taken but no owner answers at ${host} after ${attempts} attempts — free the port or fix --host, then restart`,
  );
}

export function unreachable(host: string, port: number, delayMs: number): void {
  log.warn(
    `port ${port} is in use, but no browser-ext-agent server answers at ${host}:${port} — another program may hold it: stop that program or pass another --port; retry in ${delayMs / 1000}s`,
  );
}
