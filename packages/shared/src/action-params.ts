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

/** Throws INVALID_PARAMS naming the unknown keys; actions without an entry are not checked. */
export function assertKnownParams(action: string, params: Record<string, unknown>, where: string): void {
  const known = ACTION_PARAM_KEYS[action];
  if (!known) return;
  const unknown = Object.keys(params).filter((k) => !known.includes(k));
  if (unknown.length === 0) return;
  throw new ExtAgentError(
    'INVALID_PARAMS',
    `${where}: unknown param ${unknown.map((k) => `"${k}"`).join(', ')} for ${action} — known: ${known.join(', ') || '(none)'} (not performed)`,
  );
}
