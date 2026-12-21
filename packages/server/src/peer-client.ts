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

export function peerUrl(bindHost: string, port: number, token?: string): string {
  // a peer carries the token like the extension — the owner refuses it otherwise (D13)
  const auth = token ? `&token=${encodeURIComponent(token)}` : '';
  return `ws://${ownerDialHost(bindHost)}:${port}/?role=peer${auth}`;
}

export interface PeerClient {
  send: PeerSend;
  readonly isOpen: boolean;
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
    if (signal?.aborted) return Promise.reject(new Error('COMMAND_CANCELLED'));
    return new Promise<{ result?: unknown }>((resolve, reject) => {
      // owner cancels on the extension side and answers COMMAND_CANCELLED (R4)
      const cancel = (): void => {
        if (peer.readyState === WebSocket.OPEN) peer.send(JSON.stringify({ id: `cancel-${id}`, action: 'cancel', params: { id } }));
      };
      signal?.addEventListener('abort', cancel, { once: true });
      const settle = (): void => signal?.removeEventListener('abort', cancel);
      const timer = setTimeout(() => {
        pending.delete(id);
        settle();
        cancel();
        reject(new Error('COMMAND_TIMEOUT: peer request timed out'));
      }, timeoutMs);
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
      peer.send(JSON.stringify({ id, action, params, ...(run ? { run } : {}) }));
    });
  };

  return {
    send,
    get isOpen() {
      return open;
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
