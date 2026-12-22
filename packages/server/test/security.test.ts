import { describe, it, expect, afterEach } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { WsServer, hostAllowed, wsOriginAllowed, wsTokenOk } from '../src/ws-server.js';
import { makeSendCommand } from '../src/bridge.js';
import { runSteps } from '../src/mcp/scenario-tools.js';
import { capEvalValue, evalTool, registerTools, type ToolCtx } from '../src/mcp/tools.js';
import {
  CLOSE_BAD_TOKEN,
  createPeerClient,
  nextAttemptDelay,
  ownerDialHost,
  peerUrl,
  MAX_PROXY_FAILURES,
} from '../src/peer-client.js';
import { createMcpHttpHandler } from '../src/mcp-http.js';
import { buildBanner } from '../src/banner.js';
import {
  COMMAND_ACTIONS,
  ExtAgentError,
  capabilitiesFrame,
  scenarioStepSchema,
} from '@haipham22/browser-ext-agent-shared';
import { parseFrame } from './parse-frame.js';

const EXPECTED = () => ({ protocolVersion: 1, minExtensionProtocol: 1, expectedRevision: 'rev-now' });
let nextPort = 18965;
let port = nextPort;
let ws: WsServer | undefined;

async function start(token?: string): Promise<WsServer> {
  port = nextPort++;
  ws = new WsServer(port, 'localhost', token, 500, () => {}, undefined, EXPECTED);
  await ws.waitForListening();
  return ws;
}

afterEach(() => ws?.close());

/** Resolves 'open' or the HTTP status of a refused upgrade. */
function tryOpen(path: string, origin?: string): Promise<'open' | number> {
  return new Promise((resolve) => {
    const s = new WebSocket(`ws://localhost:${port}${path}`, origin ? { origin } : {});
    s.on('open', () => {
      s.close();
      resolve('open');
    });
    s.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    s.on('error', () => {});
  });
}

describe('A1 — WebSocket Origin check', () => {
  it('pure helpers', () => {
    expect(wsOriginAllowed(undefined)).toBe(true);
    expect(wsOriginAllowed('chrome-extension://abc')).toBe(true);
    expect(wsOriginAllowed('moz-extension://abc')).toBe(true);
    expect(wsOriginAllowed('https://evil.example')).toBe(false);
    expect(wsOriginAllowed('null')).toBe(false);
    expect(wsOriginAllowed('chrome-extension://abc.evil.example/x')).toBe(false);
    expect(wsTokenOk('a', 'a')).toBe(true);
    expect(wsTokenOk('ab', 'a')).toBe(false);
    expect(wsTokenOk(null, 'a')).toBe(false);
  });

  it('web origin is refused with 403 even with --token off (extension and peer paths)', async () => {
    await start(undefined);
    expect(await tryOpen('/?role=peer', 'https://evil.example')).toBe(403);
    expect(await tryOpen('/', 'https://evil.example')).toBe(403);
    expect(await tryOpen('/', 'null')).toBe(403);
    expect(ws!.isExtensionConnected).toBe(false);
  });

  it('extension origin and no origin are accepted', async () => {
    await start(undefined);
    expect(await tryOpen('/', 'chrome-extension://abc')).toBe('open');
    expect(await tryOpen('/?role=peer')).toBe('open');
  });

  it('role is parsed from searchParams, not a substring', async () => {
    await start(undefined);
    const s = new WebSocket(`ws://localhost:${port}/?x=role=peer`);
    await new Promise((r) => s.on('open', r));
    await new Promise((r) => setTimeout(r, 20));
    expect(ws!.isExtensionConnected).toBe(true); // treated as the extension, not a peer
    s.close();
  });

  it('wrong token still closes with 4001 (extension contract, D30)', async () => {
    await start('secret');
    const s = new WebSocket(`ws://localhost:${port}/?token=WRONG`);
    expect(await new Promise((r) => s.on('close', (c) => r(c)))).toBe(4001);
  });
});

