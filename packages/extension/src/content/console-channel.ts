/**
 * Console channel between the MAIN-world wrapper (console-main.ts) and the
 * isolated-world buffer (console-capture.ts), pure so it can be unit-tested.
 *
 * The page shares the DOM, so it can read the capture flag and write a frame
 * itself (D49). That is no new power — a page controls its own console anyway —
 * so a frame is trusted for its shape only: the isolated world stamps ts,
 * checks the level, clips the text, and every entry is labelled source "page".
 */
export const CAPTURE_ATTR = 'data-bea-capture';
/** dataset key of `data-bea-log` — the frame being handed over, removed right after reading */
export const LOG_DATASET_KEY = 'beaLog';
export const LOG_EVENT = 'bea-log';
export const MAX_LOG_TEXT = 500;
/** kept so the text is redacted before it is cut to MAX_LOG_TEXT: a token cut first keeps a readable half */
export const MAX_LOG_CARRY = 4000;

/** R55: a cut entry says so */
export const clipLog = (s: string): string => (s.length > MAX_LOG_TEXT ? `${s.slice(0, MAX_LOG_TEXT - 1)}…` : s);

export const LOG_LEVELS = ['log', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface LogEntry {
  ts: number;
  level: LogLevel;
  text: string;
  /** page = written by page code (untrusted data); extension = the content script's own console */
  source: 'page' | 'extension';
}

export function parsePageLogFrame(raw: string | undefined, now: number): LogEntry | null {
  if (!raw) return null;
  let d: unknown;
  try {
    d = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!d || typeof d !== 'object') return null;
  const { level, text } = d as { level?: unknown; text?: unknown };
  if (typeof level !== 'string' || !(LOG_LEVELS as readonly string[]).includes(level)) return null;
  if (typeof text !== 'string') return null;
  return { ts: now, level: level as LogLevel, text: text.slice(0, MAX_LOG_CARRY), source: 'page' };
}

/** console_logs leaves the page like a snapshot does: through the user's sensitivePatterns (A5). */
export function redactEntries(entries: LogEntry[], redact: (s: string) => string): LogEntry[] {
  return entries.map((e) => ({ ...e, text: redact(e.text) }));
}
