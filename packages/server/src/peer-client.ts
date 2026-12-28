import { randomUUID } from 'node:crypto';

import { WebSocket } from 'ws';

import type { SendOptions } from './bridge.js';
import { unwrapPeerEnvelope } from './peer-envelope.js';

export type PeerSend = (
  action: string,
  params?: Record<string, unknown>,
  opts?: SendOptions,
) => Promise<{ result?: unknown }>;

/**
 * Host a proxy dials to reach the owner (B3): a wildcard bind answers on
 * loopback, a specific address only on itself (a LAN IP bind is NOT reachable
 * via localhost). IPv6 literals need brackets in a URL.
 */
export function ownerDialHost(bindHost: string): string {
  if (bindHost === '' || bindHost === '0.0.0.0' || bindHost === '::') return 'localhost';
  return bindHost.includes(':') && !bindHost.startsWith('[') ? `[${bindHost}]` : bindHost;
}

export function peerUrl(bindHost: string, port: number, token?: string, version?: string, http?: boolean): string {
  // a peer carries the token like the extension — the owner refuses it otherwise (D13);
  // version+http advertise the handshake an owner may yield the port on (D60)
  const parts = ['role=peer'];
  if (token) parts.push(`token=${encodeURIComponent(token)}`);
  if (version) parts.push(`version=${encodeURIComponent(version)}`);
  if (http !== undefined) parts.push(`http=${http ? 1 : 0}`);
  return `ws://${ownerDialHost(bindHost)}:${port}/?${parts.join('&')}`;
}

/**
 * True when `peer` is strictly newer than `own` (x.y.z semver compare, D60).
 * Equal versions never yield, an unparseable side never yields — an owner
 * that cannot compare keeps the port.
 */
export function isNewerVersion(peer: string, own: string): boolean {
  const triple = (v: string): [number, number, number] | null => {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const p = triple(peer);
  const o = triple(own);
  if (!p || !o) return false;
  for (let i = 0; i < 3; i++) {
    if (p[i] !== o[i]) return p[i]! > o[i]!;
  }
  return false;
}

export interface PeerClient {
  send: PeerSend;
  readonly isOpen: boolean;
  /** The owner's version from the handshake ack; null while it has not answered (D60). */
  readonly ownerVersion: string | null;
  close(): void;
}

interface Pending {
  resolve: (r: { result?: unknown }) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

const notConnected = (detail: string): Error => new Error(`EXTENSION_NOT_CONNECTED: ${detail}`);

/**
 * Proxy-mode link to the owner server (D23). Every request waiting on the
 * owner is rejected at once when the link closes (B4) — the owner cannot
 * answer it any more — and a send on a closed link fails immediately.
 */
export function createPeerClient(
  url: string,
  hooks: { onOpen(): void; onClose(wasOpen: boolean, code?: number): void },
  timeoutMs = 30_000,
): PeerClient {
  const peer = new WebSocket(url);
  const pending = new Map<string, Pending>();
  let open = false;
  let closed = false;
  let ownerVersion: string | null = null;

  peer.on('message', (data: unknown) => {
    let r: {
      id?: string;
      result?: unknown;
      ok?: boolean;
      error?: { code: string; message: string };
      type?: string;
      version?: string;
    };
    try {
      r = JSON.parse(String(data)) as typeof r;
    } catch {
      return;
    }
    if (r.type === OWNER_VERSION_FRAME && typeof r.version === 'string') {
      ownerVersion = r.version; // the owner answered the handshake — it evaluated us (D60)
      return;
    }
    const entry = r.id ? pending.get(r.id) : undefined;
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(r.id!);
    const inner = unwrapPeerEnvelope(r);
    if (inner.ok) entry.resolve({ result: inner.result });
    else {
      const { code, message } = inner.error ?? { code: 'COMMAND_TIMEOUT', message: 'peer error' };
      // owners send "CODE: detail" or just the detail
      entry.reject(new Error(message === code || message.startsWith(`${code}:`) ? message : `${code}: ${message}`));
    }
  });
  peer.on('open', () => {
    open = true;
    hooks.onOpen();
  });
  peer.on('close', (code: number) => {
    if (closed) return;
    closed = true;
    const wasOpen = open;
    open = false;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(notConnected('the owner server went away'));
    }
    pending.clear();
    hooks.onClose(wasOpen, code);
  });
  peer.on('error', () => {
    // 'close' follows every error — cleanup happens there
  });

  const send: PeerSend = (action, params = {}, opts = {}) => {
    if (!open || peer.readyState !== WebSocket.OPEN) return Promise.reject(notConnected('no link to the owner server'));
    // unique across proxies: the owner keys its pending map by this id
    const id = `peer-${randomUUID()}`;
    const { signal, run } = opts;
    // the owner waits opts.timeoutMs for the extension; this side waits a little longer so the owner's answer arrives first
    const ownerTimeout = opts.timeoutMs;
    if (signal?.aborted)
      return Promise.reject(new Error('COMMAND_CANCELLED: aborted before it was sent (not performed)'));
    return new Promise<{ result?: unknown }>((resolve, reject) => {
      // owner cancels on the extension side and answers COMMAND_CANCELLED (R4)
      const cancel = (): void => {
        if (peer.readyState === WebSocket.OPEN)
          peer.send(JSON.stringify({ id: `cancel-${id}`, action: 'cancel', params: { id } }));
      };
      signal?.addEventListener('abort', cancel, { once: true });
      const settle = (): void => signal?.removeEventListener('abort', cancel);
      const timer = setTimeout(
        () => {
          pending.delete(id);
          settle();
          cancel();
          reject(new Error('COMMAND_TIMEOUT: peer request timed out'));
        },
        ownerTimeout ? ownerTimeout + 2_000 : timeoutMs,
      );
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
      peer.send(
        JSON.stringify({
          id,
          action,
          params,
          ...(run ? { run } : {}),
          ...(ownerTimeout ? { timeoutMs: ownerTimeout } : {}),
        }),
      );
    });
  };

  return {
    send,
    get isOpen() {
      return open;
    },
    get ownerVersion() {
      return ownerVersion;
    },
    close: () => peer.close(),
  };
}

/** Delay before the next owner/proxy attempt; null = give up (B3). */
export function nextAttemptDelay(failures: number, wasOpen: boolean): number | null {
  if (wasOpen) return 2_000; // the owner died: take over quickly
  if (failures >= MAX_PROXY_FAILURES) return null;
  return Math.min(2_000 * 2 ** Math.max(0, failures - 1), 30_000);
}

export const MAX_PROXY_FAILURES = 8;

/** Close code the owner sends on a token mismatch (same as the extension's, D30). */
export const CLOSE_BAD_TOKEN = 4001;
/** An owner that rejects our token is alive: retry slowly, only to take the port if it dies (D59). */
export const TOKEN_REJECTED_RETRY_MS = 30_000;

/** Close code the owner sends to a peer when it yields the port to it (a newer server takes over, D60). */
export const CLOSE_HANDOVER = 4002;
/** Frame type answering a peer's ?version= — lets a newer peer tell "declined" from "owner too old to answer" (D60). */
export const OWNER_VERSION_FRAME = 'owner_version';
/** How long a peer waits for the handshake answer / a handover before advising about an old owner (D60). */
export const HANDOVER_ACK_WAIT_MS = 2_000;
/** After a yield the old owner waits this long before becoming a proxy of the newcomer (D60). */
export const HANDOVER_TO_PROXY_DELAY_MS = 1_000;
