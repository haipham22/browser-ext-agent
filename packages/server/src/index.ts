import { readFileSync, rmSync } from 'node:fs';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { HELP_TEXT, loadConfig } from './config.js';
import { WsServer, type ExtensionEvent } from './ws-server.js';
import { makeSendCommand, type SendOptions } from './bridge.js';
import {
  CLOSE_BAD_TOKEN,
  CLOSE_HANDOVER,
  HANDOVER_ACK_WAIT_MS,
  HANDOVER_TO_PROXY_DELAY_MS,
  TOKEN_REJECTED_RETRY_MS,
  createPeerClient,
  nextAttemptDelay,
  ownerDialHost,
  peerUrl,
} from './peer-client.js';
import { agentGuide } from './mcp/agent-guide.js';
import { registerTools } from './mcp/tools.js';
import { sessionTag } from './mcp/tool-helpers.js';
import { ensureInbox, inboxDirOf, removeInbox, sweepStaleInboxes } from './file-stage.js';
import { loadSecretConfig } from './secret-config.js';
import { cdpClose } from './cdp.js';
import { createMcpHttpHandler, MCP_HTTP_PATH } from './mcp-http.js';
import { log, printBlock } from './log.js';
import { CLEARTEXT_WARNING, buildBanner, isLoopback, lanIPv4s } from './banner.js';
import { localExtensionRevision } from './revision.js';

/**
 * Published package version. The root package.json ships in the npm tarball
 * (packages/server/package.json does not) and sits 3 levels above both
 * bin/mcp.js and dist/index.js; the package name guards against a wrong file.
 * SERVER_VERSION overrides it so tests/E2E can fake an older or newer peer (D60).
 */
function pkgVersion(): string {
  if (process.env.SERVER_VERSION) return process.env.SERVER_VERSION;
  for (const rel of ['../../../package.json', '../package.json']) {
    try {
      const pkg = JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8')) as { name?: string; version?: string };
      if (pkg.name === 'browser-ext-agent' && pkg.version) return pkg.version;
    } catch {
      // try the next candidate
    }
  }
  return '0.0.0';
}

let cfg: ReturnType<typeof loadConfig>;
try {
  cfg = loadConfig();
} catch (e) {
  log.error('invalid arguments', { error: e instanceof Error ? e.message : String(e) });
  process.exit(1);
}
if (cfg.help) {
  process.stdout.write(HELP_TEXT);
  process.exit(0);
}
const secretConfig = loadSecretConfig(process.env.SECRET_CONFIG_PATH);

// Multi-session (D23): multiple Claude sessions spawn servers concurrently — only ONE
// process holds the port and connects to the extension (owner); the rest run in
// proxy mode, forwarding commands over WS to the owner. If owner dies, a proxy
// promotes itself to owner and the extension reconnects within backoff.
type SendFn = (
  action: string,
  params?: Record<string, unknown>,
  opts?: SendOptions,
) => Promise<{ result?: unknown }>;
const transport: { send: SendFn; ws: WsServer | null } = {
  send: async () => ({}),
  ws: null,
};

function onExtensionChange(event: ExtensionEvent, detail?: string): void {
  switch (event) {
    case 'connected':
      return log.info('extension connected');
    case 'disconnected':
      return log.info('extension disconnected');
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
      return log.warn(`refused a WebSocket from origin ${detail} — only the extension (or a local program without Origin) may connect`);
    case 'rejected':
      return log.warn(
        'connection rejected: wrong token — the popup token (or a proxy server\'s --token) must match this server (startup banner, or ~/.config/browser-ext-agent/token), then toggle off/on',
      );
  }
}

/** One McpServer per MCP session: stdio has one, HTTP one per client (D31). */
function makeMcpServer(): McpServer {
  const server = new McpServer(
    { name: 'browser-ext-agent', version: pkgVersion() },
    { capabilities: { tools: {} }, instructions: agentGuide(pkgVersion()) },
  );
  registerTools(server, {
    send: (a, p, o) => transport.send(a, p, o),
    cdpUrl: cfg.cdpUrl,
    blockedDomains: () => secretConfig.blockedDomains,
    attachDirs: () => cfg.attachDirs,
    attachInbox: (sessionId) => ensureInbox(sessionId),
  });
  return server;
}

