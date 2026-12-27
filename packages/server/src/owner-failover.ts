import { randomBytes } from 'node:crypto';

import type { WsServer } from './ws-server.js';
import { makeSendCommand, toExtError, type SendOptions } from './bridge.js';
import {
  CLOSE_BAD_TOKEN,
  CLOSE_HANDOVER,
  HANDOVER_ACK_WAIT_MS,
  HANDOVER_TO_PROXY_DELAY_MS,
  TOKEN_REJECTED_RETRY_MS,
  createPeerClient,
  nextAttemptDelay,
  ownerDialHost,
  peerUrl,
} from './peer-client.js';
import type { SecretConfig } from '@haipham22/browser-ext-agent-shared';
import { MCP_HTTP_PATH } from './mcp-http.js';
import { log } from './log.js';
import {
  TOKEN_REJECTED_ERROR,
  givingUp,
  handedOver,
  httpNotServed,
  oldOwner,
  proxyMode,
  tokenRejected as logTokenRejected,
  unreachable,
} from './proxy-log.js';
import { pkgVersion } from './startup-log.js';

export type SendFn = (
  action: string,
  params?: Record<string, unknown>,
  opts?: SendOptions,
) => Promise<{ result?: unknown }>;

/** stdio gives no session id: its one agent is this process. */
const STDIO_SESSION = randomBytes(6).toString('hex');

export interface OwnerFailoverDeps {
  cfg: { host: string; port: number; extToken?: string; http: boolean };
  secretConfig: SecretConfig;
  /** Builds the owner's WsServer; `onYielded` fires when it hands the port to a newer peer (D60). */
  makeWs(onYielded: () => void): WsServer;
  /** this process now holds the port: only then do the addresses in the banner lead here */
  onListening?: () => void;
  createPeerClient?: typeof createPeerClient;
}

/**
 * Multi-session (D23): multiple Claude sessions spawn servers concurrently — only ONE
 * process holds the port and connects to the extension (owner); the rest run in
 * proxy mode, forwarding commands over WS to the owner. If owner dies, a proxy
 * promotes itself to owner and the extension reconnects within backoff.
 */
export function createOwnerFailover(deps: OwnerFailoverDeps) {
  const { cfg, secretConfig } = deps;
  const dialPeer = deps.createPeerClient ?? createPeerClient;
  const transport: { send: SendFn; ws: WsServer | null } = {
    send: () => Promise.resolve({}),
    ws: null,
  };

  function becomeOwner(): void {
    transport.ws = deps.makeWs(() => {
      log.warn('a newer browser-ext-agent took the port — this session stays alive as a proxy of it');
      // give the newcomer time to bind and the extension to hop over first
      setTimeout(() => void becomeProxy(), HANDOVER_TO_PROXY_DELAY_MS);
    });
    transport.ws.setSecretConfig(secretConfig);
    const send = makeSendCommand(transport.ws) as unknown as SendFn;
    // only as the owner: behind another server its peer socket is the session, and that owner releases its tabs
    transport.send = (action, params, opts) =>
      send(action, { ...params, session: params?.session ?? STDIO_SESSION }, opts);
  }

  const ownerGone: SendFn = () =>
    Promise.reject(
      new Error(
        `EXTENSION_NOT_CONNECTED: the server that held port ${cfg.port} just closed, this one is reconnecting — try again in a few seconds (not performed)`,
      ),
    );
  const noOwner: SendFn = () =>
    Promise.reject(
      new Error(
        `EXTENSION_NOT_CONNECTED: port ${cfg.port} is taken and no browser-ext-agent server answers there — stop the program that uses it, or start this server with another --port and set that port in the popup (not performed)`,
      ),
    );
  // consecutive proxy attempts that never reached an owner (B3)
  let proxyFailures = 0;
  // the owner refused our token: say so once, not on every retry (D59)
  let tokenRejected = false;
  // the port was handed to us but stayed taken (Docker publishes it): asking again would cut both agents off in a loop
  let handoverFailed = false;
  const tokenRejectedSend: SendFn = () => Promise.reject(new Error(TOKEN_REJECTED_ERROR));

  function becomeProxy(): Promise<void> {
    transport.ws = null;
    transport.send = noOwner;
    const url = peerUrl(cfg.host, cfg.port, cfg.extToken, handoverFailed ? undefined : pkgVersion(), cfg.http);
    return new Promise<void>((resolveProxyReady) => {
      const client = dialPeer(url, {
        onOpen: () => {
          proxyFailures = 0;
          transport.send = client.send;
          // after a token rejection the owner will most likely close us again — stay quiet until it does not
          if (!tokenRejected) proxyMode(url);
          if (cfg.http) httpNotServed(cfg.port);
          // D60: an owner that never answers the handshake is too old to yield — say how to take the port back, once
          if (client.ownerVersion === null && !tokenRejected && !handoverFailed) {
            setTimeout(() => {
              if (client.ownerVersion === null && transport.send === client.send && !tokenRejected) oldOwner(cfg.port);
            }, HANDOVER_ACK_WAIT_MS);
          }
          resolveProxyReady();
        },
        onClose: (wasOpen, code) => {
          // closed before open — resolve anyway so main does not hang; tool calls fail cleanly meanwhile
          resolveProxyReady();
          if (code === CLOSE_HANDOVER) {
            // D60: the owner yielded the port to this (newer) process — bind it now, no backoff wait
            handedOver(cfg.port);
            becomeOwner();
            void wsServerReady(true);
            return;
          }
          const rejected = code === CLOSE_BAD_TOKEN;
          transport.send = rejected ? tokenRejectedSend : wasOpen ? ownerGone : noOwner; // B4: never write into the dead link
          if (rejected && !tokenRejected) logTokenRejected(cfg.port, !!cfg.extToken);
          tokenRejected = rejected;
          if (!wasOpen) proxyFailures++;
          const delay = rejected ? TOKEN_REJECTED_RETRY_MS : nextAttemptDelay(proxyFailures, wasOpen);
          if (delay === null) {
            givingUp(ownerDialHost(cfg.host), cfg.port, proxyFailures);
            return;
          }
          if (!wasOpen) unreachable(ownerDialHost(cfg.host), cfg.port, delay);
          // the owner vanished (or never answered) — try to take the port (the extension reconnects to it)
          setTimeout(() => {
            becomeOwner();
            void wsServerReady();
          }, delay);
        },
      });
    });
  }

  async function wsServerReady(handedOverToUs = false): Promise<void> {
    const ws = transport.ws;
    if (!ws) return;
    try {
      await ws.waitForListening();
      proxyFailures = 0;
      log.info('listening', {
        ws: `ws://${cfg.host}:${cfg.port}`,
        mcp: cfg.http ? `http://${cfg.host}:${cfg.port}${MCP_HTTP_PATH}` : 'stdio',
      });
      deps.onListening?.();
    } catch {
      if (handedOverToUs) handoverFailed = true;
      transport.ws?.close();
      transport.ws = null;
      // serving MCP before peer connects = tool calls hit a dead bridge (race)
      await becomeProxy();
    }
  }

  return {
    send: ((a, p, o) =>
      transport.send(a, p, o).catch((e: unknown) => {
        throw toExtError(e);
      })) as SendFn,
    /** Bind as owner, or fall back to proxy mode when the port is taken. */
    start: async (): Promise<void> => {
      becomeOwner();
      await wsServerReady();
    },
    /** Tab claims of a finished MCP session die with it (D70); proxies hold none. */
    endSession: (session: string): void => transport.ws?.endSession(session),
    close: (): void => transport.ws?.close(),
  };
}
