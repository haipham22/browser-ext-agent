import { describe, it, expect, afterEach } from 'vitest';
import { WebSocket } from 'ws';

import { WsServer } from '../src/ws-server.js';
import {
  CLOSE_BAD_TOKEN,
  CLOSE_HANDOVER,
  createPeerClient,
  isNewerVersion,
  peerUrl,
  type PeerClient,
} from '../src/peer-client.js';
import { COMMAND_ACTIONS, capabilitiesFrame } from '@haipham22/browser-ext-agent-shared';

const EXPECTED = () => ({ protocolVersion: 1, minExtensionProtocol: 1, expectedRevision: 'rev-now' });
let nextPort = 19120;
let port = nextPort;
let ws: WsServer | undefined;
const clients: PeerClient[] = [];

afterEach(() => {
  ws?.close();
  ws = undefined;
  for (const c of clients.splice(0)) c.close();
});

interface OwnerOpts {
  token?: string;
  ownerVersion?: string;
  ownerHttp?: boolean;
}

async function start(opts: OwnerOpts = {}): Promise<{ yields: () => number }> {
  port = nextPort++;
  let yields = 0;
  ws = new WsServer(port, 'localhost', opts.token, 500, () => {}, undefined, EXPECTED, {
    ownerVersion: opts.ownerVersion,
    ownerHttp: opts.ownerHttp,
    onYielded: () => yields++,
  });
  await ws.waitForListening();
  return { yields: () => yields };
}

/**
 * Fake extension slot: a Node client sends no Origin, so the upgrade is allowed
 * (D50). The token rides the query like the real extension's.
 */
async function attachExtension(token?: string): Promise<{ socket: WebSocket; closeCode: Promise<number | undefined> }> {
  const ext = new WebSocket(`ws://localhost:${port}/${token ? `?token=${encodeURIComponent(token)}` : ''}`);
  let resolveClose!: (code: number | undefined) => void;
  const closeCode = new Promise<number | undefined>((r) => (resolveClose = r));
  ext.on('open', () => ext.send(JSON.stringify(capabilitiesFrame('rev-now', COMMAND_ACTIONS))));
  ext.on('close', (code) => resolveClose(code));
  ext.on('error', () => {});
  while (!ws!.isExtensionConnected) await new Promise((r) => setTimeout(r, 10));
  return { socket: ext, closeCode };
}

/**
 * Connect as a peer; resolves on open — or at once on a close-before-open
 * (the released port of a yielded owner refuses the connection, D60) — and
 * `close` settles when the link closes, with the owner's close code.
 */
async function connectPeer(
  token?: string,
  version?: string,
  http?: boolean,
): Promise<{ client: PeerClient; opened: boolean; close: Promise<{ code?: number }> }> {
  return new Promise((resolve) => {
    let resolveClose!: (c: { code?: number }) => void;
    const close = new Promise<{ code?: number }>((r) => (resolveClose = r));
    const client = createPeerClient(peerUrl('localhost', port, token, version, http), {
      onOpen: () => resolve({ client, opened: true, close }),
      onClose: (_wasOpen, code) => {
        resolveClose({ code });
        resolve({ client, opened: false, close }); // never opened: nothing to wait for
      },
    });
    clients.push(client);
  });
}

describe('D60 — version compare', () => {
  it('strictly newer only: equal, older and unparseable versions never yield', () => {
    expect(isNewerVersion('0.5.1', '0.5.0')).toBe(true);
    expect(isNewerVersion('1.0.0', '0.99.9')).toBe(true);
    expect(isNewerVersion('0.6.0-beta.1', '0.5.9')).toBe(true);
    expect(isNewerVersion('0.5.0', '0.5.0')).toBe(false);
    expect(isNewerVersion('0.5.0', '0.5.1')).toBe(false);
    expect(isNewerVersion('0.4.9', '0.5.0')).toBe(false);
    expect(isNewerVersion('garbage', '0.5.0')).toBe(false);
    expect(isNewerVersion('0.5.1', '')).toBe(false);
  });

  it('peerUrl carries version+http only when given (older peers keep the plain URL)', () => {
    expect(peerUrl('192.168.1.5', 8765, 'a b')).toBe('ws://192.168.1.5:8765/?role=peer&token=a%20b');
    expect(peerUrl('localhost', 8765, undefined, '0.5.1', false)).toBe(
      'ws://localhost:8765/?role=peer&version=0.5.1&http=0',
    );
    expect(peerUrl('localhost', 8765, 't', '0.5.1', true)).toBe(
      'ws://localhost:8765/?role=peer&token=t&version=0.5.1&http=1',
    );
  });
});

