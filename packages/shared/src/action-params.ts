import { z } from 'zod';

import { ATTACH_MODES } from './attach.js';
import { ExtAgentError } from './errors.js';
import { targetSchema } from './protocol.js';

/**
 * R47: params each step / script action accepts — the same keys as its browser_* tool (a test in
 * the server keeps them equal), so a typo like `amuont` is refused instead of silently ignored.
 */
const ELEMENT = ['ref', 'target', 'tabId', 'frameId'] as const;
const EXPECT = ['expect', 'expectTimeoutMs'] as const;

export const ACTION_PARAM_KEYS: Readonly<Record<string, readonly string[]>> = {
  navigate: ['url', 'tabId'],
  click: [...ELEMENT, 'trusted', ...EXPECT],
  type: [...ELEMENT, 'text', 'submit', ...EXPECT],
  press: [...ELEMENT, 'key', ...EXPECT],
  select_option: [...ELEMENT, 'option'],
  set_checked: [...ELEMENT, 'checked'],
  scroll: ['direction', 'ref', 'target', 'amount', 'method', 'tabId'],
  snapshot: ['tabId', 'scope', 'limit', 'offset', 'ref', 'target', 'frameId'],
  screenshot: ['tabId'],
  find: ['target', 'tabId', 'frameId'],
  wait_for: [...ELEMENT, 'state', 'text', 'value', 'url', 'selector', 'timeoutMs'],
  // frameId is refused later with its own message (R35)
  eval_js: ['expression', 'tabId', 'frameId'],
  tab_list: [],
  tab_new: ['url'],
  tab_select: ['tabId'],
  tab_close: ['tabId'],
  console_logs: ['tabId', 'level', 'since'],
  handle_dialog: ['accept', 'promptText', 'timeoutMs', 'disarm', 'tabId'],
  frame_list: ['tabId'],
  attach_files: ['paths', 'ref', 'target', 'mode', 'tabId', 'frameId'],
};

/** Params a step cannot do without: a type step without text typed the string "undefined" over the user's value (dogfood r4). */
const REQUIRED_KEYS: Readonly<Record<string, readonly string[]>> = {
  navigate: ['url'],
  type: ['text'],
  press: ['key'],
  select_option: ['option'],
  set_checked: ['checked'],
  scroll: ['direction'],
  eval_js: ['expression'],
  tab_select: ['tabId'],
  attach_files: ['paths'],
  find: ['target'],
};

const frameId = z.number().int().min(0);
const tabId = z.number().int();

/** The same limits as the browser_* tools: a step or a script call went to the page unchecked (limit -1 dropped a line). */
const PARAM_VALUES: Readonly<Record<string, z.ZodType>> = {
  url: z.url(),
  ref: z.string(),
  target: targetSchema,
  tabId,
  frameId,
  trusted: z.boolean(),
  submit: z.boolean(),
  checked: z.boolean(),
  text: z.string(),
  key: z.string().min(1),
  option: z.union([z.string(), z.array(z.string()).min(1)]),
  expect: z.enum(['navigation', 'popup']),
  expectTimeoutMs: z.number().int().min(100).max(20_000),
  direction: z.enum(['up', 'down', 'left', 'right']),
  amount: z.number().int(),
  method: z.enum(['wheel', 'key']),
  scope: z.enum(['viewport', 'full']),
  limit: z.number().int().min(1).max(2000),
  offset: z.number().int().min(0),
  expression: z.string(),
  level: z.enum(['log', 'info', 'warn', 'error']),
  since: z.number(),
  accept: z.boolean(),
  promptText: z.string(),
  disarm: z.boolean(),
  paths: z.array(z.string().min(1)).min(1),
  mode: z.enum(ATTACH_MODES),
};
/** normalizeWaitParams checks the rest, with looser types for `value` */
const WAIT_VALUES: Readonly<Record<string, z.ZodType>> = { tabId, frameId };

const valuesOf = (action: string): Readonly<Record<string, z.ZodType>> =>
  action === 'wait_for' ? WAIT_VALUES : PARAM_VALUES;

/** Throws INVALID_PARAMS naming the first param whose value its browser_* tool would refuse. */
export function assertParamValues(action: string, params: Record<string, unknown>, where: string): void {
  const schemas = valuesOf(action);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || !Object.hasOwn(schemas, key)) continue;
    const r = schemas[key]!.safeParse(value);
    if (r.success) continue;
    const why = r.error.issues.map((i) => i.message).join('; ');
    throw new ExtAgentError('INVALID_PARAMS', `${where}: ${action} ${key}: ${why} (not performed)`);
  }
}

/** A {{param}} is filled in as text: "5" for a number param and "true" for a yes/no one become what the action takes. */
export function fromFilledText(action: string, key: string, value: unknown): unknown {
  const schemas = valuesOf(action);
  if (typeof value !== 'string' || !Object.hasOwn(schemas, key) || schemas[key]!.safeParse(value).success) return value;
  try {
    const parsed: unknown = JSON.parse(value);
    return schemas[key]!.safeParse(parsed).success ? parsed : value;
  } catch {
    return value;
  }
}

const quoted = (keys: string[]): string => keys.map((k) => JSON.stringify(k)).join(', ');

/** Throws INVALID_PARAMS naming unknown or missing keys; actions without an entry are not checked. */
export function assertKnownParams(action: string, params: Record<string, unknown>, where: string): void {
  const missing = (REQUIRED_KEYS[action] ?? []).filter((k) => params[k] === undefined || params[k] === null);
  if (missing.length > 0)
    throw new ExtAgentError('INVALID_PARAMS', `${where}: ${action} needs ${quoted(missing)} (not performed)`);
  const known = ACTION_PARAM_KEYS[action];
  if (!known) return;
  const unknown = Object.keys(params).filter((k) => !known.includes(k));
  if (unknown.length === 0) return;
  throw new ExtAgentError(
    'INVALID_PARAMS',
    `${where}: unknown param ${quoted(unknown)} for ${action} — known: ${known.join(', ') || '(none)'} (not performed)`,
  );
}
