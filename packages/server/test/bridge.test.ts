import { describe, it, expect, afterEach } from 'vitest';
import { WebSocket } from 'ws';

import { WsServer, type ExtensionEvent } from '../src/ws-server.js';
import { makeSendCommand } from '../src/bridge.js';
import { unwrapPeerEnvelope } from '../src/peer-envelope.js';
import { COMMAND_ACTIONS, capabilitiesFrame, type Capabilities } from '@haipham22/browser-ext-agent-shared';
import { parseFrame } from './parse-frame.js';

// a server running next to the sources of revision 'rev-now' (local clone)
const EXPECTED = () => ({ protocolVersion: 1, minExtensionProtocol: 1, expectedRevision: 'rev-now' });

/** Fake extension: sends a capabilities frame on open (R7). */
function extSocket(over: Partial<Capabilities> = {}): WebSocket {
  const s = new WebSocket(`ws://localhost:${port}`);
  s.on('open', () => s.send(JSON.stringify({ ...capabilitiesFrame('rev-now', COMMAND_ACTIONS), ...over })));
  return s;
}

/** Answers every command with ok and records which actions reached it. */
function answerAll(s: WebSocket, seen: string[] = []): string[] {
  s.on('message', (d) => {
    const cmd = parseFrame(d);
    seen.push(cmd.action);
    if (cmd.action !== 'apply_config') s.send(JSON.stringify({ id: cmd.id, ok: true, result: [] }));
  });
  return seen;
}

// Port and Pattern are read from env: guard does not trigger in tests since env is not read
const PORT = 18765;

let ws: WsServer;

// each test gets its own port: WsServer.close() in afterEach is not awaited,
// so rebinding the same port fails silently with EADDRINUSE (async 'error')
let nextPort = PORT;
let port = PORT;

function startServer(token?: string, onEvent?: (e: ExtensionEvent) => void): WsServer {
  port = nextPort++;
  ws = new WsServer(port, 'localhost', token, 500, onEvent, undefined, EXPECTED);
  return ws;
}

afterEach(() => {
  ws?.close();
});

describe('bridge', () => {
  it('rejects EXTENSION_NOT_CONNECTED when no extension', async () => {
    ws = startServer();
    await ws.waitForListening();
    const send = makeSendCommand(ws);
    await expect(send('tab_list')).rejects.toThrow(/not connected/i);
  });

  it('dogfood r4: after a replacing extension socket goes away, the error names the replace, not the URL', async () => {
    ws = startServer();
    await ws.waitForListening();
    const send = makeSendCommand(ws);
    const a = extSocket();
    await new Promise((r) => a.on('open', r));
    const b = extSocket();
    await new Promise((r) => b.on('open', r));
    await new Promise((r) => a.on('close', r));
    b.close();
    await new Promise((r) => setTimeout(r, 50));
    await expect(send('tab_list')).rejects.toThrow(/took the connection and has gone/);
  });

  it('R59: the sessions of a peer are its own and all their claims are released when it closes', async () => {
    ws = startServer();
    await ws.waitForListening();
    const ext = extSocket();
    const seen: Array<{ action: string; params?: Record<string, unknown> }> = [];
    ext.on('message', (data) => {
      const cmd = parseFrame<{ id: string; action: string; params?: Record<string, unknown> }>(data);
      seen.push(cmd);
      if (cmd.action === 'click') ext.send(JSON.stringify({ id: cmd.id, ok: true, result: { clicked: 'e1' } }));
    });
    await new Promise((r) => ext.on('open', r));
    const peer = new WebSocket(`ws://localhost:${port}/?role=peer`);
    await new Promise((r) => peer.on('open', r));
    peer.send(JSON.stringify({ id: 'p1', action: 'click', params: { ref: 'e1' } }));
    peer.send(JSON.stringify({ id: 'p2', action: 'click', params: { ref: 'e1', session: 'abcabcabcabc' } }));
    await new Promise((r) => setTimeout(r, 100));
    const clicks = seen.filter((c) => c.action === 'click');
    expect(clicks[0]!.params?.session).toMatch(/^[0-9a-f]{12}$/);
    expect(clicks[1]!.params?.session).toBe(`${String(clicks[0]!.params?.session)}-abcabcabcabc`);
    peer.close();
    await new Promise((r) => setTimeout(r, 100));
    expect(seen.filter((c) => c.action === 'session_end').map((c) => c.params?.session)).toEqual(
      clicks.map((c) => c.params?.session),
    );
    ext.close();
  });

  it('round-trips a command through a fake extension', async () => {
    ws = startServer();
    await ws.waitForListening();
    const send = makeSendCommand(ws);
    const client = extSocket();
    await new Promise((r) => client.on('open', r));
    client.on('message', (data) => {
      const cmd = parseFrame(data);
      if (cmd.action === 'tab_list') {
        client.send(JSON.stringify({ id: cmd.id, ok: true, result: { tabs: [{ id: 1 }] } }));
      }
    });
    const r = await send('tab_list');
    expect(r.ok).toBe(true);
    expect((r.result as { tabs: unknown[] }).tabs).toHaveLength(1);
    client.close();
  });

  it('rejects on wrong token', async () => {
    ws = startServer('secret');
    await ws.waitForListening();
    const send = makeSendCommand(ws);
    const client = new WebSocket(`ws://localhost:${port}?token=WRONG`);
    await new Promise((r) => client.on('open', r));
    await expect(send('tab_list')).rejects.toThrow();
    client.close();
  });

  it('times out when extension never answers', async () => {
    ws = startServer();
    await ws.waitForListening();
    const send = makeSendCommand(ws);
    const client = extSocket();
    await new Promise((r) => client.on('open', r));
    // client does not reply
    await expect(send('snapshot', { tabId: 1 })).rejects.toThrow(/timed out/i);
    client.close();
  });
});

