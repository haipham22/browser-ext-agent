import type { ActivityEntry } from '../src/shared/types.js';

/** Text of a side-panel row: tool names, status glyphs, times, search matching (pure). */

/** The log shows what the agent called (R31): wire actions are named after their MCP tool. */
const TOOL_NAME: Record<string, string> = {
  eval_js: 'browser_eval',
  frame_list: 'browser_frames',
  scenario_get: 'browser_scenario_run',
  script_run: 'browser_script',
  run_begin: 'run start',
  run_end: 'run end',
  run_list: 'browser_scenario_runs',
};
export const toolName = (action: string): string => TOOL_NAME[action] ?? `browser_${action}`;

export const STATUS_ICON: Record<ActivityEntry['status'], string> = { running: '⏳', ok: '✓', error: '✗', info: '' };

export function hhmmss(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour12: false });
}

export function matches(e: ActivityEntry, q: string): boolean {
  if (!q) return true;
  const agent = e.session ? `agent ${e.session}` : '';
  return [e.action, toolName(e.action), agent, e.target, e.error ?? ''].join(' ').toLowerCase().includes(q);
}
