import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createOwnerFailover } from '../src/owner-failover.js';
import { DEFAULT_SECRET_CONFIG } from '../src/secret-config.js';
import {
  CLOSE_BAD_TOKEN,
  CLOSE_HANDOVER,
  HANDOVER_TO_PROXY_DELAY_MS,
  MAX_PROXY_FAILURES,
  TOKEN_REJECTED_RETRY_MS,
  nextAttemptDelay,
  type createPeerClient,
} from '../src/peer-client.js';
import { TOKEN_REJECTED_ERROR } from '../src/proxy-log.js';
import { log } from '../src/log.js';
import type { WsServer } from '../src/ws-server.js';

type Hooks = Parameters<typeof createPeerClient>[1];

/** Fake WsServer: `listen` decides whether this bind wins the port; dispatch answers with the action. */
function fakeWs(listen: boolean) {
  return {
    waitForListening: vi.fn(() => (listen ? Promise.resolve() : Promise.reject(new Error('EADDRINUSE')))),
    close: vi.fn(),
    setSecretConfig: vi.fn(),
    endSession: vi.fn(),
    dispatch: vi.fn((cmd: { id: string; action: string }, done: (r: unknown) => void) =>
      done({ id: cmd.id, ok: true, result: `ws:${cmd.action}` }),
    ),
  };
}

function setup(binds: boolean[]) {
  const wss: Array<ReturnType<typeof fakeWs>> = [];
  const yielded: Array<() => void> = [];
  const peers: Array<{
    url: string;
    hooks: Hooks;
    client: { send: ReturnType<typeof vi.fn>; ownerVersion: string | null };
  }> = [];
  const failover = createOwnerFailover({
    cfg: { host: 'localhost', port: 8765, extToken: 'tok', http: false },
    secretConfig: DEFAULT_SECRET_CONFIG,
    makeWs: (onYielded) => {
      const ws = fakeWs(binds[wss.length] ?? false);
      wss.push(ws);
      yielded.push(onYielded);
      return ws as unknown as WsServer;
    },
    createPeerClient: (url: string, hooks: Hooks) => {
      const client = {
        send: vi.fn(() => Promise.resolve({ result: 'peer' })),
        ownerVersion: '9.9.9' as string | null,
        isOpen: true,
        close: vi.fn(),
      };
      peers.push({ url, hooks, client });
      return client;
    },
  });
  return { failover, wss, yielded, peers };
}

/** Let the becomeOwner → waitForListening → becomeProxy promise chain settle. */
const flush = () => vi.advanceTimersByTimeAsync(0);

