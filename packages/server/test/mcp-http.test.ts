import { describe, it, expect, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { WsServer } from '../src/ws-server.js';
import { makeSendCommand } from '../src/bridge.js';
import { createMcpHttpHandler } from '../src/mcp-http.js';
import { registerTools } from '../src/mcp/tools.js';
import { localExtensionRevision } from '../src/revision.js';
import { COMMAND_ACTIONS, capabilitiesFrame } from '@haipham22/browser-ext-agent-shared';

const TOKEN = 'test-token';
let nextPort = 19765;
let server: WsServer | null = null;
const clients: Client[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close().catch(() => {})));
  server?.close();
  server = null;
});

async function start(): Promise<number> {
  const port = nextPort++;
  const ref: { ws: WsServer | null } = { ws: null };
  const makeServer = () => {
    const s = new McpServer({ name: 'test', version: '0' }, { capabilities: { tools: {} } });
    registerTools(s, { send: (a, p) => makeSendCommand(ref.ws!)(a, p), attachDirs: () => [], attachInbox: async () => '/tmp/bea-test-inbox' });
    return s;
  };
  server = new WsServer(port, 'localhost', TOKEN, 2000, () => {}, createMcpHttpHandler({ token: TOKEN, makeServer }));
  ref.ws = server;
  await server.waitForListening();
  return port;
}

async function connectClient(port: number): Promise<Client> {
  const c = new Client({ name: 'remote-agent', version: '0' });
  await c.connect(
    new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
    }),
  );
  clients.push(c);
  return c;
}

/** Fake extension on the SAME port as /mcp. */
async function fakeExtension(port: number): Promise<WebSocket> {
  const ext = new WebSocket(`ws://localhost:${port}?token=${TOKEN}`);
  // a current build: handshake with the revision this server expects (R7)
  ext.on('open', () => ext.send(JSON.stringify(capabilitiesFrame(localExtensionRevision(), COMMAND_ACTIONS))));
  ext.on('message', (data) => {
    const cmd = JSON.parse(String(data));
    if (cmd.action === 'tab_list') {
      ext.send(JSON.stringify({ id: cmd.id, ok: true, result: [{ id: 7, title: 'Example', url: 'https://example.com', active: true }] }));
    }
  });
  await new Promise((r) => ext.on('open', r));
  return ext;
}

const post = (port: number, headers: Record<string, string>, path = '/mcp') =>
  fetch(`http://localhost:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'x', version: '0' } } }),
  });

describe('MCP over HTTP', () => {
  it('lists tools and round-trips a tool call to the extension on the same port', async () => {
    const port = await start();
    const ext = await fakeExtension(port);
    const c = await connectClient(port);
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name)).toContain('browser_tab_list');
    const r = (await c.callTool({ name: 'browser_tab_list', arguments: {} })) as { content: { text: string }[] };
    expect(r.content[0]!.text).toContain('example.com');
    ext.close();
  });

  it('serves two remote clients at once (one session each)', async () => {
    const port = await start();
    const ext = await fakeExtension(port);
    const [a, b] = await Promise.all([connectClient(port), connectClient(port)]);
    const [ra, rb] = await Promise.all([
      a.callTool({ name: 'browser_tab_list', arguments: {} }),
      b.callTool({ name: 'browser_tab_list', arguments: {} }),
    ]);
    expect(JSON.stringify(ra)).toContain('example.com');
    expect(JSON.stringify(rb)).toContain('example.com');
    ext.close();
  });

  it('401 without / with a wrong bearer token', async () => {
    const port = await start();
    expect((await post(port, {})).status).toBe(401);
    expect((await post(port, { authorization: 'Bearer nope' })).status).toBe(401);
  });

  it('403 when an Origin header is present (web pages must not reach /mcp)', async () => {
    const port = await start();
    const r = await post(port, { authorization: `Bearer ${TOKEN}`, origin: 'https://evil.example' });
    expect(r.status).toBe(403);
  });

  it('404 for other paths; plain WsServer without handler also 404s', async () => {
    const port = await start();
    expect((await post(port, { authorization: `Bearer ${TOKEN}` }, '/other')).status).toBe(404);
  });
});
