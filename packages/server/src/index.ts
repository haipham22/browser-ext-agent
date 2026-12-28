import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { SecretConfig } from '@haipham22/browser-ext-agent-shared';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { HELP_TEXT, loadConfig } from './config.js';
import { WsServer } from './ws-server.js';
import { agentGuide } from './mcp/agent-guide.js';
import { registerTools } from './mcp/tools.js';
import { sessionTag } from './mcp/tool-helpers.js';
import { ensureInbox, inboxDirOf, removeInbox, sweepStaleInboxes } from './file-stage.js';
import { DEFAULT_SECRET_CONFIG, loadSecretConfig } from './secret-config.js';
import { cdpClose } from './cdp.js';
import { createMcpHttpHandler } from './mcp-http.js';
import { log } from './log.js';
import { createOwnerFailover } from './owner-failover.js';
import { exitWhenStdinCloses, removeOnExit } from './process-lifecycle.js';
import { CLEARTEXT_WARNING, isLoopback } from './banner.js';
import { logToken, onExtensionChange, pkgVersion, showBanner } from './startup-log.js';
import { localExtensionRevision } from './revision.js';

let cfg: ReturnType<typeof loadConfig>;
let secretConfig: SecretConfig;
try {
  cfg = loadConfig();
  secretConfig = cfg.help ? DEFAULT_SECRET_CONFIG : loadSecretConfig(process.env.SECRET_CONFIG_PATH);
} catch (e) {
  log.error('invalid configuration', { error: e instanceof Error ? e.message : String(e) });
  process.exit(1);
}
if (cfg.help) {
  process.stdout.write(HELP_TEXT);
  process.exit(0);
}

/** One McpServer per MCP session: stdio has one, HTTP one per client (D31). */
function makeMcpServer(): McpServer {
  const server = new McpServer(
    { name: 'browser-ext-agent', version: pkgVersion() },
    { capabilities: { tools: {} }, instructions: agentGuide(pkgVersion()) },
  );
  registerTools(server, {
    send: (a, p, o) => failover.send(a, p, o),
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
          : (removeInbox(s.id),
            failover.endSession(sessionTag(s.id)),
            log.info('agent disconnected', { session: s.id.slice(0, 8) })), // its staging inbox and tab claims die with the session (D53, D70)
    })
  : undefined;

const failover = createOwnerFailover({
  cfg,
  secretConfig,
  // D60: this owner yields the port to a strictly newer peer; --http owners only to http peers
  onListening: () => {
    if (cfg.http) log.info('MCP ready', { transport: 'http' });
    showBanner(cfg);
  },
  makeWs: (onYielded) =>
    new WsServer(cfg.port, cfg.host, cfg.extToken, 30_000, onExtensionChange, mcpHttp, undefined, {
      ownerVersion: pkgVersion(),
      ownerHttp: cfg.http,
      onYielded,
    }),
});

// graceful shutdown (CONVENTIONS §6): stop accepting new work, close resources last
// a browser_script that leaves a promise rejected must not take the server down (D73);
// only the type is logged — stringifying a script's value could run its own toString
process.on('unhandledRejection', (reason) =>
  log.error('unhandled rejection — server keeps running', { type: typeof reason }),
);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// --http daemons run with stdin closed from the start: never watched
if (!cfg.http) exitWhenStdinCloses(shutdown);
removeOnExit(inboxDirOf());
function shutdown(): void {
  failover.close();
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
  await failover.start();
  logToken(cfg);
  if (!isLoopback(cfg.host)) log.warn(`bound to ${cfg.host} — ${CLEARTEXT_WARNING}`);
  if (cfg.http) {
    // daemon mode: no stdio (stdin is usually closed under Docker/systemd); "ready" is said once the port is ours
    return;
  }
  await makeMcpServer().connect(new StdioServerTransport());
  log.info('MCP ready', { transport: 'stdio' });
}

try {
  await main();
} catch (e) {
  log.error('fatal', { error: e instanceof Error ? e.message : String(e) });
  process.exit(1);
}
