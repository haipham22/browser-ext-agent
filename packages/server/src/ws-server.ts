import type { IncomingMessage, Server, ServerResponse } from 'node:http';

import type { WebSocket, WebSocketServer } from 'ws';

import {
  secretConfigSchema,
  type Command,
  type AgentResponse,
  type SecretConfig,
} from '@haipham22/browser-ext-agent-shared';

import { CLOSE_HANDOVER } from './peer-client.js';
import { servePeer, shouldYieldToPeer } from './ws-peer-socket.js';
import { PendingCommands } from './pending-commands.js';
import { wsTokenOk } from './ws-auth.js';
import { ContentionTracker } from './ws-contention.js';
import { ExtensionCompat } from './ws-compat.js';
import { answerOwnerVersion, listenBridge, notConnectedReason } from './ws-listen.js';
import { listenExtensionSocket } from './ws-extension-socket.js';
import {
  CLOSE_DISABLED,
  defaultServerSide,
  type ExtensionEvent,
  type HandoverOptions,
  type ServerCapabilities,
} from './ws-server-types.js';

export { WS_MAX_PAYLOAD, hostAllowed, wsOriginAllowed, wsTokenOk } from './ws-auth.js';
export type { PendingEntry } from './pending-commands.js';
export type { ExtensionEvent, HandoverOptions, ServerCapabilities } from './ws-server-types.js';

export class WsServer {
  private socket: WebSocket | null = null;
  /** close code of the last extension socket — 4003 = switched off by the user */
  private lastExtensionClose: number | null = null;
  // the last connect REPLACED an earlier extension socket: when it goes too, the replaced one never retries (D30)
  private replacedBefore = false;
  private readonly compat: ExtensionCompat;
  private readonly pending: PendingCommands;
  private readonly peers = new Set<WebSocket>();
  private readonly wss: WebSocketServer;
  private readonly httpServer: Server;
  private readonly release: () => void;
  private currentConfig: SecretConfig | null = null;
  private readonly pingTimer: NodeJS.Timeout;
  private readonly contention = new ContentionTracker(() => this.onExtensionChange('contention'));
  // set once this owner has yielded the port (D60) — no further handovers
  private yielded = false;

  constructor(
    port: number,
    host: string,
    private readonly extToken?: string,
    commandTimeoutMs = 30_000,
    private readonly onExtensionChange: (event: ExtensionEvent, detail?: string) => void = () => {},
    // plain HTTP requests on the WS port (MCP over HTTP, D31); none -> 404
    httpHandler?: (req: IncomingMessage, res: ServerResponse) => void,
    serverSide: ServerCapabilities = defaultServerSide,
    private readonly handover?: HandoverOptions,
  ) {
    // a timed-out command may still be queued/waiting in the extension — tell it to stop (R4)
    this.pending = new PendingCommands(commandTimeoutMs, (id) => this.sendCancel(id));
    this.compat = new ExtensionCompat(serverSide, onExtensionChange, (frame) => {
      if (this.isExtensionConnected) this.socket!.send(frame);
    });
    ({
      httpServer: this.httpServer,
      wss: this.wss,
      release: this.release,
    } = listenBridge(port, host, httpHandler, (origin) => this.onExtensionChange('forbidden_origin', origin)));
    this.wss.on('connection', (ws, req) => this.onConnection(ws, req));
    // Chrome MV3 stops an SW whose WebSocket sees no JS-visible activity; protocol pings don't count,
    // so a real message it already handles (apply_config is a no-op re-store) goes every 25 s (D20)
    this.pingTimer = setInterval(() => {
      if (this.socket?.readyState === 1)
        this.socket.send(
          JSON.stringify({ id: `ka-${Date.now()}`, action: 'apply_config', params: { config: this.currentConfig } }),
        );
    }, 25_000);
    this.httpServer.on('close', () => clearInterval(this.pingTimer));
  }

  get isExtensionConnected(): boolean {
    return this.socket !== null && this.socket.readyState === 1;
  }

  /** True while this server still owns the port (a handover releases it, D60). */
  get listening(): boolean {
    return this.httpServer.listening;
  }