describe('owner / proxy failover (D23, D59, D60)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(log, 'info').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('binds as owner and sends through the ws bridge', async () => {
    const { failover, wss, peers } = setup([true]);
    await failover.start();
    expect(wss).toHaveLength(1);
    expect(wss[0]!.setSecretConfig).toHaveBeenCalledWith(DEFAULT_SECRET_CONFIG);
    await expect(failover.send('tab_list')).resolves.toMatchObject({ result: 'ws:tab_list' });
    expect(peers).toHaveLength(0);
    // the stdio agent is a session of its own; an HTTP one keeps its tag
    const sessionOf = (n: number) =>
      (wss[0]!.dispatch.mock.calls[n]![0] as { params?: { session?: unknown } }).params?.session;
    expect(sessionOf(0)).toMatch(/^[0-9a-f]{12}$/);
    await failover.send('tab_list', { session: 'http1' });
    expect(sessionOf(1)).toBe('http1');
    failover.endSession('s1');
    expect(wss[0]!.endSession).toHaveBeenCalledWith('s1');
    failover.close();
    expect(wss[0]!.close).toHaveBeenCalled();
  });

  it('port taken → proxy: fails cleanly before open, forwards to the peer after', async () => {
    const { failover, wss, peers } = setup([false]);
    const started = failover.start();
    await flush();
    expect(wss[0]!.close).toHaveBeenCalled();
    expect(peers).toHaveLength(1);
    await expect(failover.send('tab_list')).rejects.toThrow(/EXTENSION_NOT_CONNECTED: port \d+ is taken/);
    peers[0]!.hooks.onOpen();
    await started;
    await expect(failover.send('tab_list')).resolves.toEqual({ result: 'peer' });
    expect(peers[0]!.client.send).toHaveBeenCalledWith('tab_list', undefined, undefined);
  });

  it('a handover close binds the port at once', async () => {
    const { failover, wss, peers } = setup([false, true]);
    void failover.start();
    await flush();
    peers[0]!.hooks.onOpen();
    peers[0]!.hooks.onClose(true, CLOSE_HANDOVER);
    expect(wss).toHaveLength(2);
    await flush();
    await expect(failover.send('tab_list')).resolves.toMatchObject({ result: 'ws:tab_list' });
  });

  it('a port handed over but still taken (Docker publishes it) is not asked for again', async () => {
    const { failover, peers } = setup([false, false]);
    void failover.start();
    await flush();
    expect(peers[0]!.url).toContain('version=');
    peers[0]!.hooks.onOpen();
    peers[0]!.hooks.onClose(true, CLOSE_HANDOVER);
    await flush();
    expect(peers).toHaveLength(2);
    expect(peers[1]!.url).not.toContain('version=');
  });

  it('a rejected token fails tool calls, is logged once, and retries slowly', async () => {
    const error = vi.spyOn(log, 'error').mockImplementation(() => {});
    const { failover, wss, peers } = setup([false, false, false]);
    void failover.start();
    await flush();
    peers[0]!.hooks.onClose(true, CLOSE_BAD_TOKEN);
    await expect(failover.send('tab_list')).rejects.toThrow(TOKEN_REJECTED_ERROR);
    expect(wss).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(TOKEN_REJECTED_RETRY_MS - 1);
    expect(wss).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(wss).toHaveLength(2);
    expect(peers).toHaveLength(2);
    peers[1]!.hooks.onClose(true, CLOSE_BAD_TOKEN);
    await expect(failover.send('tab_list')).rejects.toThrow(TOKEN_REJECTED_ERROR);
    expect(error.mock.calls.filter(([m]) => m.includes('rejected this server'))).toHaveLength(1);
  });

  it('an owner that never answers backs off per nextAttemptDelay, then gives up', async () => {
    const error = vi.spyOn(log, 'error').mockImplementation(() => {});
    vi.spyOn(log, 'warn').mockImplementation(() => {});
    const { failover, peers } = setup([]);
    void failover.start();
    await flush();
    for (let failures = 1; failures <= MAX_PROXY_FAILURES; failures++) {
      expect(peers).toHaveLength(failures);
      peers[failures - 1]!.hooks.onClose(false);
      const delay = nextAttemptDelay(failures, false);
      if (delay === null) break;
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(peers).toHaveLength(failures);
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(peers).toHaveLength(MAX_PROXY_FAILURES);
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/^giving up: .* after 8 attempts/));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(peers).toHaveLength(MAX_PROXY_FAILURES);
    await expect(failover.send('tab_list')).rejects.toThrow(/EXTENSION_NOT_CONNECTED: port \d+ is taken/);
  });

  it('an owner that yields to a newer peer becomes its proxy after the handover delay', async () => {
    vi.spyOn(log, 'warn').mockImplementation(() => {});
    const { failover, yielded, peers } = setup([true]);
    await failover.start();
    yielded[0]!();
    await vi.advanceTimersByTimeAsync(HANDOVER_TO_PROXY_DELAY_MS - 1);
    expect(peers).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(peers).toHaveLength(1);
    await expect(failover.send('tab_list')).rejects.toThrow(/EXTENSION_NOT_CONNECTED: port \d+ is taken/);
    peers[0]!.hooks.onOpen();
    await expect(failover.send('tab_list')).resolves.toEqual({ result: 'peer' });
  });
});
