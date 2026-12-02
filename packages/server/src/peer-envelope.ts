export type PeerReply = { id?: string; result?: unknown; ok?: boolean; error?: { code: string; message: string } };

/** Owners <= 0.1.4 wrapped the extension response once more ({ok, result: {id, ok, result}}) — unwrap so eval values survive. */
export function unwrapPeerEnvelope(r: PeerReply): PeerReply {
  const inner = r.result as PeerReply | undefined;
  if (r.ok && inner && typeof inner === 'object' && !Array.isArray(inner) && 'ok' in inner && 'id' in inner) return inner;
  return r;
}
