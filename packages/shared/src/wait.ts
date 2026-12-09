import { ExtAgentError } from './errors.js';
import { targetSchema, type Target } from './protocol.js';

/**
 * wait_for states (ROADMAP R3). Element states take a ref or a target (R1);
 * `text` and `url` are page-wide when no element is given.
 */
export const WAIT_STATES = ['attached', 'visible', 'hidden', 'absent', 'enabled', 'text', 'value', 'url'] as const;
export type WaitState = (typeof WAIT_STATES)[number];

export const DEFAULT_WAIT_MS = 10_000;
/** Must stay below the server's 30s command deadline so a timeout is always a WAIT_TIMEOUT, never a dropped command. */
export const MAX_WAIT_MS = 25_000;

const ELEMENT_STATES: ReadonlySet<WaitState> = new Set(['attached', 'visible', 'hidden', 'absent', 'enabled', 'value']);

export interface WaitSpec {
  state: WaitState;
  ref?: string;
  target?: Target;
  text?: string;
  value?: string;
  url?: string;
  timeoutMs: number;
}

const invalid = (detail: string): ExtAgentError => new ExtAgentError('INVALID_PARAMS', `wait_for: ${detail}`);

/**
 * Raw wait_for params (tool call OR a browser_scenario step) -> validated spec.
 * Runs in the extension, so scenario steps get the same rules as the tool.
 * Legacy `selector` = target {selector}, state "attached" (old behaviour).
 */
export function normalizeWaitParams(p: Record<string, unknown>): WaitSpec {
  const str = (k: string): string | undefined => {
    const v = p[k];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'string' || v === '') throw invalid(`${k} must be a non-empty string`);
    return v;
  };
  const ref = str('ref');
  const selector = str('selector');
  const text = str('text');
  const url = str('url');
  const value = p.value === undefined || p.value === null ? undefined : String(p.value);

  let target: Target | undefined;
  if (p.target !== undefined && p.target !== null) {
    const r = targetSchema.safeParse(p.target);
    if (!r.success) throw invalid(r.error.issues.map((i) => i.message).join('; '));
    target = r.data;
  }
  if (selector) {
    if (target || ref) throw invalid('pass only one of ref, target, selector');
    target = { selector };
  }
  if (ref && target) throw invalid('pass only one of ref or target');
  const hasElement = !!(ref || target);

  let state = p.state as WaitState | undefined;
  if (state !== undefined && !WAIT_STATES.includes(state)) throw invalid(`unknown state ${String(state)}`);
  if (!state) {
    if (selector) state = 'attached';
    else if (hasElement) state = text ? 'text' : value !== undefined ? 'value' : 'visible';
    else if (url) state = 'url';
    else if (text) state = 'text';
    else throw invalid('nothing to wait for — pass ref/target, text or url');
  }

  if (ELEMENT_STATES.has(state) && !hasElement) throw invalid(`state "${state}" needs ref or target`);
  if (state === 'text' && !text) throw invalid('state "text" needs text');
  if (state === 'value' && value === undefined) throw invalid('state "value" needs value');
  if (state === 'url' && (!url || hasElement)) throw invalid('state "url" needs url and no element');

  const t = p.timeoutMs ?? DEFAULT_WAIT_MS;
  if (typeof t !== 'number' || !Number.isInteger(t) || t < 0 || t > MAX_WAIT_MS) {
    throw invalid(`timeoutMs must be an integer 0..${MAX_WAIT_MS} (server deadline is 30s)`);
  }
  return { state, ref, target, text, value, url, timeoutMs: t };
}