describe('R43 — loopback-bound server refuses a non-local Host', () => {
  it('pure helper', () => {
    for (const h of [undefined, 'localhost', 'localhost:8765', '127.0.0.1:1', '[::1]:8765', 'LOCALHOST'])
      expect(hostAllowed(h, 'localhost'), String(h)).toBe(true);
    for (const h of ['evil.example', 'evil.example:8765', 'localhost.evil.example', '127.0.0.1.nip.io'])
      expect(hostAllowed(h, '127.0.0.1'), h).toBe(false);
    expect(hostAllowed('evil.example', '0.0.0.0')).toBe(true);
  });

  it('WS upgrade and plain HTTP with a rebinding Host get 421', async () => {
    await start(undefined);
    const status = await new Promise<number | 'open'>((resolve) => {
      const s = new WebSocket(`ws://localhost:${port}/`, { headers: { host: `evil.example:${port}` } });
      s.on('open', () => (s.close(), resolve('open')));
      s.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      s.on('error', () => {});
    });
    expect(status).toBe(421);
    expect(await rawGet(port, 'evil.example')).toBe(421);
    expect(await rawGet(port, `localhost:${port}`)).toBe(404);
  });
});

function rawGet(p: number, host: string): Promise<number> {
  return import('node:http').then(
    ({ request }) =>
      new Promise((resolve, reject) => {
        const r = request({ host: 'localhost', port: p, path: '/mcp', headers: { host } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        r.on('error', reject);
        r.end();
      }),
  );
}

describe('A2 — internal frames never come from outside', () => {
  it('bridge refuses apply_config/cancel at once (B2)', async () => {
    await start();
    const send = makeSendCommand(ws!);
    await expect(send('apply_config', { config: {} })).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    await expect(send('cancel', { id: 'x' })).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  });

  it('scenario step schema refuses apply_config / cancel / run_* / scenario_*', () => {
    for (const action of [
      'apply_config',
      'cancel',
      'run_begin',
      'run_end',
      'run_list',
      'scenario_save',
      'scenario_delete',
    ]) {
      expect(scenarioStepSchema.safeParse({ action, params: {} }).success).toBe(false);
    }
    expect(scenarioStepSchema.safeParse({ action: 'click', params: {} }).success).toBe(true);
  });

  it('peer apply_config is dropped; peer cannot cancel a command it does not own', async () => {
    await start();
    const ext = new WebSocket(`ws://localhost:${port}`);
    const frames: Array<{ id: string; action: string; params: Record<string, unknown> }> = [];
    ext.on('open', () => ext.send(JSON.stringify(capabilitiesFrame('rev-now', COMMAND_ACTIONS))));
    ext.on('message', (d) => frames.push(parseFrame(d)));
    await new Promise((r) => ext.on('open', r));
    const send = makeSendCommand(ws!);
    const mine = send('wait_for', { text: 'x' }).catch((e: Error) => e);
    await new Promise((r) => setTimeout(r, 20));
    const victimId = frames.find((f) => f.action === 'wait_for')!.id;

    const peer = new WebSocket(`ws://localhost:${port}/?role=peer`);
    await new Promise((r) => peer.on('open', r));
    peer.send(JSON.stringify({ id: 'evil-1', action: 'apply_config', params: { config: { blockedDomains: [] } } }));
    peer.send(JSON.stringify({ id: 'evil-2', action: 'cancel', params: { id: victimId } }));
    await new Promise((r) => setTimeout(r, 50));
    expect(frames.some((f) => f.id === 'evil-1' || f.action === 'apply_config')).toBe(false);
    expect(frames.some((f) => f.action === 'cancel')).toBe(false);
    await mine; // ends with the server timeout, not a peer cancel
    peer.close();
    ext.close();
  });
});

describe('B1 — runSteps keeps a step tabId', () => {
  it('tab_select {tabId:5} without a run-wide tabId reaches the extension with 5', async () => {
    const sent: Array<[string, Record<string, unknown>]> = [];
    const ctx = {
      send: (action: string, params: Record<string, unknown>) => {
        sent.push([action, params]);
        if (action === 'run_begin' || action === 'run_end') return Promise.resolve({ id: 'x', ok: true });
        return Promise.resolve({ id: 'x', ok: true, result: {} });
      },
      attachDirs: () => [],
      attachInbox: () => '/tmp/bea-test-inbox',
    } as unknown as ToolCtx;
    await runSteps(
      ctx,
      [
        { action: 'tab_select', params: { tabId: 5 } },
        { action: 'snapshot', params: {} },
      ],
      {
        signal: new AbortController().signal,
      },
    );
    expect(sent.find(([a]) => a === 'tab_select')![1].tabId).toBe(5);
    expect('tabId' in sent.find(([a]) => a === 'snapshot')![1]).toBe(false);
  });
});

describe('A2 — browser_scenario refuses internal actions before anything is sent', () => {
  it('apply_config step -> invalid params, no command reaches the bridge', async () => {
    const sent: string[] = [];
    const server = new McpServer({ name: 't', version: '0' }, { capabilities: { tools: {} } });
    registerTools(server, {
      send: (a) => Promise.resolve((sent.push(a), { result: {} })),
      attachDirs: () => [],
      attachInbox: () => '/tmp/bea-test-inbox',
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await server.connect(st);
    const c = new Client({ name: 'c', version: '0' });
    await c.connect(ct);
    const steps = [{ action: 'apply_config', params: { config: { blockedDomains: [], sensitivePatterns: [] } } }];
    const r = (await c
      .callTool({ name: 'browser_scenario', arguments: { steps } })
      .catch((e: Error) => ({ isError: true, content: [{ text: e.message }] }))) as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(r.isError).toBe(true);
    expect(sent).toEqual([]);
    await c.close();
  });
});

describe('A4 — browser_eval CDP fallback only when the extension cannot take the command', () => {
  const failing = (err: Error): ToolCtx => ({
    send: () => {
      return Promise.reject(err);
    },
    cdpUrl: 'http://127.0.0.1:9222',
    blockedDomains: () => ['bank.example'],
    attachDirs: () => [],
    attachInbox: () => '/tmp/bea-test-inbox',
  });

  for (const code of [
    'DOMAIN_BLOCKED',
    'COMMAND_TIMEOUT',
    'COMMAND_CANCELLED',
    'EVAL_FAILED',
    'TAB_NOT_ACTIVE',
  ] as const) {
    it(`${code} is final — cdpEval is never called`, async () => {
      let called = 0;
      const cdp = () => Promise.resolve((called++, { value: 'x' }));
      await expect(
        evalTool(failing(new ExtAgentError(code)), { expression: '1', urlPart: 'bank' }, cdp),
      ).rejects.toMatchObject({ code });
      // the proxy's "CODE: detail" form too
      await expect(
        evalTool(failing(new Error(`${code}: via peer`)), { expression: '1', urlPart: 'bank' }, cdp),
      ).rejects.toThrow(code);
      expect(called).toBe(0);
    });
  }

  it('EXTENSION_NOT_CONNECTED falls back, passing the blockedDomains along', async () => {
    let got: readonly string[] = [];
    const cdp = (_u: string, _p: string, _e: string, blocked: readonly string[] = []) =>
      Promise.resolve(((got = blocked), { value: '42' }));
    expect(
      await evalTool(failing(new ExtAgentError('EXTENSION_NOT_CONNECTED')), { expression: '1', urlPart: 'x' }, cdp),
    ).toBe('42');
    expect(got).toEqual(['bank.example']);
  });
});

describe('R40 — browser_eval value cap', () => {
  it('passes small values, cuts big ones with the total and a paging hint', async () => {
    expect(capEvalValue('x'.repeat(20_000))).toHaveLength(20_000);
    const out = capEvalValue('y'.repeat(3_000_000));
    expect(out.length).toBeLessThan(20_200);
    expect(out).toContain('cut at 20000 of 3000000 chars');
    const big: ToolCtx = {
      send: () => Promise.resolve({ result: { value: 'z'.repeat(50_000) } }),
      attachDirs: () => [],
      attachInbox: () => '/tmp/x',
    };
    expect(await evalTool(big, { expression: '1' })).toContain('cut at 20000 of 50000');
    // the extension carries only a head plus the total; an emoji is never cut in half (dogfood r4)
    expect(capEvalValue('a'.repeat(30_000), 300_000_000)).toContain('cut at 20000 of 300000000 chars');
    expect(capEvalValue('a'.repeat(19_999) + '😀'.repeat(5))).toContain('cut at 19999 of');
    expect(capEvalValue('y'.repeat(30_000))).toContain('JSON.stringify(expr).slice(20000, 40000)');
  });
});

describe('A6 — cleartext warning off loopback', () => {
  const base = {
    mode: 'http' as const,
    port: 8765,
    token: 'T',
    lan: [{ iface: 'eth0', address: '192.168.1.2' }],
    mcpPath: '/mcp',
  };
  it('warns on 0.0.0.0 / a LAN IP, not on localhost', () => {
    expect(buildBanner({ ...base, host: '0.0.0.0' }).join('\n')).toMatch(/UNENCRYPTED[\s\S]*ssh -L/);
    expect(buildBanner({ ...base, host: '192.168.1.2' }).join('\n')).toContain('UNENCRYPTED');
    expect(buildBanner({ ...base, host: 'localhost' }).join('\n')).not.toContain('UNENCRYPTED');
  });
});

describe('B3 — proxy dials the host the owner is bound to', () => {
  it('maps wildcard binds to localhost, keeps a specific IP, brackets IPv6', () => {
    expect(ownerDialHost('0.0.0.0')).toBe('localhost');
    expect(ownerDialHost('::')).toBe('localhost');
    expect(ownerDialHost('192.168.1.5')).toBe('192.168.1.5');
    expect(ownerDialHost('fe80::1')).toBe('[fe80::1]');
    expect(peerUrl('192.168.1.5', 8765, 'a b')).toBe('ws://192.168.1.5:8765/?role=peer&token=a%20b');
  });

  it('backs off between failed attempts and gives up after MAX_PROXY_FAILURES', () => {
    expect(nextAttemptDelay(1, false)).toBe(2_000);
    expect(nextAttemptDelay(2, false)).toBe(4_000);
    expect(nextAttemptDelay(6, false)).toBe(30_000);
    expect(nextAttemptDelay(MAX_PROXY_FAILURES, false)).toBeNull();
    expect(nextAttemptDelay(MAX_PROXY_FAILURES, true)).toBe(2_000); // a live owner died: take over
  });

  it('a proxy reaches an owner bound to 127.0.0.1 via its bind host', async () => {
    port = nextPort++;
    ws = new WsServer(port, '127.0.0.1', undefined, 500, () => {}, undefined, EXPECTED);
    await ws.waitForListening();
    const opened = await new Promise<boolean>((resolve) => {
      const c = createPeerClient(peerUrl('127.0.0.1', port), {
        onOpen: () => (c.close(), resolve(true)),
        onClose: (o) => !o && resolve(false),
      });
    });
    expect(opened).toBe(true);
  });
});

describe("D59 — proxy without the owner's token", () => {
  it("reports the owner's 4001 close code so the proxy can stop the 2s reconnect loop", async () => {
    port = nextPort++;
    ws = new WsServer(port, 'localhost', 'owner-secret', 500, () => {}, undefined, EXPECTED);
    await ws.waitForListening();
    const close = (token?: string) =>
      new Promise<{ wasOpen: boolean; code?: number }>((resolve) => {
        createPeerClient(peerUrl('localhost', port, token), {
          onOpen: () => {},
          onClose: (wasOpen, code) => resolve({ wasOpen, code }),
        });
      });
    expect(await close()).toEqual({ wasOpen: true, code: CLOSE_BAD_TOKEN });
    expect(await close('wrong')).toEqual({ wasOpen: true, code: CLOSE_BAD_TOKEN });
  });
});

describe('B4 — proxy requests fail at once when the owner goes away', () => {
  it('pending request rejected with EXTENSION_NOT_CONNECTED on close; later sends fail immediately', async () => {
    // an owner that accepts the peer, never answers, then dies without a word
    port = nextPort++;
    const owner = new WebSocketServer({ port, host: 'localhost' });
    await new Promise((r) => owner.on('listening', r));
    let closed = false;
    const client = await new Promise<ReturnType<typeof createPeerClient>>((resolve) => {
      const c = createPeerClient(
        peerUrl('localhost', port),
        { onOpen: () => resolve(c), onClose: () => (closed = true) },
        60_000,
      );
    });
    const t0 = Date.now();
    const pending = client.send('wait_for', { text: 'x' }).catch((e: Error) => e);
    await new Promise((r) => setTimeout(r, 30));
    for (const s of owner.clients) s.terminate();
    owner.close();
    const err = (await pending) as Error;
    expect(err.message).toMatch(/^EXTENSION_NOT_CONNECTED/);
    expect(Date.now() - t0).toBeLessThan(2_000); // not the 60s request timeout
    expect(closed).toBe(true);
    await expect(client.send('snapshot')).rejects.toThrow(/^EXTENSION_NOT_CONNECTED/);
  });
});

describe('B5 — /mcp sessions expire and are capped', () => {
  const init = (p: number, sid?: string) =>
    fetch(`http://localhost:${p}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(sid ? { 'mcp-session-id': sid, 'mcp-protocol-version': '2025-03-26' } : {}),
      },
      body: JSON.stringify(
        sid
          ? { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }
          : {
              jsonrpc: '2.0',
              id: 1,
              method: 'initialize',
              params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'x', version: '0' } },
            },
      ),
    });
  const makeServer = () => new McpServer({ name: 't', version: '0' }, { capabilities: { tools: {} } });

  async function startHttp(opts: { idleMs?: number; maxSessions?: number }): Promise<void> {
    port = nextPort++;
    ws = new WsServer(
      port,
      'localhost',
      undefined,
      500,
      () => {},
      createMcpHttpHandler({ makeServer, ...opts }),
      EXPECTED,
    );
    await ws.waitForListening();
  }

  it('an initialize past maxSessions gets 503', async () => {
    await startHttp({ maxSessions: 1 });
    const a = await init(port);
    expect(a.status).toBe(200);
    await a.text();
    expect((await init(port)).status).toBe(503);
  });

  it('an idle session is closed (404 afterwards) and frees its slot', async () => {
    await startHttp({ idleMs: 50, maxSessions: 1 });
    const a = await init(port);
    const sid = a.headers.get('mcp-session-id')!;
    await a.text();
    await new Promise((r) => setTimeout(r, 120));
    expect((await init(port, sid)).status).toBe(404);
    const b = await init(port);
    expect(b.status).toBe(200);
    await b.text();
  });

  it('dogfood r4: at the cap, a session quiet for a minute gives its slot to a new one', async () => {
    let t = 1_000_000;
    port = nextPort++;
    ws = new WsServer(
      port,
      'localhost',
      undefined,
      500,
      () => {},
      createMcpHttpHandler({ makeServer, maxSessions: 1, now: () => t }),
      EXPECTED,
    );
    await ws.waitForListening();
    const a = await init(port);
    const sid = a.headers.get('mcp-session-id')!;
    await a.text();
    t += 30_000;
    expect((await init(port)).status).toBe(503); // still recent
    t += 31_000;
    const b = await init(port);
    expect(b.status).toBe(200);
    await b.text();
    expect((await init(port, sid)).status).toBe(404);
  });
});