describe('D60 — a strictly newer peer takes the port', () => {
  it('owner yields: peer gets 4002, extension socket closes with 1012, listener released', async () => {
    await start({ ownerVersion: '0.5.0' });
    const ext = await attachExtension();
    const peer = await connectPeer(undefined, '0.5.1', false);
    expect(peer.opened).toBe(true); // the upgrade succeeded before the yield close
    expect((await peer.close).code).toBe(CLOSE_HANDOVER);
    expect(await ext.closeCode).toBe(1012);
    expect(ws!.listening).toBe(false);
    expect(ws!.isExtensionConnected).toBe(false);
  });

  it('onYielded fires exactly once; the yielded owner refuses further handovers', async () => {
    const owner = await start({ ownerVersion: '0.5.0' });
    // equal version: no yield, but the peer learns the owner's version from the ack frame
    const equal = await connectPeer(undefined, '0.5.0', false);
    await new Promise((r) => setTimeout(r, 50));
    expect(equal.client.ownerVersion).toBe('0.5.0');
    expect(ws!.listening).toBe(true);
    expect(owner.yields()).toBe(0);
    // now a strictly newer peer: yield, exactly one onYielded, port released
    const newer = await connectPeer(undefined, '0.5.1', true);
    expect((await newer.close).code).toBe(CLOSE_HANDOVER);
    expect(owner.yields()).toBe(1);
    expect(ws!.listening).toBe(false);
    // a connection to the released port cannot even open, let alone hand over again
    const late = await connectPeer(undefined, '9.9.9', true);
    expect(late.opened).toBe(false);
    expect((await late.close).code).not.toBe(CLOSE_HANDOVER);
    expect(owner.yields()).toBe(1);
  });
});

describe('the owner', () => {
  it('sends its other proxies away when it yields, so they find the new owner', async () => {
    await start({ ownerVersion: '0.5.0' });
    const other = await connectPeer(undefined, '0.5.0', false);
    await connectPeer(undefined, '0.5.1', false);
    expect((await other.close).code).toBe(1012);
  });

  it('bound to localhost answers on 127.0.0.1 and on ::1, and frees both', async () => {
    await start();
    const status = async (host: string) => (await fetch(`http://${host}:${port}/`).catch(() => undefined))?.status;
    await expect.poll(async () => [await status('127.0.0.1'), await status('[::1]')]).toEqual([404, 404]);
    ws!.close();
    await expect.poll(async () => [await status('127.0.0.1'), await status('[::1]')]).toEqual([undefined, undefined]);
  });
});

describe('D60 — no yield', () => {
  it('an older peer stays a plain proxy (current behavior preserved)', async () => {
    await start({ ownerVersion: '0.5.1' });
    const peer = await connectPeer(undefined, '0.5.0', false);
    await new Promise((r) => setTimeout(r, 50));
    expect(peer.opened).toBe(true);
    expect(ws!.listening).toBe(true);
    // an old peer (no version param at all) is unaffected too
    const silent = await connectPeer();
    await new Promise((r) => setTimeout(r, 50));
    expect(silent.opened).toBe(true);
    expect(ws!.listening).toBe(true);
  });

  it('an --http owner does not yield to a stdio (http=0) peer, but does to an http=1 one', async () => {
    await start({ ownerVersion: '0.5.0', ownerHttp: true });
    const stdio = await connectPeer(undefined, '0.5.1', false);
    await new Promise((r) => setTimeout(r, 50));
    expect(stdio.opened).toBe(true);
    expect(ws!.listening).toBe(true);
    const http = await connectPeer(undefined, '0.5.2', true);
    expect((await http.close).code).toBe(CLOSE_HANDOVER);
    expect(ws!.listening).toBe(false);
  });

  it('a peer that failed the token check can never trigger a handover', async () => {
    await start({ token: 'owner-secret', ownerVersion: '0.5.0' });
    const ext = await attachExtension('owner-secret');
    const intruder = await connectPeer('wrong', '9.9.9', true);
    const noToken = await connectPeer(undefined, '9.9.9', true);
    expect((await intruder.close).code).toBe(CLOSE_BAD_TOKEN);
    expect((await noToken.close).code).toBe(CLOSE_BAD_TOKEN);
    await new Promise((r) => setTimeout(r, 50));
    expect(ws!.listening).toBe(true);
    expect(ws!.isExtensionConnected).toBe(true);
    expect(ext.socket.readyState).toBe(WebSocket.OPEN);
  });
});
