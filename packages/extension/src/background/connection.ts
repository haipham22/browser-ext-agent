/**
 * WebSocket connection manager for the service worker, kept free of chrome.*
 * so it can be unit-tested with a fake socket factory.
 *
 * Invariants (fix for the 1s "extension connected" loop):
 * - only one connect() runs at a time (in-flight promise is shared);
 * - every handler checks `ws === sock`, so a stale socket can never null out
 *   or reschedule over the live one;
 * - close 4000 (replaced by another client) and 4001 (bad token) do NOT
 *   auto-reconnect — two clients would otherwise kick each other forever.
 */

export const CLOSE_REPLACED = 4000;
export const CLOSE_BAD_TOKEN = 4001;
/** sent on a user switch-off so the server can tell the agent "disabled", not "not connected" (R30) */
export const CLOSE_DISABLED = 4003;

export interface SocketLike {
  readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: { code: number; reason: string; wasClean?: boolean }) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type ConnStatus = 'connected' | 'disconnected' | 'replaced' | 'unauthorized' | 'outdated';

export interface ConnectionDeps {
  createSocket(url: string): SocketLike;
  isEnabled(): Promise<boolean>;
  getEndpoint(): Promise<{ url: string; token: string }>;
  onMessage(raw: string): void;
  onStatus(status: ConnStatus): void;
  /** First frame sent on every open socket — the capabilities handshake (R7). */
  hello?: () => string;
  log: { info(...a: unknown[]): void; warn(...a: unknown[]): void };
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

export interface Connection {
  connect(): Promise<void>;
  disconnect(code?: number, reason?: string): void;
  /** Sends on the live socket; false when not open. */
  send(data: string): boolean;
  readonly socket: SocketLike | null;
}

const MIN_DELAY = 1000;
const MAX_DELAY = 30_000;
/** R41: the server answers a bad token by closing just after the open, so "connected" waits this long (or a first frame) */
export const CONNECTED_CONFIRM_MS = 500;

export function createConnection(deps: ConnectionDeps): Connection {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));

  let ws: SocketLike | null = null;
  let connecting: Promise<void> | null = null;
  let connectingGen = -1;
  // bumped by disconnect(): an in-flight connect started before it must abort
  let generation = 0;
  let timer: unknown = null;
  let delay = MIN_DELAY;

  function alive(): boolean {
    return ws !== null && (ws.readyState === 0 || ws.readyState === 1);
  }

  function scheduleReconnect(): void {
    if (timer !== null) return;
    timer = setTimer(() => {
      timer = null;
      void connect();
    }, delay);
    delay = Math.min(delay * 2, MAX_DELAY);
  }

  async function doConnect(gen: number): Promise<void> {
    if (alive()) return;
    if (!(await deps.isEnabled())) return;
    const { url, token } = await deps.getEndpoint();
    if (gen !== generation || alive()) return;

    let sock: SocketLike;
    try {
      sock = deps.createSocket(`${url}?token=${encodeURIComponent(token)}`);
    } catch {
      scheduleReconnect();
      return;
    }
    ws = sock;

    let confirmed = false;
    let confirmTimer: unknown = null;
    const markConnected = (): void => {
      if (confirmed || ws !== sock) return;
      confirmed = true;
      if (confirmTimer !== null) clearTimer(confirmTimer);
      deps.onStatus('connected');
      deps.log.info('[bea] connected', url);
    };
    sock.onopen = () => {
      if (ws !== sock) return;
      delay = MIN_DELAY;
      if (deps.hello) sock.send(deps.hello());
      confirmTimer = setTimer(markConnected, CONNECTED_CONFIRM_MS);
    };
    sock.onclose = (ev) => {
      if (ws !== sock) return; // stale socket: leave the live one alone
      if (confirmTimer !== null && !confirmed) clearTimer(confirmTimer);
      ws = null;
      deps.log.info('[bea] closed', ev.code, ev.reason, 'wasClean=', ev.wasClean);
      if (ev.code === CLOSE_REPLACED) {
        deps.log.warn(
          '[bea] connection replaced by another client — check for a duplicate extension (unpacked + store) or another Chrome profile with the extension enabled; not reconnecting',
        );
        deps.onStatus('replaced');
        return;
      }
      if (ev.code === CLOSE_BAD_TOKEN) {
        deps.log.warn('[bea] server rejected the token (EXT_TOKEN mismatch); not reconnecting');
        deps.onStatus('unauthorized');
        return;
      }
      deps.onStatus('disconnected');
      scheduleReconnect();
    };
    sock.onmessage = (ev) => {
      if (ws !== sock) return;
      markConnected();
      deps.onMessage(String(ev.data));
    };
    sock.onerror = () => {
      /* onclose follows */
    };
  }

  function connect(): Promise<void> {
    if (connecting) {
      // an in-flight attempt from before a disconnect() will abort; retry after it
      if (connectingGen !== generation) return connecting.then(() => connect());
      return connecting;
    }
    connectingGen = generation;
    const p = doConnect(generation).finally(() => {
      if (connecting === p) connecting = null;
    });
    connecting = p;
    return p;
  }

  function disconnect(code?: number, reason?: string): void {
    generation++;
    delay = MIN_DELAY;
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    const sock = ws;
    ws = null;
    if (sock) {
      // also covers a half-open socket (readyState 0)
      sock.onopen = null;
      sock.onclose = null;
      sock.onmessage = null;
      sock.close(code, reason);
    }
    deps.onStatus('disconnected');
  }

  return {
    connect,
    disconnect,
    send(data) {
      if (ws?.readyState === 1) {
        ws.send(data);
        return true;
      }
      return false;
    },
    get socket() {
      return ws;
    },
  };
}
