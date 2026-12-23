/** Message envelope service worker <-> offscreen document for browser_script (D76). */
export const OFFSCREEN_TARGET = 'script-offscreen';
export const OFFSCREEN_PATH = 'offscreen.html';

export type ToOffscreen =
  | { target: typeof OFFSCREEN_TARGET; type: 'start'; scriptId: string; start: Record<string, unknown> }
  | { target: typeof OFFSCREEN_TARGET; type: 'reply'; scriptId: string; msg: unknown }
  | { target: typeof OFFSCREEN_TARGET; type: 'stop'; scriptId: string };

/** offscreen -> service worker: one message from a script's Worker */
export interface ScriptEvent {
  type: 'script_event';
  scriptId: string;
  msg: unknown;
}
