import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { WebSocketServer, type WebSocket } from 'ws';

import {
  MIN_EXTENSION_PROTOCOL,
  PROTOCOL_VERSION,
  actionIssue,
  capabilitiesSchema,
  connectionIssue,
  responseSchema,
  secretConfigSchema,
  type Capabilities,
  type ServerSide,
  type Command,
  type AgentResponse,
  type SecretConfig,
} from '@haipham22/browser-ext-agent-shared';

import { CLOSE_HANDOVER, OWNER_VERSION_FRAME } from './peer-client.js';
import { rawDataToText, servePeer, shouldYieldToPeer } from './ws-peer-socket.js';
import { localExtensionRevision } from './revision.js';
import { PendingCommands } from './pending-commands.js';
import { WS_MAX_PAYLOAD, hostAllowed, wsOriginAllowed, wsTokenOk } from './ws-auth.js';

export { WS_MAX_PAYLOAD, hostAllowed, wsOriginAllowed, wsTokenOk } from './ws-auth.js';

/**
 * Port handover (D60): the owner yields the port to a strictly newer peer.
 * ownerVersion undefined = handshake off (never yield); ownerHttp = this
 * owner serves /mcp and only yields to a peer that serves it too.
 */
export interface HandoverOptions {
  ownerVersion?: string;
  ownerHttp?: boolean;
  /** Called once the port is released — the process converts itself to a proxy (~1 s later, D60). */
  onYielded?: () => void;
}

export type { PendingEntry } from './pending-commands.js';

export type ExtensionEvent =
  | 'connected'
  | 'disconnected'
  | 'replaced'
  | 'contention'
  | 'rejected'
  | 'forbidden_origin'
  | 'capabilities'
  | 'outdated';

export type ServerCapabilities = () => ServerSide;

const defaultServerSide: ServerCapabilities = () => ({
  protocolVersion: PROTOCOL_VERSION,
  minExtensionProtocol: MIN_EXTENSION_PROTOCOL,
  expectedRevision: localExtensionRevision(),
});

// server-internal frames: never blocked by the compatibility check
const INTERNAL_ACTIONS = new Set(['apply_config', 'cancel', 'session_end', 'compat_status']);
/** the extension closes with this code when the user switches it off in the popup (R30) */
const CLOSE_DISABLED = 4003;

/** Replacements within this window that count as two clients fighting. */
const CONTENTION_WINDOW_MS = 10_000;
const CONTENTION_THRESHOLD = 3;

