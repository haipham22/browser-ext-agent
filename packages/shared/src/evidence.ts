import type { ErrorCode } from './errors.js';

/**
 * Action evidence on single-tool errors (ROADMAP R16, D65): tells the agent
 * whether the failed action could have reached the page, i.e. whether a retry
 * is safe. A success means dispatched and acknowledged.
 */
export const ACTION_EVIDENCE = {
  NOT_DISPATCHED: 'safe to retry once the cause is fixed',
  DISPATCHED_UNCONFIRMED: 'may have run — check the page before repeating',
} as const;
export type ActionEvidence = keyof typeof ACTION_EVIDENCE;

/** Codes raised only before anything is dispatched: target lookup, pre-checks, routing, compatibility. */
const NOT_DISPATCHED_CODES: ReadonlySet<ErrorCode> = new Set([
  'NOT_ACTIVATED',
  'EXTENSION_OUTDATED',
  'TAB_NOT_FOUND',
  'TAB_NOT_ACTIVE',
  'REF_STALE',
  'ELEMENT_NOT_FOUND',
  'AMBIGUOUS_TARGET',
  'ELEMENT_NOT_VISIBLE',
  'ELEMENT_DISABLED',
  'ELEMENT_OBSCURED',
  'FRAME_NOT_FOUND',
  'DEBUGGER_DISMISSED',
  'TAB_OWNED',
  'PAGE_NOT_ACCESSIBLE',
  'DOMAIN_BLOCKED',
  'INVALID_URL',
  'INVALID_PARAMS',
  'SECRET_MASKED',
  'ATTACH_REFUSED',
]);

/** "(not performed)" in the detail = the layer that failed knows nothing was sent (queue, bridge, key path). */
export function actionEvidence(code: ErrorCode, detail?: string): ActionEvidence {
  // the tab did navigate, only its destination is refused
  if (code === 'DOMAIN_BLOCKED' && /after redirects/.test(detail ?? '')) return 'DISPATCHED_UNCONFIRMED';
  if (NOT_DISPATCHED_CODES.has(code) || /not performed/i.test(detail ?? '')) return 'NOT_DISPATCHED';
  return 'DISPATCHED_UNCONFIRMED';
}
