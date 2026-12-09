import { z } from 'zod';

/**
 * Capabilities handshake (ROADMAP R7, D41): the first frame the extension
 * sends after its socket opens describes the LOADED build.
 *
 * Compatibility is a protocol RANGE, not an exact match — a store-installed
 * extension usually lags an `npx` server:
 * - PROTOCOL_VERSION: what this build speaks. Bump only on a wire change.
 * - MIN_EXTENSION_PROTOCOL: oldest extension protocol the server still drives.
 * - MIN_SERVER_PROTOCOL: oldest server protocol the extension still serves (sent as `minProtocol`).
 * Actions are checked per command: a missing one fails only that command.
 */
export const PROTOCOL_VERSION = 1;
export const MIN_EXTENSION_PROTOCOL = 1;
export const MIN_SERVER_PROTOCOL = 1;

/** Revision value meaning "not known" — skips the revision comparison. */
export const UNKNOWN_REVISION = 'unknown';

export const capabilitiesSchema = z.object({
  type: z.literal('capabilities'),
  protocolVersion: z.number().int(),
  minProtocol: z.number().int(),
  implementationRevision: z.string().min(1),
  actions: z.array(z.string()),
});
export type Capabilities = z.infer<typeof capabilitiesSchema>;

export function capabilitiesFrame(implementationRevision: string, actions: readonly string[]): Capabilities {
  return {
    type: 'capabilities',
    protocolVersion: PROTOCOL_VERSION,
    minProtocol: MIN_SERVER_PROTOCOL,
    implementationRevision,
    actions: [...actions],
  };
}

export interface ServerSide {
  protocolVersion: number;
  minExtensionProtocol: number;
  /** UNKNOWN_REVISION unless the server can see the extension sources (local clone) */
  expectedRevision: string;
}

/**
 * Connection-level check. null = usable; otherwise a one-line reason.
 * ext null = extension built before the handshake: it speaks protocol 1.
 */
export function connectionIssue(ext: Capabilities | null, server: ServerSide): string | null {
  const extProto = ext?.protocolVersion ?? 1;
  if (extProto < server.minExtensionProtocol) {
    return `extension speaks protocol ${extProto}, this server needs >= ${server.minExtensionProtocol} — update the extension`;
  }
  if (ext && server.protocolVersion < ext.minProtocol) {
    return `extension needs a server with protocol >= ${ext.minProtocol}, this server speaks ${server.protocolVersion} — update the server`;
  }
  const er = ext?.implementationRevision ?? UNKNOWN_REVISION;
  const sr = server.expectedRevision;
  if (er !== UNKNOWN_REVISION && sr !== UNKNOWN_REVISION && er !== sr) {
    return `extension built from revision ${er}, the sources next to this server are ${sr} — rebuild + reload it`;
  }
  return null;
}

/** Command-level check: null, or why this action cannot run on the loaded extension. */
export function actionIssue(ext: Capabilities | null, action: string): string | null {
  if (!ext || ext.actions.includes(action)) return null; // pre-handshake build: unknown, let it try
  return `the loaded extension does not support "${action}" — update the extension`;
}
