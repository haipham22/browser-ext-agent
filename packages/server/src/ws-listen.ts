import { createServer as createTcpServer, type AddressInfo } from 'node:net';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { WebSocketServer, type WebSocket } from 'ws';

import { OWNER_VERSION_FRAME } from './peer-client.js';
import { WS_MAX_PAYLOAD, hostAllowed, wsOriginAllowed } from './ws-auth.js';
import { CLOSE_DISABLED } from './ws-server-types.js';

/**
 * The HTTP + WS listener of the bridge: Host (R43) and Origin (A1) are checked BEFORE an upgrade is accepted;
 * the token check stays in the connection handler so the extension still gets close code 4001 (D30).
 */
export function listenBridge(
  port: number,
  host: string,
  // plain HTTP requests on the WS port (MCP over HTTP, D31); none -> 404
  httpHandler: ((req: IncomingMessage, res: ServerResponse) => void) | undefined,
  onForbiddenOrigin: (origin: string) => void,
): { httpServer: Server; wss: WebSocketServer; release: () => void } {
  const httpServer = createServer((req, res) => {
    if (!hostAllowed(req.headers.host, host)) res.writeHead(421).end('Misdirected request: Host must be local');
    else if (httpHandler) httpHandler(req, res);
    else res.writeHead(404).end();
  });
  const wss = new WebSocketServer({
    server: httpServer,
    maxPayload: WS_MAX_PAYLOAD,
    verifyClient: (info, done) => {
      if (!hostAllowed(info.req.headers.host, host)) done(false, 421, 'Host must be local');
      else if (wsOriginAllowed(info.origin || undefined)) done(true);
      else {
        onForbiddenOrigin(info.origin);
        done(false, 403, 'Forbidden origin');
      }
    },
  });
  // swallow bind errors (EADDRINUSE race during proxy promotion) — waitForListening surfaces them;
  // an unhandled 'error' would crash the process
  httpServer.on('error', () => {});
  wss.on('error', () => {});
  // "localhost" binds one address (::1 on a Mac), so ws://127.0.0.1 was refused: the other one feeds the same server
  const twin = createTcpServer((socket) => httpServer.emit('connection', socket));
  twin.on('error', () => {});
  if (host === 'localhost')
    httpServer.once('listening', () => {
      const own = httpServer.address() as AddressInfo;
      twin.listen(own.port, own.family === 'IPv6' ? '127.0.0.1' : '::1');
    });
  httpServer.listen(port, host);
  const release = (): void => {
    twin.close();
    httpServer.close();
  };
  return { httpServer, wss, release };
}

/** Answer a peer's version handshake so it can tell "declined" from "owner too old to answer" (D60). */
export function answerOwnerVersion(ws: WebSocket, version: string): void {
  ws.send(JSON.stringify({ type: OWNER_VERSION_FRAME, version }));
}

/** Why a command could not be sent to the extension: switched off, replaced by another copy, or just not there. */
export function notConnectedReason(lastClose: number | null, replacedBefore: boolean): string {
  if (lastClose === CLOSE_DISABLED)
    return 'EXTENSION_NOT_ENABLED: the user switched the extension off in its popup — ask them to switch it on (not performed)';
  if (replacedBefore)
    return 'EXTENSION_NOT_CONNECTED: a second browser / extension copy took the connection and has gone; the first one stays off until the user toggles it off and on in its popup (not performed)';
  return 'EXTENSION_NOT_CONNECTED: not sent (not performed)';
}