describe('peer proxy', () => {
  it('owner forwards the extension response unwrapped to a peer', async () => {
    ws = startServer();
    await ws.waitForListening();
    const ext = extSocket();
    await new Promise((r) => ext.on('open', r));
    ext.on('message', (d) => {
      const cmd = parseFrame(d);
      ext.send(JSON.stringify({ id: cmd.id, ok: true, result: { value: 'Title' } }));
    });
    const peer = new WebSocket(`ws://localhost:${port}?role=peer`);
    await new Promise((r) => peer.on('open', r));
    const reply = new Promise<Record<string, unknown>>((r) => peer.on('message', (d) => r(parseFrame(d))));
    peer.send(JSON.stringify({ id: 'peer-1', action: 'eval_js', params: { expression: 'document.title' } }));
    expect(await reply).toEqual({ id: 'peer-1', ok: true, result: { value: 'Title' } });
    ext.close();
    peer.close();
  });

  it('owner answers an action it does not know instead of letting the peer time out', async () => {
    ws = startServer();
    await ws.waitForListening();
    const peer = new WebSocket(`ws://localhost:${port}?role=peer`);
    await new Promise((r) => peer.on('open', r));
    const reply = new Promise<Record<string, unknown>>((r) => peer.on('message', (d) => r(parseFrame(d))));
    peer.send(JSON.stringify({ id: 'peer-9', action: 'from_the_future', params: {} }));
    const got = (await reply) as { id: string; ok: boolean; error: { code: string } };
    expect(got).toMatchObject({ id: 'peer-9', ok: false, error: { code: 'EXTENSION_OUTDATED' } });
    peer.close();
  });

  it('owner reports INVALID_PARAMS when a known action has malformed params', async () => {
    ws = startServer();
    await ws.waitForListening();
    const peer = new WebSocket(`ws://localhost:${port}?role=peer`);
    await new Promise((r) => peer.on('open', r));
    const reply = new Promise<Record<string, unknown>>((r) => peer.on('message', (d) => r(parseFrame(d))));
    peer.send(JSON.stringify({ id: 'peer-10', action: 'click', params: 'x' }));
    const got = (await reply) as { id: string; ok: boolean; error: { code: string } };
    expect(got).toMatchObject({ id: 'peer-10', ok: false, error: { code: 'INVALID_PARAMS' } });
    peer.close();
  });

  it('unwrapPeerEnvelope strips the legacy double wrap only', () => {
    const legacy = { id: 'peer-1', ok: true, result: { id: 'x', ok: true, result: { value: 'T' } } };
    expect(unwrapPeerEnvelope(legacy)).toEqual({ id: 'x', ok: true, result: { value: 'T' } });
    const plain = { id: 'peer-2', ok: true, result: [{ id: 1, title: 't' }] };
    expect(unwrapPeerEnvelope(plain)).toBe(plain);
    const err = { id: 'peer-3', ok: false, error: { code: 'TAB_NOT_ACTIVE', message: 'm' } };
    expect(unwrapPeerEnvelope(err)).toBe(err);
  });
});