  /** Resolves once the underlying server is listening — clients may connect. */
  waitForListening(): Promise<void> {
    if (this.httpServer.listening) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.httpServer.once('listening', resolve);
      this.httpServer.once('error', reject);
    });
  }

  get secretConfig(): SecretConfig | null {
    return this.currentConfig;
  }

  /** Set secret config (loaded from server config file, pushed to extension). */
  setSecretConfig(cfg: SecretConfig): void {
    this.currentConfig = secretConfigSchema.parse(cfg);
    // fire-and-forget; a disconnected extension gets it on its next connect
    const noop = (): void => {};
    const cmd = { id: `cfg-${Date.now()}`, action: 'apply_config' as const, params: { config: this.currentConfig } };
    if (this.isExtensionConnected) this.dispatch(cmd, noop, noop);
  }

  /** Send command to extension, resolve via callback; reply id = command id. */
  dispatch(command: Command, reply: (r: AgentResponse) => void, fail: (e: Error) => void): void {
    if (!this.isExtensionConnected) {
      fail(new Error(notConnectedReason(this.lastExtensionClose, this.replacedBefore)));
      return;
    }
    const issue = this.compat.issueFor(command.action);
    if (issue) {
      this.compat.tell(issue);
      fail(new Error(`EXTENSION_OUTDATED: ${issue}`)); // never reaches the page
      return;
    }
    this.pending.add(command.id, reply, fail, command.timeoutMs);
    this.socket!.send(JSON.stringify(command));
  }

  /**
   * The caller gave up on a command (MCP request aborted, peer gone): fail it
   * here and tell the extension to stop waiting / skip it if still queued (R4).
   * Input the extension already dispatched is not undone, and the server never
   * retries a command on its own.
   */
  cancel(id: string): void {
    if (this.pending.fail(id, 'COMMAND_CANCELLED')) this.sendCancel(id);
  }

  /** Fire-and-forget (R19, D70): the extension releases the tabs this MCP session claimed. */
  endSession(session: string): void {
    if (!this.isExtensionConnected) return;
    this.socket!.send(JSON.stringify({ id: `session-end-${session}`, action: 'session_end', params: { session } }));
  }

  /** Fire-and-forget: the extension never answers a cancel frame. */
  private sendCancel(id: string): void {
    if (!this.isExtensionConnected) return;
    this.socket!.send(JSON.stringify({ id: `cancel-${id}`, action: 'cancel', params: { id } }));
  }

  private onConnection(ws: WebSocket, req: { url?: string }): void {
    // Token check: required when server binds outside localhost (D13).
    const url = new URL(req.url ?? '/', 'https://localhost');
    if (this.extToken) {
      if (!wsTokenOk(url.searchParams.get('token'), this.extToken)) {
        this.onExtensionChange('rejected');
        ws.close(4001, 'EXT_TOKEN mismatch');
        return;
      }
    }
    // Peer connections (MCP servers in proxy mode) forward commands to the
    // extension socket — they never take the extension slot.
    if (url.searchParams.get('role') === 'peer') {
      // D60: a strictly newer peer takes the port (checked AFTER the token
      // check above — only an authenticated peer may trigger a handover)
      // D60: equal/older version or an http mismatch = no handover
      if (!this.yielded && shouldYieldToPeer(url, this.handover?.ownerVersion, this.handover?.ownerHttp === true)) {
        this.handoverTo(ws);
        return;
      }
      if (url.searchParams.has('version') && this.handover?.ownerVersion)
        answerOwnerVersion(ws, this.handover.ownerVersion);
      servePeer(ws, {
        dispatch: (cmd, reply, fail) => this.dispatch(cmd, reply, fail),
        cancel: (id) => this.cancel(id),
        gone: () => this.peers.delete(ws),
        endSession: (session) => this.endSession(session),
      });
      this.peers.add(ws);
      return;
    }
    // Newer connection replaces older one (e.g. extension reload).
    if (this.socket && this.socket !== ws) {
      this.pending.failAll('EXTENSION_NOT_CONNECTED');
      this.socket.close(4000, 'replaced by new connection');
      this.socket = ws;
      this.replacedBefore = true;
      this.onExtensionChange('replaced');
      this.contention.replaced();
    } else {
      this.socket = ws;
      this.replacedBefore = false;
      this.onExtensionChange('connected');
    }
    this.compat.reset(); // new socket: forget the previous build's capabilities
    this.lastExtensionClose = null;

    if (this.currentConfig) {
      ws.send(
        JSON.stringify({
          id: `cfg-${Date.now()}`,
          action: 'apply_config',
          params: { config: this.currentConfig },
        }),
      );
    }

    listenExtensionSocket(ws, {
      onCapabilities: (caps) => {
        if (this.socket === ws) this.compat.received(caps);
      },
      onResponse: (r) => this.pending.settle(r),
      onClose: (code) => {
        if (this.socket !== ws) return;
        this.socket = null;
        this.lastExtensionClose = code;
        const off = code === CLOSE_DISABLED;
        // a switch-off mid-command is the user's choice, not a lost server (dogfood r2)
        this.pending.failAll(
          off ? 'EXTENSION_NOT_ENABLED: switched off while the command was running' : 'EXTENSION_NOT_CONNECTED',
        );
        this.onExtensionChange('disconnected', off ? 'switched off by the user' : `close code ${code}`);
      },
    });
  }

  /**
   * D60: hand the port to the newer peer — release the listener FIRST so the
   * newcomer can bind the moment it sees the close, then tell it (4002) and
   * send the extension to the newcomer (1012: service restart; the extension
   * already reconnects with backoff on any close but 4000/4001, D30).
   */
  private handoverTo(peer: WebSocket): void {
    if (this.yielded) return;
    this.yielded = true;
    this.stopListening();
    peer.close(CLOSE_HANDOVER, 'handover: a newer server takes the port');
    if (this.socket) this.socket.close(1012, 'service restart');
    // the other proxies too: they stayed attached to this server, which no longer has the extension
    for (const p of this.peers) p.close(1012, 'service restart');
    this.handover?.onYielded?.();
  }

  private stopListening(): void {
    this.pending.failAll('EXTENSION_NOT_CONNECTED');
    clearInterval(this.pingTimer);
    this.wss.close(); // external http server: only detaches the upgrade listener
    this.release(); // stops accepting + releases the port
  }

  close(): void {
    this.stopListening();
    if (this.socket) this.socket.close();
    this.httpServer.closeAllConnections();
  }
}
