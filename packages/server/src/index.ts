import { readFileSync } from 'node:fs';
import { WebSocket } from 'ws';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { loadConfig } from './config.js';
import { WsServer, type ExtensionEvent } from './ws-server.js';
import { makeSendCommand } from './bridge.js';
import { unwrapPeerEnvelope } from './peer-envelope.js';
import { registerTools, type SendCommand } from './mcp/tools.js';
import { loadSecretConfig } from './secret-config.js';
import { cdpClose } from './cdp.js';
import { createMcpHttpHandler, MCP_HTTP_PATH } from './mcp-http.js';

function pkgVersion(): string {
  try {
    // bundle ra 1 file nằm cạnh package.json -> 'ihpack' trở lên 1 cấp
    const url = new URL('../package.json', import.meta.url);
    return JSON.parse(readFileSync(url, 'utf8')).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const cfg = loadConfig();
const secretConfig = loadSecretConfig(process.env.SECRET_CONFIG_PATH);

// Multi-session (D23): nhiều Claude session spawn server cùng lúc — chỉ MỘT
// process giữ port và nối với extension (owner); các process còn lại chạy
// proxy mode, forward lệnh qua WS tới owner. Owner chết → một proxy tự lên
// làm owner, extension tự reconnect lại trong backoff.
type SendFn = (action: string, params?: Record<string, unknown>) => Promise<{ result?: unknown }>;
const transport: { send: SendFn; ws: WsServer | null } = {
  send: (async () => ({}) as { result?: unknown }) as unknown as SendFn,
  ws: null,
};

const EXTENSION_EVENT_LOG: Record<ExtensionEvent, string> = {
  connected: 'extension connected',
  disconnected: 'extension disconnected',
  replaced: 'extension replaced by new connection',
  contention:
    'WARNING: extension connections keep replacing each other — two clients are fighting for the slot (duplicate extension or another Chrome profile with it enabled)',
};

function onExtensionChange(event: ExtensionEvent): void {
  console.error(`[browser-ext-agent] ${EXTENSION_EVENT_LOG[event]}`);
}

/** One McpServer per MCP session: stdio has one, HTTP one per client (D31). */
function makeMcpServer(): McpServer {
  const server = new McpServer(
    { name: 'browser-ext-agent', version: pkgVersion() },
    { capabilities: { tools: {} } },
  );
  registerTools(server, { send: (a, p) => transport.send(a, p), cdpUrl: cfg.cdpUrl });
  return server;
}

const mcpHttp = cfg.http ? createMcpHttpHandler({ token: cfg.extToken, makeServer: makeMcpServer }) : undefined;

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
  let seq = 0;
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
    transport.send = (action, params = {}) => {
      const id = `peer-${++seq}-${Date.now()}`;
      return new Promise<{ result?: unknown }>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('COMMAND_TIMEOUT: peer request timed out'));
        }, 30_000);
        pending.set(id, { resolve, reject, timer });
        peer.send(JSON.stringify({ id, action, params }));
      });
    };
    console.error(`[browser-ext-agent] proxy mode → forwarding to ws://localhost:${cfg.port}`);
    if (cfg.http) {
      console.error(`[browser-ext-agent] WARNING: port ${cfg.port} is held by another process; ${MCP_HTTP_PATH} is not served here`);
    }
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
    console.error(`[browser-ext-agent] owner mode | WS ws://${cfg.host}:${cfg.port}`);
  } catch {
    transport.ws?.close();
    transport.ws = null;
    // serving MCP trước khi peer nối xong = tool call rơi vào bridge chết (race)
    await becomeProxy();
  }
}

/** Tell the user where the token lives and what to paste where (D31). */
function logToken(): void {
  const log = (s: string) => console.error(`[browser-ext-agent] ${s}`);
  if (!cfg.extToken) {
    log('token: off (localhost only)');
    return;
  }
  const a = cfg.autoToken;
  if (a && !a.persisted) log(`WARNING: could not write ${a.path} — token changes on every restart`);
  else if (a) log(`token: ${a.generated ? 'generated and saved to' : 'loaded from'} ${a.path}`);
  // print the secret only when the user needs to copy it: first generation or HTTP mode
  if (!a || a.generated || cfg.http) {
    log(`token: ${cfg.extToken}  (paste into the extension popup)`);
  }
  if (cfg.http) {
    const host = cfg.host === '0.0.0.0' || cfg.host === '::' ? '<this-machine>' : cfg.host;
    log(
      `agent on another machine: claude mcp add --transport http browser-ext-agent http://${host}:${cfg.port}${MCP_HTTP_PATH} --header "Authorization: Bearer ${cfg.extToken}"`,
    );
  }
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
  becomeOwner();
  await wsServerReady();
  logToken();
  if (cfg.http) {
    // daemon mode: no stdio (stdin is usually closed under Docker/systemd)
    console.error(
      `[browser-ext-agent] MCP ready (http) | http://${cfg.host}:${cfg.port}${MCP_HTTP_PATH} | WS ws://${cfg.host}:${cfg.port}`,
    );
    return;
  }
  await makeMcpServer().connect(new StdioServerTransport());
  console.error(
    `[browser-ext-agent] MCP ready (stdio) | WS ws://${cfg.host}:${cfg.port}` +
      (cfg.extToken ? ' | token: required' : ' | token: none'),
  );
}

main().catch((e) => {
  console.error('[browser-ext-agent] fatal:', e);
  process.exit(1);
});
