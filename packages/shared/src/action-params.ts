import { ExtAgentError } from './errors.js';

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
