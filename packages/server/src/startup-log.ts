import { readFileSync } from 'node:fs';

import { buildBanner, isLoopback, lanIPv4s } from './banner.js';
import type { ServerConfig } from './config.js';
import { log, printBlock } from './log.js';
import { MCP_HTTP_PATH } from './mcp-http.js';
import type { ExtensionEvent } from './ws-server.js';

/** What the server tells the human at start and while running: version, token source, banner, extension events. */

/**
 * Published package version. The root package.json ships in the npm tarball
 * (packages/server/package.json does not) and sits 3 levels above both
 * bin/mcp.js and dist/index.js; the package name guards against a wrong file.
 * SERVER_VERSION overrides it so tests/E2E can fake an older or newer peer (D60).
 */
export function pkgVersion(): string {
  if (process.env.SERVER_VERSION) return process.env.SERVER_VERSION;
  for (const rel of ['../../../package.json', '../package.json']) {
    try {
      const pkg = JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8')) as {
        name?: string;
        version?: string;
      };
      if (pkg.name === 'browser-ext-agent' && pkg.version) return pkg.version;
    } catch {
      // try the next candidate
    }
  }
  return '0.0.0';
}

/** One log line per extension socket event (WsServer callback). */
export function onExtensionChange(event: ExtensionEvent, detail?: string): void {
  switch (event) {
    case 'connected':
      return log.info('extension connected');
    case 'disconnected':
      return log.info(detail ? `extension disconnected (${detail})` : 'extension disconnected');
    case 'replaced':
      return log.warn('extension replaced by a new connection');
    case 'contention':
      return log.warn(
        'extension connections keep replacing each other — two clients are fighting for the slot (duplicate extension or another browser profile with it enabled)',
      );
    case 'capabilities':
      return log.info(`extension capabilities ok (${detail})`);
    case 'outdated':
      return log.warn(`extension incompatible: ${detail} — tool calls fail with EXTENSION_OUTDATED until then`);
    case 'forbidden_origin':
      return log.warn(
        `refused a WebSocket from origin ${detail} — only the extension (or a local program without Origin) may connect`,
      );
    case 'rejected':
      return log.warn(
        "connection rejected: wrong token — the popup token (or a proxy server's --token) must match this server (startup banner, or ~/.config/browser-ext-agent/token), then toggle off/on",
      );
  }
}

/** Token source on one log line; the secret itself goes into the banner. */
export function logToken(cfg: ServerConfig): void {
  // token off is the default (D59) — web pages still cannot connect (WS Origin check, A1; /mcp refuses Origin)
  if (!cfg.extToken) {
    if (isLoopback(cfg.host))
      return log.info('token off (default) — any local process can drive the browser; pass --token to require one');
    return log.warn(
      `token off on ${cfg.host} — anyone who can reach port ${cfg.port} can drive the browser; pass --token to require one`,
    );
  }
  const a = cfg.autoToken;
  if (!a) return log.info('token from --token / EXT_TOKEN');
  if (!a.persisted) return log.warn(`could not write ${a.path} — token changes on every restart`);
  log.info(a.generated ? 'token generated' : 'token loaded', { file: a.path });
}

/**
 * The "what to paste where" block: always in HTTP mode; in stdio mode only
 * when a human started it in a terminal (an MCP client never reads it), or
 * on first token generation so it is visible in the client's log once.
 */
export function showBanner(cfg: ServerConfig): void {
  const human = process.stdin.isTTY === true;
  if (!cfg.http && !human && !cfg.autoToken?.generated) return;
  printBlock(
    buildBanner({
      mode: cfg.http ? 'http' : 'stdio',
      host: cfg.host,
      port: cfg.port,
      token: cfg.extToken,
      lan: lanIPv4s(),
      mcpPath: MCP_HTTP_PATH,
    }),
  );
}
