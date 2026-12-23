import { MIN_EXTENSION_PROTOCOL, PROTOCOL_VERSION, type ServerSide } from '@haipham22/browser-ext-agent-shared';

import { localExtensionRevision } from './revision.js';

/** Types and constants of the WS bridge (split out of ws-server.ts). */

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

export const defaultServerSide: ServerCapabilities = () => ({
  protocolVersion: PROTOCOL_VERSION,
  minExtensionProtocol: MIN_EXTENSION_PROTOCOL,
  expectedRevision: localExtensionRevision(),
});

// server-internal frames: never blocked by the compatibility check
export const INTERNAL_ACTIONS = new Set(['apply_config', 'cancel', 'session_end', 'compat_status']);
/** the extension closes with this code when the user switches it off in the popup (R30) */
export const CLOSE_DISABLED = 4003;
