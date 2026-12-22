/**
 * Startup/event logging on stderr (stdout is the MCP stdio channel).
 * Format: "HH:MM:SS INFO  message key=value ..."; colors only on a terminal,
 * so MCP client logs stay plain text.
 */

export type Level = 'INFO' | 'WARN' | 'ERROR';
export type Fields = Record<string, string | number | boolean | undefined | null>;

const COLOR = process.stderr.isTTY === true;
const ANSI = {
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  cyan: '\x1b[36m',
};
export type Paint = keyof typeof ANSI;

export function paint(c: Paint, s: string): string {
  return COLOR ? `${ANSI[c]}${s}\x1b[0m` : s;
}

function hhmmss(d: Date): string {
  return d.toTimeString().slice(0, 8);
}

export function formatFields(f: Fields = {}): string {
  return Object.entries(f)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}=${v}`)
    .join(' ');
}

/** Pure line formatter (no color) — tested. */
export function formatLine(level: Level, msg: string, fields?: Fields, now = new Date()): string {
  const f = formatFields(fields);
  return `${hhmmss(now)} ${level.padEnd(5)} ${msg}${f ? ' ' + f : ''}`;
}

const LEVEL_COLOR: Record<Level, Paint> = { INFO: 'green', WARN: 'yellow', ERROR: 'red' };

function write(level: Level, msg: string, fields?: Fields): void {
  const now = new Date();
  const f = formatFields(fields);
  const suffix = f ? ' ' + paint('dim', f) : '';
  const line = COLOR
    ? `${paint('dim', hhmmss(now))} ${paint(LEVEL_COLOR[level], level.padEnd(5))} ${msg}${suffix}`
    : formatLine(level, msg, fields, now);
  process.stderr.write(line + '\n');
}

export const log = {
  info: (msg: string, fields?: Fields) => write('INFO', msg, fields),
  warn: (msg: string, fields?: Fields) => write('WARN', msg, fields),
  error: (msg: string, fields?: Fields) => write('ERROR', msg, fields),
};

/** Free-form block (the "what to paste where" banner). */
export function printBlock(lines: string[]): void {
  process.stderr.write('\n' + lines.join('\n') + '\n\n');
}
