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
function optionalNonEmpty(p: Record<string, unknown>, k: string): string | undefined {
  const v = p[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' || v === '') throw invalid(`${k} must be a non-empty string`);
  return v;
}

function parseWaitValue(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

function resolveTarget(
  p: Record<string, unknown>,
  ref: string | undefined,
  selector: string | undefined,
): Target | undefined {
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
  return target;
}

function inferState(ctx: {
  selector?: string;
  hasElement: boolean;
  text?: string;
  value?: string;
  url?: string;
}): WaitState {
  if (ctx.selector) return 'attached';
  if (ctx.hasElement) {
    if (ctx.text) return 'text';
    return ctx.value === undefined ? 'visible' : 'value';
  }
  if (ctx.url) return 'url';
  if (ctx.text) return 'text';
  throw invalid('nothing to wait for — pass ref/target, text or url');
}

function parseTimeoutMs(raw: unknown): number {
  const t = raw ?? DEFAULT_WAIT_MS;
  if (typeof t !== 'number' || !Number.isInteger(t) || t < 0 || t > MAX_WAIT_MS) {
    throw invalid(`timeoutMs must be an integer 0..${MAX_WAIT_MS} (server deadline is 30s)`);
  }
  return t;
}

export function normalizeWaitParams(p: Record<string, unknown>): WaitSpec {
  const ref = optionalNonEmpty(p, 'ref');
  const selector = optionalNonEmpty(p, 'selector');
  const text = optionalNonEmpty(p, 'text');
  const url = optionalNonEmpty(p, 'url');
  const value = parseWaitValue(p.value);
  const target = resolveTarget(p, ref, selector);
  const hasElement = !!(ref || target);

  const rawState = p.state as WaitState | undefined;
  if (rawState !== undefined && !WAIT_STATES.includes(rawState)) throw invalid(`unknown state ${String(rawState)}`);
  const state = rawState ?? inferState({ selector, hasElement, text, value, url });

  if (ELEMENT_STATES.has(state) && !hasElement) throw invalid(`state "${state}" needs ref or target`);
  if (state === 'text' && !text) throw invalid('state "text" needs text');
  if (state === 'value' && value === undefined) throw invalid('state "value" needs value');
  if (state === 'url' && (!url || hasElement)) throw invalid('state "url" needs url and no element');

  return { state, ref, target, text, value, url, timeoutMs: parseTimeoutMs(p.timeoutMs) };
}