const mcpHttp = cfg.http
  ? createMcpHttpHandler({
      token: cfg.extToken,
      makeServer: makeMcpServer,
      onSession: (event, s) =>
        event === 'open'
          ? log.info('agent connected', { via: 'http', session: s.id.slice(0, 8), from: s.remote })
          : (removeInbox(s.id), transport.ws?.endSession(sessionTag(s.id)), log.info('agent disconnected', { session: s.id.slice(0, 8) })), // its staging inbox and tab claims die with the session (D53, D70)
    })
  : undefined;

function becomeOwner(): void {
  transport.ws = new WsServer(cfg.port, cfg.host, cfg.extToken, 30_000, onExtensionChange, mcpHttp, undefined, {
    // D60: this owner yields the port to a strictly newer peer; --http owners only to http peers
    ownerVersion: pkgVersion(),
    ownerHttp: cfg.http,
    onYielded: () => {
      log.warn('a newer browser-ext-agent took the port — this session stays alive as a proxy of it');
      // give the newcomer time to bind and the extension to hop over first
      setTimeout(() => void becomeProxy(), HANDOVER_TO_PROXY_DELAY_MS);
    },
  });
  transport.ws.setSecretConfig(secretConfig);
  transport.send = makeSendCommand(transport.ws) as unknown as SendFn;
}

const noOwner: SendFn = () => Promise.reject(new Error('EXTENSION_NOT_CONNECTED: no owner server reachable (not performed)'));
// consecutive proxy attempts that never reached an owner (B3)
let proxyFailures = 0;
// the owner refused our token: say so once, not on every retry (D59)
let tokenRejected = false;
const tokenRejectedSend: SendFn = () =>
  Promise.reject(
    new Error(
      'EXTENSION_NOT_CONNECTED: the browser-ext-agent server that owns the port rejected this server\'s token — start this one with the same --token, or stop the other one',
    ),
  );

function becomeProxy(): Promise<void> {
  transport.ws = null;
  transport.send = noOwner;
  const url = peerUrl(cfg.host, cfg.port, cfg.extToken, pkgVersion(), cfg.http);
  return new Promise<void>((resolveProxyReady) => {
    const client = createPeerClient(url, {
      onOpen: () => {
        proxyFailures = 0;
        transport.send = client.send;
        // after a token rejection the owner will most likely close us again — stay quiet until it does not
        if (!tokenRejected) log.info('proxy mode — another browser-ext-agent owns the port', { forward: url.replace(/token=[^&]*/, 'token=***') });
        if (cfg.http) log.warn(`port ${cfg.port} is held by another process; ${MCP_HTTP_PATH} is not served here`);
        // D60: an owner that never answers the handshake is too old to yield — say how to take the port back, once
        if (client.ownerVersion === null && !tokenRejected) {
          setTimeout(() => {
            if (client.ownerVersion === null && transport.send === client.send && !tokenRejected) {
              log.warn(
                `the owner did not answer the version handshake — it is probably an older browser-ext-agent that cannot hand over port ${cfg.port}; stop it with: lsof -ti tcp:${cfg.port}  (then: kill <pid>)`,
              );
            }
          }, HANDOVER_ACK_WAIT_MS);
        }
        resolveProxyReady();
      },
      onClose: (wasOpen, code) => {
        // closed before open — resolve anyway so main does not hang; tool calls fail cleanly meanwhile
        resolveProxyReady();
        if (code === CLOSE_HANDOVER) {
          // D60: the owner yielded the port to this (newer) process — bind it now, no backoff wait
          log.info(`the old owner handed over port ${cfg.port} — becoming the owner`);
          becomeOwner();
          void wsServerReady();
          return;
        }
        const rejected = code === CLOSE_BAD_TOKEN;
        transport.send = rejected ? tokenRejectedSend : noOwner; // B4: never write into the dead link
        if (rejected && !tokenRejected) {
          log.error(
            `the server that owns port ${cfg.port} rejected this server's token (${cfg.extToken ? 'token set here' : 'no --token here'}) — start this one with the same --token as the owner (an older version defaults to --token auto: pass bare --token), or stop the owner: find its pid with lsof -ti tcp:${cfg.port}  (then: kill <pid>); tool calls fail until then`,
          );
        }
        tokenRejected = rejected;
        if (!wasOpen) proxyFailures++;
        const delay = rejected ? TOKEN_REJECTED_RETRY_MS : nextAttemptDelay(proxyFailures, wasOpen);
        if (delay === null) {
          log.error(`giving up: port ${cfg.port} is taken but no owner answers at ${ownerDialHost(cfg.host)} after ${proxyFailures} attempts — free the port or fix --host, then restart`);
          return;
        }
        if (!wasOpen) log.warn(`cannot reach the owner server at ${ownerDialHost(cfg.host)}:${cfg.port} — retry in ${delay / 1000}s`);
        // the owner vanished (or never answered) — try to take the port (the extension reconnects to it)
        setTimeout(() => {
          becomeOwner();
          void wsServerReady();
        }, delay);
      },
    });
  });
}

