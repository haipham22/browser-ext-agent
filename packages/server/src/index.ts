import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { WebSocket } from 'ws';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { loadConfig } from './config.js';
import { WsServer, type ExtensionEvent } from './ws-server.js';
import { makeSendCommand, type SendOptions } from './bridge.js';
import { unwrapPeerEnvelope } from './peer-envelope.js';
import { registerTools, type SendCommand } from './mcp/tools.js';
import { loadSecretConfig } from './secret-config.js';
import { cdpClose } from './cdp.js';
import { createMcpHttpHandler, MCP_HTTP_PATH } from './mcp-http.js';
import { log, printBlock } from './log.js';
import { buildBanner, lanIPv4s } from './banner.js';
import { localExtensionRevision } from './revision.js';

/**
 * Published package version. The root package.json ships in the npm tarball
 * (packages/server/package.json does not) and sits 3 levels above both
 * bin/mcp.js and dist/index.js; the package name guards against a wrong file.
 */
function pkgVersion(): string {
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

const cfg = loadConfig();
const secretConfig = loadSecretConfig(process.env.SECRET_CONFIG_PATH);

// Multi-session (D23): nhiều Claude session spawn server cùng lúc — chỉ MỘT
// process giữ port và nối với extension (owner); các process còn lại chạy
// proxy mode, forward lệnh qua WS tới owner. Owner chết → một proxy tự lên
// làm owner, extension tự reconnect lại trong backoff.
type SendFn = (
  action: string,
  params?: Record<string, unknown>,
  opts?: SendOptions,
) => Promise<{ result?: unknown }>;
const transport: { send: SendFn; ws: WsServer | null } = {
  send: (async () => ({}) as { result?: unknown }) as unknown as SendFn,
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
    case 'rejected':
      return log.warn(
        'extension rejected: wrong token — the popup token must match this server (startup banner, or ~/.config/browser-ext-agent/token), then toggle off/on',
      );
  }
}

/** One McpServer per MCP session: stdio has one, HTTP one per client (D31). */
function makeMcpServer(): McpServer {
  const server = new McpServer(
    { name: 'browser-ext-agent', version: pkgVersion() },
    { capabilities: { tools: {} } },
  );
  registerTools(server, { send: (a, p, o) => transport.send(a, p, o), cdpUrl: cfg.cdpUrl });
  return server;
}

const mcpHttp = cfg.http
  ? createMcpHttpHandler({
      token: cfg.extToken,
      makeServer: makeMcpServer,
      onSession: (event, s) =>
        event === 'open'
          ? log.info('agent connected', { via: 'http', session: s.id.slice(0, 8), from: s.remote })
          : log.info('agent disconnected', { session: s.id.slice(0, 8) }),
    })
  : undefined;

function becomeOwner(): void {
  transport.ws = new WsServer(cfg.port, cfg.host, cfg.extToken, 30_000, onExtensionChange, mcpHttp);
  transport.ws.setSecretConfig(secretConfig);
  transport.send = makeSendCommand(transport.ws) as unknown as SendFn;
}

function becomeProxy(): Promise<void> {
  transport.ws = null;
  let resolveProxyReady: () => void = () => {};
  // peer phải mang token như extension — owner từ chối connection không token khi bind ngoài localhost (D13)
  const auth = cfg.extToken ? `&token=${encodeURIComponent(cfg.extToken)}` : '';
  const peer = new WebSocket(`ws://localhost:${cfg.port}?role=peer${auth}`);
  const pending = new Map<string, { resolve: (r: { result?: unknown }) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  peer.on('message', (data: unknown) => {
    let r: { id?: string; result?: unknown; ok?: boolean; error?: { code: string; message: string } };
    try {
      r = JSON.parse(String(data));
    } catch {
      return;
    }
    const entry = r.id ? pending.get(r.id) : undefined;
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(r.id!);
    const inner = unwrapPeerEnvelope(r);
    if (inner.ok) entry.resolve({ result: inner.result });
    else entry.reject(new Error(`${inner.error?.code ?? 'COMMAND_TIMEOUT'}: ${inner.error?.message ?? 'peer error'}`));
  });
  peer.on('open', () => {
    transport.send = (action, params = {}, opts = {}) => {
      // unique across proxies: the owner keys its pending map by this id
      const id = `peer-${randomUUID()}`;
      const { signal, run } = opts;
      if (signal?.aborted) return Promise.reject(new Error('COMMAND_CANCELLED'));
      return new Promise<{ result?: unknown }>((resolve, reject) => {
        // owner cancels on the extension side and answers COMMAND_CANCELLED (R4)
        const cancel = (): void => {
          if (peer.readyState === 1) peer.send(JSON.stringify({ id: `cancel-${id}`, action: 'cancel', params: { id } }));
        };
        signal?.addEventListener('abort', cancel, { once: true });
        const settle = (): void => signal?.removeEventListener('abort', cancel);
        const timer = setTimeout(() => {
          pending.delete(id);
          settle();
          cancel();
          reject(new Error('COMMAND_TIMEOUT: peer request timed out'));
        }, 30_000);
        pending.set(id, {
          resolve: (r) => {
            settle();
            resolve(r);
          },
          reject: (e) => {
            settle();
            reject(e);
          },
          timer,
        });
        peer.send(JSON.stringify({ id, action, params, ...(run ? { run } : {}) }));
      });
    };
    log.info('proxy mode — another browser-ext-agent owns the port', { forward: `ws://localhost:${cfg.port}` });
    if (cfg.http) log.warn(`port ${cfg.port} is held by another process; ${MCP_HTTP_PATH} is not served here`);
    resolveProxyReady();
  });
  // đóng trước khi open (owner chết) — resolve luôn để main không treo;
  // close handler ở dưới sẽ tự re-bind owner, tool call tạm thời lỗi sạch
  peer.on('close', () => resolveProxyReady());
  const proxyReady = new Promise<void>((resolve) => {
    resolveProxyReady = resolve;
  });
  peer.on('close', () => {
    // owner biến mất — thử lên làm owner (extension sẽ reconnect về 8765)
    setTimeout(() => {
      peer.removeAllListeners();
      becomeOwner();
      void wsServerReady();
    }, 2_000);
  });
  peer.on('error', () => {});
  return proxyReady;
}

async function wsServerReady(): Promise<void> {
  const ws = transport.ws;
  if (!ws) return;
  try {
    await ws.waitForListening();
    log.info('listening', {
      ws: `ws://${cfg.host}:${cfg.port}`,
      mcp: cfg.http ? `http://${cfg.host}:${cfg.port}${MCP_HTTP_PATH}` : 'stdio',
    });
  } catch {
    transport.ws?.close();
    transport.ws = null;
    // serving MCP trước khi peer nối xong = tool call rơi vào bridge chết (race)
    await becomeProxy();
  }
}

/** Token source on one log line; the secret itself goes into the banner. */
function logToken(): void {
  if (!cfg.extToken) return log.warn('token off — any local process can drive the browser');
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

// graceful shutdown (CONVENTIONS §6): ngừng nhận mới, đóng resource cuối cùng
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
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
  becomeOwner();
  await wsServerReady();
  logToken();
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

main().catch((e) => {
  log.error('fatal', { error: e instanceof Error ? e.message : String(e) });
  process.exit(1);
});