describe('extension socket replacement', () => {
  it('closes the old socket with 4000, rejects its pending command, logs "replaced", new socket works', async () => {
    const events: ExtensionEvent[] = [];
    ws = startServer(undefined, (e) => events.push(e));
    await ws.waitForListening();
    const send = makeSendCommand(ws);

    const a = extSocket();
    await new Promise((r) => a.on('open', r));
    const aClosed = new Promise<number>((r) => a.on('close', (code) => r(code)));
    // A never answers: its command stays pending until B replaces it
    // catch now: the rejection lands while we wait for B to open
    const pendingOnA = send('snapshot', {}).then(
      () => null,
      (e: Error) => e,
    );
    await new Promise((r) => setTimeout(r, 20));

    const b = extSocket();
    b.on('message', (data) => {
      const cmd = parseFrame(data);
      if (cmd.action === 'tab_list') b.send(JSON.stringify({ id: cmd.id, ok: true, result: { tabs: [] } }));
    });
    await new Promise((r) => b.on('open', r));

    expect((await pendingOnA)?.message).toMatch(/not connected/i);
    expect(await aClosed).toBe(4000);
    expect(events.filter((e) => e !== 'capabilities')).toEqual(['connected', 'replaced']);
    expect(ws.isExtensionConnected).toBe(true);
    const r = await send('tab_list');
    expect(r.ok).toBe(true);
    b.close();
  });

  it('warns about contention once when clients keep replacing each other', async () => {
    const events: ExtensionEvent[] = [];
    ws = startServer(undefined, (e) => events.push(e));
    await ws.waitForListening();
    const clients: WebSocket[] = [];
    for (let i = 0; i < 5; i++) {
      const c = extSocket();
      await new Promise((r) => c.on('open', r));
      clients.push(c);
    }
    expect(events.filter((e) => e === 'replaced')).toHaveLength(4);
    expect(events.filter((e) => e === 'contention')).toHaveLength(1);
    clients.forEach((c) => c.close());
  });
});

describe('cancellation (R4)', () => {
  /** Fake extension that never answers but records every frame it receives. */
  async function silentExtension(): Promise<{
    client: WebSocket;
    frames: Array<{ id: string; action: string; params: Record<string, unknown> }>;
  }> {
    const client = extSocket();
    const frames: Array<{ id: string; action: string; params: Record<string, unknown> }> = [];
    client.on('message', (d) => frames.push(parseFrame(d)));
    await new Promise((r) => client.on('open', r));
    return { client, frames };
  }

  it('server timeout sends cancel {id} to the extension', async () => {
    ws = startServer(); // 500ms command timeout
    await ws.waitForListening();
    const send = makeSendCommand(ws);
    const { client, frames } = await silentExtension();
    await expect(send('wait_for', { text: 'never' })).rejects.toThrow(/timed out/i);
    await new Promise((r) => setTimeout(r, 30));
    const cmd = frames.find((f) => f.action === 'wait_for')!;
    expect(frames.find((f) => f.action === 'cancel')?.params).toEqual({ id: cmd.id });
    client.close();
  });

  it('MCP abort signal rejects COMMAND_CANCELLED and sends cancel {id}', async () => {
    ws = startServer();
    await ws.waitForListening();
    const send = makeSendCommand(ws);
    const { client, frames } = await silentExtension();
    const ac = new AbortController();
    const p = send('wait_for', { text: 'never' }, { signal: ac.signal });
    await new Promise((r) => setTimeout(r, 20));
    ac.abort();
    await expect(p).rejects.toMatchObject({ code: 'COMMAND_CANCELLED' });
    await new Promise((r) => setTimeout(r, 30));
    const cmd = frames.find((f) => f.action === 'wait_for')!;
    expect(frames.filter((f) => f.action === 'cancel').map((f) => f.params.id)).toEqual([cmd.id]);
    // an already-aborted signal never reaches the extension
    await expect(send('click', { ref: 'e1' }, { signal: ac.signal })).rejects.toMatchObject({
      code: 'COMMAND_CANCELLED',
    });
    expect(frames.some((f) => f.action === 'click')).toBe(false);
    client.close();
  });

  it('two peers using the same command id each get their own answer', async () => {
    ws = startServer();
    await ws.waitForListening();
    const { client, frames } = await silentExtension();
    const dial = async (action: string) => {
      const peer = new WebSocket(`ws://localhost:${port}?role=peer`);
      await new Promise((r) => peer.on('open', r));
      const reply = new Promise<Record<string, unknown>>((r) => peer.on('message', (d) => r(parseFrame(d))));
      peer.send(JSON.stringify({ id: 'same', action, params: {} }));
      await new Promise((r) => setTimeout(r, 20));
      return { peer, reply };
    };
    const a = await dial('wait_for');
    const b = await dial('tab_list');
    for (const f of frames.filter((x) => x.action !== 'apply_config'))
      client.send(JSON.stringify({ id: f.id, ok: true, result: f.action }));
    expect(await a.reply).toMatchObject({ id: 'same', ok: true, result: 'wait_for' });
    expect(await b.reply).toMatchObject({ id: 'same', ok: true, result: 'tab_list' });
    for (const p of [a.peer, b.peer, client]) p.close();
  });

  it('peer cancel frame and peer disconnect cancel the forwarded command', async () => {
    ws = startServer();
    await ws.waitForListening();
    const { client, frames } = await silentExtension();
    const peer = new WebSocket(`ws://localhost:${port}?role=peer`);
    await new Promise((r) => peer.on('open', r));
    const reply = new Promise<Record<string, unknown>>((r) => peer.on('message', (d) => r(parseFrame(d))));
    peer.send(JSON.stringify({ id: 'peer-a', action: 'wait_for', params: {} }));
    await new Promise((r) => setTimeout(r, 20));
    peer.send(JSON.stringify({ id: 'cancel-peer-a', action: 'cancel', params: { id: 'peer-a' } }));
    expect(await reply).toMatchObject({ id: 'peer-a', ok: false, error: { code: 'COMMAND_CANCELLED' } });

    peer.send(JSON.stringify({ id: 'peer-b', action: 'wait_for', params: {} }));
    await new Promise((r) => setTimeout(r, 20));
    peer.close();
    await new Promise((r) => setTimeout(r, 50));
    const cancelled = frames.filter((f) => f.action === 'cancel').map((f) => f.params.id);
    // the ids the extension saw, not the peer's own
    expect(cancelled).toEqual(frames.filter((f) => f.action === 'wait_for').map((f) => f.id));
    expect(cancelled).toHaveLength(2);
    client.close();
  });
});