async function wsServerReady(): Promise<void> {
  const ws = transport.ws;
  if (!ws) return;
  try {
    await ws.waitForListening();
    proxyFailures = 0;
    log.info('listening', {
      ws: `ws://${cfg.host}:${cfg.port}`,
      mcp: cfg.http ? `http://${cfg.host}:${cfg.port}${MCP_HTTP_PATH}` : 'stdio',
    });
  } catch {
    transport.ws?.close();
    transport.ws = null;
    // serving MCP before peer connects = tool calls hit a dead bridge (race)
    await becomeProxy();
  }
}

/** Token source on one log line; the secret itself goes into the banner. */
function logToken(): void {
  // token off is the default (D59) — web pages still cannot connect (WS Origin check, A1; /mcp refuses Origin)
  if (!cfg.extToken) {
    if (isLoopback(cfg.host)) return log.info('token off (default) — any local process can drive the browser; pass --token to require one');
    return log.warn(`token off on ${cfg.host} — anyone who can reach port ${cfg.port} can drive the browser; pass --token to require one`);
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
function showBanner(): void {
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

// graceful shutdown (CONVENTIONS §6): stop accepting new work, close resources last
// a browser_script that leaves a promise rejected must not take the server down (D73);
// only the type is logged — stringifying a script's value could run its own toString
process.on('unhandledRejection', (reason) => log.error('unhandled rejection — server keeps running', { type: typeof reason }));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// D60: stdio mode only — when the MCP client goes away its pipe closes; without
// this the WS server keeps the event loop alive and the process holds the port
// forever. --http daemons run with stdin closed from the start: never watched.
if (!cfg.http) {
  let stdinGone = false;
  const exitOnStdinGone = (): void => {
    if (stdinGone) return;
    stdinGone = true;
    log.info('stdin closed — the MCP client went away; shutting down');
    shutdown();
  };
  if (process.stdin.readableEnded || process.stdin.destroyed) exitOnStdinGone();
  else {
    process.stdin.once('end', exitOnStdinGone);
    process.stdin.once('close', exitOnStdinGone);
  }
}
// best effort: drop this process's staging inbox when it dies (D53) — the 24h sweep catches the rest
process.on('exit', () => {
  try {
    rmSync(inboxDirOf(), { recursive: true, force: true });
  } catch {
    // nothing to clean up
  }
});
function shutdown(): void {
  transport.ws?.close();
  void cdpClose();
  process.exit(0);
}

async function main(): Promise<void> {
  log.info('starting browser-ext-agent', {
    version: pkgVersion(),
    mode: cfg.http ? 'http' : 'stdio',
    extensionRev: localExtensionRevision(),
  });
  sweepStaleInboxes(); // inboxes of sessions that died without cleanup (D53)
  becomeOwner();
  await wsServerReady();
  logToken();
  if (!isLoopback(cfg.host)) log.warn(`bound to ${cfg.host} — ${CLEARTEXT_WARNING}`);
  if (cfg.http) {
    // daemon mode: no stdio (stdin is usually closed under Docker/systemd)
    log.info('MCP ready', { transport: 'http' });
    showBanner();
    return;
  }
  await makeMcpServer().connect(new StdioServerTransport());
  log.info('MCP ready', { transport: 'stdio' });
  showBanner();
}

try {
  await main();
} catch (e) {
  log.error('fatal', { error: e instanceof Error ? e.message : String(e) });
  process.exit(1);
}
