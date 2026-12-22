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
  MAX_LOG_TEXT,
  parsePageLogFrame,
  type LogEntry,
} from './console-channel.js';

export type { LogEntry } from './console-channel.js';

const MAX_ENTRIES = 500;
const buffer: LogEntry[] = [];
let installed = false;
let capturing = false;
let since: string | null = null;

function push(e: LogEntry): void {
  if (!capturing) return;
  buffer.push(e);
  if (buffer.length > MAX_ENTRIES) buffer.shift();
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
    .join(' ')
    .slice(0, MAX_LOG_TEXT);
  push({ ts: Date.now(), level, text, source: 'extension' });
}

function install(): void {
  if (installed) return;
  installed = true;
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
  if (!capturing) since = new Date().toISOString();
  capturing = true;
  document.documentElement.setAttribute(CAPTURE_ATTR, '');
}

export function stopCapture(): void {
  capturing = false;
  document.documentElement.removeAttribute(CAPTURE_ATTR);
}

/** When capture was switched on: logs written before (while the page loaded) are not in the buffer. */
export const capturingSince = (): string | null => (capturing ? since : null);

export function getLogs(filter: { level?: string; since?: number }): LogEntry[] {
  return buffer.filter((e) => (!filter.level || e.level === filter.level) && (!filter.since || e.ts > filter.since));
}
