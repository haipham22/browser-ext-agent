/**
 * Ring buffer for console + exceptions (D10), isolated world.
 * The PAGE's logs come from console-main.ts (MAIN world) over the channel in
 * console-channel.ts, only while capture is on (D49); wrap() below catches the
 * extension's own logs inside the page.
 */
import {
  CAPTURE_ATTR,
  LOG_DATASET_KEY,
  LOG_EVENT,
  LOG_LEVELS,
  MAX_LOG_CARRY,
  parsePageLogFrame,
  type LogEntry,
} from './console-channel.js';

export type { LogEntry } from './console-channel.js';

const MAX_ENTRIES = 500;

/**
 * R39: capture-early.js (document_start, registered only while enabled) and content.js (document_idle)
 * are separate bundles in the same isolated world — they share ONE buffer through this global.
 */
interface CaptureState {
  buffer: LogEntry[];
  installed: boolean;
  capturing: boolean;
  since: string | null;
  /** entries pushed out of the ring buffer since capture started (R55) */
  dropped: number;
}
const KEY = '__beaConsoleCapture';
const g = globalThis as unknown as Record<string, CaptureState | undefined>;
const state: CaptureState = (g[KEY] ??= { buffer: [], installed: false, capturing: false, since: null, dropped: 0 });
const buffer = state.buffer;

function push(e: LogEntry): void {
  if (!state.capturing) return;
  buffer.push(e);
  if (buffer.length > MAX_ENTRIES) {
    buffer.shift();
    state.dropped++;
  }
}

function pushOwn(level: LogEntry['level'], args: unknown[]): void {
  const text = args
    .map((a) => {
      if (a instanceof Error) return `${a.name}: ${a.message}`;
      if (typeof a === 'string') return a;
      try {
        return JSON.stringify(a);
      } catch {
        return String(a);
      }
    })
    .join(' ');
  push({ ts: Date.now(), level, text: text.slice(0, MAX_LOG_CARRY), source: 'extension' });
}

function install(): void {
  if (state.installed) return;
  state.installed = true;
  for (const level of LOG_LEVELS) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      pushOwn(level, args);
      original(...args);
    };
  }
  document.addEventListener(
    LOG_EVENT,
    () => {
      const root = document.documentElement;
      const raw = root.dataset[LOG_DATASET_KEY];
      delete root.dataset[LOG_DATASET_KEY];
      const entry = parsePageLogFrame(raw, Date.now());
      if (entry) push(entry);
    },
    true,
  );
  // uncaught errors reach the isolated world's window too — the MAIN wrapper reports them
}

export function startCapture(): void {
  install();
  if (!state.capturing) state.since = new Date().toISOString();
  state.capturing = true;
  document.documentElement.setAttribute(CAPTURE_ATTR, '');
}

export function stopCapture(): void {
  state.capturing = false;
  document.documentElement.removeAttribute(CAPTURE_ATTR);
}

/** When capture was switched on: logs written before (while the page loaded) are not in the buffer. */
export const capturingSince = (): string | null => (state.capturing ? state.since : null);

/** R55: how many older entries the 500-entry buffer pushed out — they are gone, not "never logged" */
export const droppedEntries = (): number => state.dropped;

export function getLogs(filter: { level?: string; since?: number }): LogEntry[] {
  return buffer.filter((e) => (!filter.level || e.level === filter.level) && (!filter.since || e.ts > filter.since));
}
