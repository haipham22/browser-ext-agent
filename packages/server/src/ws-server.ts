import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { WebSocketServer, type RawData, type WebSocket } from 'ws';

import {
  COMMAND_ACTIONS,
  MIN_EXTENSION_PROTOCOL,
  PROTOCOL_VERSION,
  actionIssue,
  capabilitiesSchema,
  commandSchema,
  connectionIssue,
  responseSchema,
  secretConfigSchema,
  type Capabilities,
  type ServerSide,
  type Command,
  type AgentResponse,
  type SecretConfig,
} from '@haipham22/browser-ext-agent-shared';

import { CLOSE_HANDOVER, OWNER_VERSION_FRAME, isNewerVersion } from './peer-client.js';
import { localExtensionRevision } from './revision.js';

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

export interface PendingEntry {
  resolve: (r: AgentResponse) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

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
const INTERNAL_ACTIONS = new Set(['apply_config', 'cancel', 'session_end']);

// largest frame the server accepts (screenshots are base64 PNG, a few MB); ws default is 100 MiB
export const WS_MAX_PAYLOAD = 32 * 1024 * 1024;

/**
 * A web page must never open the WS (A1): browsers always send Origin, so only
 * a missing Origin (Node peer, tests) or an extension origin may upgrade.
 */
export function wsOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  return /^(chrome|moz)-extension:\/\/[^/]+\/?$/i.test(origin);
}

