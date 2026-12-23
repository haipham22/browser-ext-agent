/**
 * browser_script (R14, D76): the agent's JS runs in the extension's sandboxed Worker; each `browser.<method>(p)`
 * becomes ONE local command with a fixed wire action. Anything not in this map is refused.
 */

/** script method -> wire action (attach_files is left out: it needs the server-side file read path) */
export const SCRIPT_METHODS = {
  navigate: 'navigate',
  click: 'click',
  type: 'type',
  press: 'press',
  selectOption: 'select_option',
  setChecked: 'set_checked',
  scroll: 'scroll',
  waitFor: 'wait_for',
  newTab: 'tab_new',
  selectTab: 'tab_select',
  frames: 'frame_list',
  find: 'find',
  snapshot: 'snapshot',
  eval: 'eval_js',
  tabs: 'tab_list',
} as const;

export type ScriptMethod = keyof typeof SCRIPT_METHODS;

export const SCRIPT_LIMITS = {
  defaultTimeoutMs: 60_000,
  maxTimeoutMs: 300_000,
  maxCodeChars: 50_000,
  /** returned value, as JSON */
  maxResultChars: 20_000,
  /** one call's params, as JSON */
  maxParamsChars: 1_000_000,
  maxTrace: 200,
  maxLogs: 100,
  maxLogChars: 500,
} as const;

/** What the extension answers to script_run. */
export interface ScriptRunResult {
  ok: boolean;
  /** the script's return value (already cut to maxResultChars) */
  result?: unknown;
  error?: string;
  /** a call whose outcome is unknown (timeout / cancel mid-call): the page may have changed */
  unknownOutcome?: string;
  calls: number;
  trace: string[];
  traceDropped?: number;
  logs?: string[];
  logsDropped?: number;
}