describe('capabilities handshake (R7)', () => {
  async function server(
    onEvent?: (e: ExtensionEvent, d?: string) => void,
  ): Promise<ReturnType<typeof makeSendCommand>> {
    port = nextPort++;
    ws = new WsServer(port, 'localhost', undefined, 3000, onEvent, undefined, EXPECTED);
    await ws.waitForListening();
    return makeSendCommand(ws);
  }
  const settle = () => new Promise((r) => setTimeout(r, 50));

  it('local clone: extension built from other sources -> EXTENSION_OUTDATED, never reaches it', async () => {
    const events: Array<[ExtensionEvent, string | undefined]> = [];
    const send = await server((e, d) => events.push([e, d]));
    const client = extSocket({ implementationRevision: 'rev-old' });
    const seen = answerAll(client);
    await new Promise((r) => client.on('open', r));
    await settle();
    await expect(send('tab_list')).rejects.toMatchObject({ code: 'EXTENSION_OUTDATED' });
    await expect(send('tab_list')).rejects.toThrow(/revision rev-old.*rev-now/);
    expect(seen).not.toContain('tab_list');
    expect(events.map((e) => e[0])).toContain('outdated');
    client.close();
  });

  it('older extension within the protocol range works; a missing action fails only that command', async () => {
    const send = await server();
    const client = extSocket({
      implementationRevision: 'unknown',
      actions: COMMAND_ACTIONS.filter((a) => a !== 'wait_for'),
    });
    const seen = answerAll(client);
    await new Promise((r) => client.on('open', r));
    await settle();
    expect((await send('tab_list')).ok).toBe(true);
    await expect(send('wait_for', { text: 'x' })).rejects.toThrow(/does not support "wait_for"/);
    expect(seen).not.toContain('wait_for');
    client.close();
  });

  it('extension that needs a newer server -> EXTENSION_OUTDATED telling to update the server', async () => {
    const send = await server();
    const client = extSocket({ protocolVersion: 3, minProtocol: 2 });
    answerAll(client);
    await new Promise((r) => client.on('open', r));
    await settle();
    await expect(send('tab_list')).rejects.toThrow(/update the server/);
    client.close();
  });

  it('extension built before the handshake (no frame) still works as protocol 1', async () => {
    const send = await server();
    const client = new WebSocket(`ws://localhost:${port}`);
    answerAll(client);
    await new Promise((r) => client.on('open', r));
    expect((await send('tab_list')).ok).toBe(true);
    client.close();
  });

  it('matching capabilities -> a capabilities event is logged', async () => {
    const events: ExtensionEvent[] = [];
    const send = await server((e) => events.push(e));
    const client = extSocket();
    answerAll(client);
    await new Promise((r) => client.on('open', r));
    await settle();
    expect((await send('tab_list')).ok).toBe(true);
    expect(events).toEqual(['connected', 'capabilities']);
    client.close();
  });
});