export class WsServer {
  private socket: WebSocket | null = null;
  /** close code of the last extension socket — 4003 = switched off by the user */
  private lastExtensionClose: number | null = null;
  // the last connect REPLACED an earlier extension socket: when it goes too, the replaced one never retries (D30)
  private replacedBefore = false;
  /** last incompatibility told to the extension, so the popup is not spammed */
  private compatSent: string | null = null;
  private readonly pending: PendingCommands;
  private readonly peers = new Set<WebSocket>();
  private readonly wss: WebSocketServer;
  private readonly httpServer: Server;
  private currentConfig: SecretConfig | null = null;
  private readonly pingTimer: NodeJS.Timeout;
  private replaceTimes: number[] = [];
  private contentionWarned = false;
  // capabilities of the current extension socket; null = none sent (pre-R7 build = protocol 1)
  private caps: Capabilities | null = null;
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
    private readonly serverSide: ServerCapabilities = defaultServerSide,
    private readonly handover?: HandoverOptions,
  ) {
    // a timed-out command may still be queued/waiting in the extension — tell it to stop (R4)
    this.pending = new PendingCommands(commandTimeoutMs, (id) => this.sendCancel(id));
    this.httpServer = createServer((req, res) => {
      if (!hostAllowed(req.headers.host, host)) res.writeHead(421).end('Misdirected request: Host must be local');
      else if (httpHandler) httpHandler(req, res);
      else res.writeHead(404).end();
    });
    this.wss = new WebSocketServer({
      server: this.httpServer,
      maxPayload: WS_MAX_PAYLOAD,
      // Origin is checked BEFORE the upgrade is accepted (A1); the token check
      // stays in onConnection so the extension still gets close code 4001 (D30)
      verifyClient: (info, done) => {
        if (!hostAllowed(info.req.headers.host, host)) done(false, 421, 'Host must be local');
        else if (wsOriginAllowed(info.origin || undefined)) done(true);
        else {
          this.onExtensionChange('forbidden_origin', info.origin);
          done(false, 403, 'Forbidden origin');
        }
      },
    });
    // swallow bind errors (EADDRINUSE race during proxy promotion) —
    // waitForListening surfaces them; an unhandled 'error' would crash the process
    this.httpServer.on('error', () => {});
    this.wss.on('error', () => {});
    this.httpServer.listen(port, host);
    this.wss.on('connection', (ws, req) => this.onConnection(ws, req));
    // Chrome MV3 stops an SW whose WebSocket sees no JS-visible activity;
    // protocol pings/pongs don't count, so send a real message the extension
    // already handles (apply_config is a no-op re-store) every 25s (D20)
    this.pingTimer = setInterval(() => {
      if (this.socket?.readyState === 1) {
        this.socket.send(
          JSON.stringify({ id: `ka-${Date.now()}`, action: 'apply_config', params: { config: this.currentConfig } }),
        );
      }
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
    if (this.isExtensionConnected) {
      this.dispatch(
        {
          id: `cfg-${Date.now()}`,
          action: 'apply_config',
          params: { config: this.currentConfig },
        },
        () => {}, // fire-and-forget
        () => {}, // ignore if disconnected; config will be pushed on next connect
      );
    }
  }

  /** Send command to extension, resolve via callback; reply id = command id. */
  dispatch(command: Command, reply: (r: AgentResponse) => void, fail: (e: Error) => void): void {
    if (!this.isExtensionConnected) {
      fail(
        new Error(
          this.lastExtensionClose === CLOSE_DISABLED
            ? 'EXTENSION_NOT_ENABLED: the user switched the extension off in its popup — ask them to switch it on (not performed)'
            : this.replacedBefore
              ? 'EXTENSION_NOT_CONNECTED: a second browser / extension copy took the connection and has gone; the first one stays off until the user toggles it off and on in its popup (not performed)'
              : 'EXTENSION_NOT_CONNECTED: not sent (not performed)',
        ),
      );
      return;
    }
    const issue = this.compatIssue(command.action);
    if (issue) {
      this.tellCompat(issue);
      fail(new Error(`EXTENSION_OUTDATED: ${issue}`)); // never reaches the page
      return;
    }
    this.pending.add(command.id, reply, fail, command.timeoutMs);
    this.socket!.send(JSON.stringify(command));
  }

  /** null = the loaded extension can run this action; else why not (R7, D41). */
  private compatIssue(action: string): string | null {
    if (INTERNAL_ACTIONS.has(action)) return null;
    return connectionIssue(this.caps, this.serverSide()) ?? actionIssue(this.caps, action);
  }

  /** R28: the popup shows "outdated" with the reason while tool calls fail EXTENSION_OUTDATED. */
  private tellCompat(issue: string): void {
    if (!this.isExtensionConnected || this.compatSent === issue) return;
    this.compatSent = issue;
    this.socket!.send(JSON.stringify({ id: `compat-${Date.now()}`, action: 'compat_status', params: { issue } }));
  }

  private onCapabilities(caps: Capabilities): void {
    this.caps = caps;
    const issue = connectionIssue(caps, this.serverSide());
    if (issue) this.tellCompat(issue);
    this.onExtensionChange(
      issue ? 'outdated' : 'capabilities',
      issue ?? `protocol=${caps.protocolVersion} rev=${caps.implementationRevision}`,
    );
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
      if (this.peerTriggersHandover(url)) {
        this.handoverTo(ws);
        return;
      }
      if (url.searchParams.has('version') && this.handover?.ownerVersion) {
        // answer the handshake so the peer can tell "declined" from "owner too old to answer" (D60)
        ws.send(JSON.stringify({ type: OWNER_VERSION_FRAME, version: this.handover.ownerVersion }));
      }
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
      this.rejectPending('EXTENSION_NOT_CONNECTED');
      this.socket.close(4000, 'replaced by new connection');
      this.socket = ws;
      this.replacedBefore = true;
      this.onExtensionChange('replaced');
      this.trackContention();
    } else {
      this.socket = ws;
      this.replacedBefore = false;
      this.onExtensionChange('connected');
    }
    this.caps = null; // new socket: forget the previous build's capabilities
    this.compatSent = null;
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

    ws.on('message', (data) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawDataToText(data));
      } catch {
        return; // malformed frame -> ignore without killing connection
      }
      const caps = capabilitiesSchema.safeParse(parsed);
      if (caps.success) {
        if (this.socket === ws) this.onCapabilities(caps.data);
        return;
      }
      const r = responseSchema.safeParse(parsed);
      if (!r.success) return;
      this.pending.settle(r.data);
    });

    ws.on('close', (code) => {
      if (this.socket === ws) {
        this.socket = null;
        this.lastExtensionClose = code;
        // a switch-off mid-command is the user's choice, not a lost server (dogfood r2)
        this.rejectPending(
          code === CLOSE_DISABLED
            ? 'EXTENSION_NOT_ENABLED: switched off while the command was running'
            : 'EXTENSION_NOT_CONNECTED',
        );
        this.onExtensionChange(
          'disconnected',
          code === CLOSE_DISABLED ? 'switched off by the user' : `close code ${code}`,
        );
      }
    });

    ws.on('error', () => {
      // close event fires after error -> cleanup happens there.
    });
  }

  /** D60: does this peer's handshake make the owner yield? Equal/older or http mismatch = no. */
  private peerTriggersHandover(url: URL): boolean {
    return !this.yielded && shouldYieldToPeer(url, this.handover?.ownerVersion, this.handover?.ownerHttp === true);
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
    this.rejectPending('EXTENSION_NOT_CONNECTED');
    clearInterval(this.pingTimer);
    this.wss.close(); // external http server: only detaches the upgrade listener
    this.httpServer.close(); // stops accepting + releases the port
    peer.close(CLOSE_HANDOVER, 'handover: a newer server takes the port');
    if (this.socket) this.socket.close(1012, 'service restart');
    this.handover?.onYielded?.();
  }

  /** Warn once when sockets keep replacing each other (two clients fighting). */
  private trackContention(): void {
    const now = Date.now();
    this.replaceTimes = this.replaceTimes.filter((t) => now - t < CONTENTION_WINDOW_MS);
    if (this.replaceTimes.length === 0) this.contentionWarned = false; // quiet period ended
    this.replaceTimes.push(now);
    if (!this.contentionWarned && this.replaceTimes.length >= CONTENTION_THRESHOLD) {
      this.contentionWarned = true;
      this.onExtensionChange('contention');
    }
  }

  private rejectPending(code: string): void {
    this.pending.failAll(code);
  }

  close(): void {
    this.rejectPending('EXTENSION_NOT_CONNECTED');
    if (this.socket) this.socket.close();
    clearInterval(this.pingTimer);
    this.wss.close();
    this.httpServer.close();
    this.httpServer.closeAllConnections();
  }
}
