import { randomBytes } from 'node:crypto';
import type { RawData, WebSocket } from 'ws';

import { COMMAND_ACTIONS, commandSchema, type AgentResponse, type Command } from '@haipham22/browser-ext-agent-shared';
import { isNewerVersion } from './peer-client.js';

/**
 * Owner side of a peer connection (D23): another MCP server in proxy mode forwards its
 * agent's commands here; internal frames are dropped, a peer only cancels its own commands.
 */

export interface PeerOwner {
  dispatch(cmd: Command, reply: (r: AgentResponse) => void, fail: (e: Error) => void): void;
  cancel(id: string): void;
  /** the peer socket closed */
  gone(): void;
  /** release the tabs a session claimed (R19, D70) */
  endSession(session: string): void;
}

/** ws frames arrive as string, Buffer, Buffer[] or ArrayBuffer — always decoded as UTF-8. */
export function rawDataToText(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

/** D60: yield the port only to a strictly newer peer; an --http owner only to a peer that serves /mcp too. */
export function shouldYieldToPeer(url: URL, ownVersion: string | undefined, ownerHttp: boolean): boolean {
  const peer = url.searchParams.get('version');
  if (!ownVersion || !peer) return false; // no version exchange (older peer): keep the current behavior
  if (ownerHttp && url.searchParams.get('http') !== '1') return false;
  return isNewerVersion(peer, ownVersion);
}

/** A newer proxy may send an action this owner does not know: answer instead of letting it time out. */
function answerMalformed(ws: WebSocket, parsed: unknown): void {
  const p = parsed as { id?: unknown; action?: unknown } | null;
  if (typeof p?.id !== 'string' || !p.id || ws.readyState !== 1) return;
  const action = String(p.action).slice(0, 60);
  const known = (COMMAND_ACTIONS as readonly unknown[]).includes(p.action);
  const error = known
    ? { code: 'INVALID_PARAMS', message: `INVALID_PARAMS: malformed params for "${action}"` }
    : {
        code: 'EXTENSION_OUTDATED',
        message: `EXTENSION_OUTDATED: the server that owns the port does not accept "${action}" — restart it on the same version as this one`,
      };
  ws.send(JSON.stringify({ id: p.id, ok: false, error }));
}

export function servePeer(ws: WebSocket, owner: PeerOwner): void {
  // commands this peer is still waiting on (its id -> ours) — cancelled if the peer goes away
  const inflight = new Map<string, string>();
  // R59: an untagged peer frame (a stdio agent behind a proxy, a raw script) acted on any claimed tab; the socket
  // is now a session of its own, released when it closes
  const peerSession = randomBytes(6).toString('hex');
  let sent = 0;
  // every session this socket spoke for: the extension holds their tabs until they are ended
  const sessions = new Set<string>();
  ws.on('message', (data) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawDataToText(data));
    } catch {
      return;
    }
    const r = commandSchema.safeParse(parsed);
    if (!r.success) {
      answerMalformed(ws, parsed);
      return;
    }
    if (r.data.action === 'cancel') {
      // a peer may only cancel its own in-flight commands (A2)
      const target = inflight.get(String(r.data.params.id));
      if (target) owner.cancel(target);
      return;
    }
    // apply_config is server-internal: a peer must never replace the
    // extension's secret config (A2); dropped without an answer
    // session_end too (D73): a peer must not release another session's tab claims
    if (r.data.action === 'apply_config' || r.data.action === 'session_end' || r.data.action === 'compat_status')
      return;
    if (inflight.has(r.data.id)) {
      const message = `INVALID_PARAMS: a command with id "${r.data.id.slice(0, 60)}" is still running (not performed)`;
      ws.send(JSON.stringify({ id: r.data.id, ok: false, error: { code: 'INVALID_PARAMS', message } }));
      return;
    }
    // an id of our own: two peers using the same one got each other's answers
    const id = `${peerSession}:${++sent}`;
    inflight.set(r.data.id, id);
    const params = r.data.params;
    // prefixed: a peer can neither act as another socket's session nor bring an ended one back
    const session = typeof params.session === 'string' ? `${peerSession}-${params.session}` : peerSession;
    const cmd = { ...r.data, id, params: { ...params, session } };
    sessions.add(session);
    owner.dispatch(
      cmd,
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
    owner.gone();
    for (const id of inflight.values()) owner.cancel(id);
    for (const session of sessions) owner.endSession(session);
  });
  // an oversized or malformed frame emits 'error' on the socket: unhandled, it killed the server (dogfood, D73)
  ws.on('error', () => {
    // ws closes the socket after the error; cleanup happens in 'close'
  });
}