/** Constant-time token compare (same as bearerOk in mcp-http.ts). */
function rawDataToText(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

export function wsTokenOk(got: string | null, want: string): boolean {
  if (got === null) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Replacements within this window that count as two clients fighting. */
const CONTENTION_WINDOW_MS = 10_000;
const CONTENTION_THRESHOLD = 3;

export class WsServer {
  private socket: WebSocket | null = null;
  private readonly pending = new Map<string, PendingEntry>();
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
    private readonly commandTimeoutMs = 30_000,
    private readonly onExtensionChange: (event: ExtensionEvent, detail?: string) => void = () => {},
    // plain HTTP requests on the WS port (MCP over HTTP, D31); none -> 404
    httpHandler?: (req: IncomingMessage, res: ServerResponse) => void,
    private readonly serverSide: ServerCapabilities = defaultServerSide,
    private readonly handover?: HandoverOptions,
  ) {
    this.httpServer = createServer((req, res) => {
      if (httpHandler) httpHandler(req, res);
      else res.writeHead(404).end();
    });
    this.wss = new WebSocketServer({
      server: this.httpServer,
      maxPayload: WS_MAX_PAYLOAD,
      // Origin is checked BEFORE the upgrade is accepted (A1); the token check
      // stays in onConnection so the extension still gets close code 4001 (D30)
      verifyClient: (info, done) => {
        if (wsOriginAllowed(info.origin || undefined)) done(true);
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
  dispatch(
    command: Command,
    reply: (r: AgentResponse) => void,
    fail: (e: Error) => void,
  ): void {
    if (!this.isExtensionConnected) {
      fail(new Error('EXTENSION_NOT_CONNECTED: not sent (not performed)'));
      return;
    }
    const issue = this.compatIssue(command.action);
    if (issue) {
      fail(new Error(`EXTENSION_OUTDATED: ${issue}`)); // never reaches the page
      return;
    }
    // Fail cleanly if an older command has the same id (should not happen).
    const prev = this.pending.get(command.id);
    if (prev) {
      clearTimeout(prev.timer);
      prev.reject(new Error('COMMAND_TIMEOUT'));
    }

    const timer = setTimeout(() => {
      this.pending.delete(command.id);
      // the extension may still be waiting/queued on it — tell it to stop (R4)
      this.sendCancel(command.id);
      fail(new Error('COMMAND_TIMEOUT'));
    }, this.commandTimeoutMs);

    this.pending.set(command.id, { resolve: reply, reject: fail, timer });
    this.socket!.send(JSON.stringify(command));
  }

  /** null = the loaded extension can run this action; else why not (R7, D41). */
  private compatIssue(action: string): string | null {
    if (INTERNAL_ACTIONS.has(action)) return null;
    return connectionIssue(this.caps, this.serverSide()) ?? actionIssue(this.caps, action);
  }

  private onCapabilities(caps: Capabilities): void {
    this.caps = caps;
    const issue = connectionIssue(caps, this.serverSide());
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
    const entry = this.pending.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(id);
    this.sendCancel(id);
    entry.reject(new Error('COMMAND_CANCELLED'));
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
      // commands this peer is still waiting on — cancelled if the peer goes away
      const inflight = new Set<string>();
      ws.on('message', (data) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawDataToText(data));
        } catch {
          return;
        }
        const r = commandSchema.safeParse(parsed);
        if (!r.success) {
          // a newer proxy may send an action this owner does not know: answer instead of letting it time out
          const p = parsed as { id?: unknown; action?: unknown } | null;
          if (typeof p?.id === 'string' && p.id && ws.readyState === 1) {
            const action = String(p.action).slice(0, 60);
            const known = (COMMAND_ACTIONS as readonly unknown[]).includes(p.action);
            const code = known ? 'INVALID_PARAMS' : 'EXTENSION_OUTDATED';
            const message = known
              ? `INVALID_PARAMS: malformed params for "${action}"`
              : `EXTENSION_OUTDATED: the server that owns the port does not accept "${action}" — restart it on the same version as this one`;
            ws.send(JSON.stringify({ id: p.id, ok: false, error: { code, message } }));
          }
          return;
        }
        if (r.data.action === 'cancel') {
          // a peer may only cancel its own in-flight commands (A2)
          const target = String(r.data.params.id);
          if (inflight.has(target)) this.cancel(target);
          return;
        }
        // apply_config is server-internal: a peer must never replace the
        // extension's secret config (A2); dropped without an answer
        // session_end too (D73): a peer must not release another session's tab claims
        if (r.data.action === 'apply_config' || r.data.action === 'session_end') return;
        inflight.add(r.data.id);
        this.dispatch(
          r.data,
          (response) => {
            inflight.delete(r.data.id);
            // dispatch resolves the extension's full {id, ok, result} — forward it as-is under the peer's id, not wrapped again
            if (ws.readyState === 1) {
              ws.send(JSON.stringify({ ...response, id: r.data.id }));
            }
          },
          (err) => {
            inflight.delete(r.data.id);
            if (ws.readyState === 1) {
              const code = err.message.split(':')[0] ?? 'COMMAND_TIMEOUT';
              ws.send(JSON.stringify({ id: r.data.id, ok: false, error: { code, message: err.message } }));
            }
          },
        );
      });
      ws.on('close', () => {
        this.peers.delete(ws);
        for (const id of inflight) this.cancel(id);
      });
      // an oversized or malformed frame emits 'error' on the socket: unhandled, it killed the server (dogfood, D73)
      ws.on('error', () => {
        // ws closes the socket after the error; cleanup happens in 'close'
      });
      this.peers.add(ws);
      return;
    }
    // Newer connection replaces older one (e.g. extension reload).
    if (this.socket && this.socket !== ws) {
      this.rejectPending('EXTENSION_NOT_CONNECTED');
      this.socket.close(4000, 'replaced by new connection');
      this.socket = ws;
      this.onExtensionChange('replaced');
      this.trackContention();
    } else {
      this.socket = ws;
      this.onExtensionChange('connected');
    }
    this.caps = null; // new socket: forget the previous build's capabilities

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
      const entry = this.pending.get(r.data.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(r.data.id);
      entry.resolve(r.data);
    });

    ws.on('close', () => {
      if (this.socket === ws) {
        this.socket = null;
        this.rejectPending('EXTENSION_NOT_CONNECTED');
        this.onExtensionChange('disconnected');
      }
    });

    ws.on('error', () => {
      // close event fires after error -> cleanup happens there.
    });
  }

  /** D60: does this peer's handshake make the owner yield? Equal/older or http mismatch = no. */
  private peerTriggersHandover(url: URL): boolean {
    if (this.yielded) return false;
    const own = this.handover?.ownerVersion;
    const peer = url.searchParams.get('version');
    if (!own || !peer) return false; // no version exchange (older peer): keep the current behavior
    // an --http owner keeps serving /mcp — yield only to a peer that serves it too
    if (this.handover?.ownerHttp && url.searchParams.get('http') !== '1') return false;
    return isNewerVersion(peer, own);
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
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(code));
    }
    this.pending.clear();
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

