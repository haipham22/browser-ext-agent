import { describe, it, expect, vi } from 'vitest';

import {
  createConnection,
  CLOSE_REPLACED,
  CLOSE_BAD_TOKEN,
  CONNECTED_CONFIRM_MS,
  type ConnStatus,
  type SocketLike,
} from '../src/background/connection.js';

class FakeSocket implements SocketLike {
  readyState = 0;
  onopen: SocketLike['onopen'] = null;
  onclose: SocketLike['onclose'] = null;
  onmessage: SocketLike['onmessage'] = null;
  onerror: SocketLike['onerror'] = null;
  sent: string[] = [];
  closed = false;
  constructor(public url: string) {}
  send(d: string): void {
    this.sent.push(d);
  }
  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  serverClose(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code, reason: '' });
  }
}

function setup(enabled = true) {
  const sockets: FakeSocket[] = [];
  const statuses: ConnStatus[] = [];
  // reconnect timers; the R41 "connected" confirm timers are kept apart
  const timers: (() => void)[] = [];
  const confirms: (() => void)[] = [];
  const warn = vi.fn();
  const conn = createConnection({
    createSocket: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    // real awaits so two connect() calls interleave like in the SW
    isEnabled: () => Promise.resolve(enabled),
    getEndpoint: () => Promise.resolve({ url: 'ws://h:1', token: 't k' }),
    onMessage: () => {},
    onStatus: (s) => statuses.push(s),
    log: { info: () => {}, warn },
    setTimer: (fn, ms) => {
      (ms === CONNECTED_CONFIRM_MS ? confirms : timers).push(fn);
      return fn;
    },
    clearTimer: (t) => {
      for (const list of [timers, confirms]) {
        const i = list.indexOf(t as () => void);
        if (i >= 0) list.splice(i, 1);
      }
    },
  });
  return { conn, sockets, statuses, timers, confirms, warn };
}

describe('capabilities hello (R7)', () => {
  it('sends hello() as the first frame on every open, before reporting connected', async () => {
    const sockets: FakeSocket[] = [];
    let sentAtConnected = -1;
    const conn = createConnection({
      createSocket: (url) => {
        const s = new FakeSocket(url);
        sockets.push(s);
        return s;
      },
      isEnabled: () => Promise.resolve(true),
      getEndpoint: () => Promise.resolve({ url: 'ws://h:1', token: '' }),
      onMessage: () => {},
      onStatus: (s) => {
        if (s === 'connected') sentAtConnected = sockets[0]!.sent.length;
      },
      log: { info: () => {}, warn: () => {} },
      hello: () => '{"type":"capabilities"}',
    });
    await conn.connect();
    sockets[0]!.open();
    sockets[0]!.onmessage?.({ data: '{}' }); // a first server frame confirms at once (R41)
    expect(sockets[0]!.sent).toEqual(['{"type":"capabilities"}']);
    expect(sentAtConnected).toBe(1);
  });
});

describe('R41 connected only once the server kept the socket', () => {
  it('a bad-token close right after open never reports connected', async () => {
    const { conn, sockets, statuses, confirms } = setup();
    await conn.connect();
    sockets[0]!.open();
    sockets[0]!.serverClose(CLOSE_BAD_TOKEN);
    expect(confirms).toHaveLength(0);
    expect(statuses).not.toContain('connected');
    expect(statuses.at(-1)).toBe('unauthorized');
  });

  it('connected after the confirm delay or the first frame, once', async () => {
    const { conn, sockets, statuses, confirms } = setup();
    await conn.connect();
    sockets[0]!.open();
    expect(statuses).not.toContain('connected');
    confirms.shift()!();
    sockets[0]!.onmessage?.({ data: '{}' });
    expect(statuses.filter((s) => s === 'connected')).toHaveLength(1);
  });
});

describe('createConnection', () => {
  it('concurrent connect() calls open exactly one socket', async () => {
    const { conn, sockets } = setup();
    await Promise.all([conn.connect(), conn.connect(), conn.connect()]);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toBe('ws://h:1?token=t%20k');
  });

  it('a stale socket closing does not null the live one nor schedule a reconnect', async () => {
    const { conn, sockets, timers } = setup();
    await conn.connect();
    const first = sockets[0]!;
    first.open();
    conn.disconnect();
    await conn.connect();
    const second = sockets[1]!;
    second.open();
    // late close event of the first socket (handlers were detached, call directly)
    first.serverClose(1006);
    expect(conn.socket).toBe(second);
    expect(timers).toHaveLength(0);
  });

  it('stale handlers captured before replacement are ignored', async () => {
    const { conn, sockets, timers } = setup();
    await conn.connect();
    const first = sockets[0]!;
    const staleOnClose = first.onclose!;
    first.open();
    first.serverClose(1006); // normal drop -> reconnect scheduled
    expect(timers).toHaveLength(1);
    timers.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    const second = sockets[1]!;
    second.open();
    staleOnClose({ code: 1006, reason: '' });
    expect(conn.socket).toBe(second);
    expect(timers).toHaveLength(0);
  });

  it('close 4000 (replaced) does not reconnect and warns', async () => {
    const { conn, sockets, statuses, timers, warn } = setup();
    await conn.connect();
    sockets[0]!.open();
    sockets[0]!.serverClose(CLOSE_REPLACED);
    expect(timers).toHaveLength(0);
    expect(statuses.at(-1)).toBe('replaced');
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/another client/));
    expect(conn.socket).toBeNull();
  });

  it('close 4001 (bad token) does not reconnect', async () => {
    const { conn, sockets, statuses, timers } = setup();
    await conn.connect();
    sockets[0]!.open();
    sockets[0]!.serverClose(CLOSE_BAD_TOKEN);
    expect(timers).toHaveLength(0);
    expect(statuses.at(-1)).toBe('unauthorized');
  });

  it('disconnect() closes a half-open socket (readyState 0)', async () => {
    const { conn, sockets } = setup();
    await conn.connect();
    expect(sockets[0]!.readyState).toBe(0);
    conn.disconnect();
    expect(sockets[0]!.closed).toBe(true);
    expect(conn.socket).toBeNull();
  });

  it('disconnect() during an in-flight connect aborts it; a later connect still opens', async () => {
    const { conn, sockets } = setup();
    const p = conn.connect();
    conn.disconnect();
    const q = conn.connect();
    await Promise.all([p, q]);
    expect(sockets).toHaveLength(1);
    expect(conn.socket).toBe(sockets[0]);
  });

  it('does nothing when disabled', async () => {
    const { conn, sockets } = setup(false);
    await conn.connect();
    expect(sockets).toHaveLength(0);
  });
});
