import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import { COMMAND_ACTIONS, capabilitiesFrame } from '@haipham22/browser-ext-agent-shared';
import { WsServer } from '../src/ws-server.js';
import { parseFrame } from './parse-frame.js';

const EXPECTED = () => ({ protocolVersion: 1, minExtensionProtocol: 1, expectedRevision: 'rev-now' });
let port = 19240;
let ws: WsServer | undefined;

afterEach(() => {
  ws?.close();
  ws = undefined;
});

async function start(): Promise<WsServer> {
  port++;
  ws = new WsServer(port, 'localhost', undefined, 500, () => {}, undefined, EXPECTED);
  await ws.waitForListening();
  return ws;
}

function fail(server: WsServer): Promise<string> {
  return new Promise((resolve) =>
    server.dispatch(
      { id: 'c1', action: 'snapshot', params: {} },
      () => resolve('ok'),
      (e) => resolve(e.message),
    ),
  );
}

describe('extension status the agent and the popup can act on', () => {
  it('R28: an outdated extension is told why its calls fail (once)', async () => {
    const server = await start();
    const ext = new WebSocket(`ws://localhost:${port}/`);
    const frames: Array<{ action?: string; params?: { issue?: string } }> = [];
    ext.on('message', (d) => frames.push(parseFrame(d)));
    ext.on('open', () => ext.send(JSON.stringify(capabilitiesFrame('rev-old', COMMAND_ACTIONS))));
    while (!server.isExtensionConnected) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 100));
    expect(await fail(server)).toMatch(/^EXTENSION_OUTDATED/);
    await fail(server);
    await new Promise((r) => setTimeout(r, 50));
    const compat = frames.filter((f) => f.action === 'compat_status');
    expect(compat).toHaveLength(1);
    expect(compat[0]!.params!.issue).toMatch(/rev-old/);
    ext.close();
  });

  it('R30: a user switch-off (close 4003) reads EXTENSION_NOT_ENABLED, a lost socket EXTENSION_NOT_CONNECTED', async () => {
    const server = await start();
    const ext = new WebSocket(`ws://localhost:${port}/`);
    ext.on('open', () => ext.send(JSON.stringify(capabilitiesFrame('rev-now', COMMAND_ACTIONS))));
    while (!server.isExtensionConnected) await new Promise((r) => setTimeout(r, 10));
    ext.close(4003, 'disabled by user');
    while (server.isExtensionConnected) await new Promise((r) => setTimeout(r, 10));
    expect(await fail(server)).toMatch(/^EXTENSION_NOT_ENABLED: the user switched the extension off/);
    const ext2 = new WebSocket(`ws://localhost:${port}/`);
    ext2.on('open', () => ext2.send(JSON.stringify(capabilitiesFrame('rev-now', COMMAND_ACTIONS))));
    while (!server.isExtensionConnected) await new Promise((r) => setTimeout(r, 10));
    ext2.terminate();
    while (server.isExtensionConnected) await new Promise((r) => setTimeout(r, 10));
    expect(await fail(server)).toMatch(/^EXTENSION_NOT_CONNECTED/);
  });
});
