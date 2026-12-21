export type PeerReply = { id?: string; result?: unknown; ok?: boolean; error?: { code: string; message: string } };

/** Owners <= 0.1.4 wrapped the extension response once more ({ok, result: {id, ok, result}}) — unwrap so eval values survive. */
export function unwrapPeerEnvelope(r: PeerReply): PeerReply {
  const inner = r.result as PeerReply | undefined;
  return r.ok && isResponse(inner) ? inner : r;
}

function isResponse(v: unknown): v is PeerReply {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  return 'ok' in v && 'id' in v;
}
