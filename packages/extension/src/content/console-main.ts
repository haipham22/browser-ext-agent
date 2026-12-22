/**
 * Console + exception capture in the MAIN world — the page's console can only
 * be patched from there (the isolated world has its own console object).
 * Channel to the isolated world: a dataset attribute on <html> (shared by both
 * worlds) + a plain Event — CustomEvent.detail is stripped across worlds.
 *
 * Nothing happens unless the isolated world turned capture on (D49): console
 * stays native, no attribute is written, no event fires — so a page with the
 * extension off sees neither overhead, MutationObserver noise nor a patched
 * console. The wrapper is installed when CAPTURE_ATTR appears and removed when
 * it goes away.
 */
import {
  CAPTURE_ATTR,
  LOG_DATASET_KEY,
  LOG_EVENT,
  LOG_LEVELS,
  MAX_LOG_TEXT,
  type LogLevel,
} from './console-channel.js';

type ConsoleFn = (...args: unknown[]) => void;

const root = document.documentElement;
const capturing = (): boolean => root.hasAttribute(CAPTURE_ATTR);

const emit = (level: LogLevel, text: string): void => {
  if (!capturing()) return;
  // synchronous hand-over: the isolated listener reads (and deletes) it inside dispatchEvent
  root.dataset[LOG_DATASET_KEY] = JSON.stringify({ level, text });
  document.dispatchEvent(new Event(LOG_EVENT));
  delete root.dataset[LOG_DATASET_KEY];
};

const fmt = (args: unknown[]): string =>
  args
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

const originals = new Map<LogLevel, ConsoleFn>();
const wrappers = new Map<LogLevel, ConsoleFn>();

function setWrapped(on: boolean): void {
  for (const level of LOG_LEVELS) {
    if (on && !wrappers.has(level)) {
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the caller's own `this` below
      const original = console[level] as ConsoleFn;
      const wrapper: ConsoleFn = function (this: unknown, ...args: unknown[]) {
        emit(level, fmt(args));
        original.apply(this, args);
      };
      originals.set(level, original);
      wrappers.set(level, wrapper);
      console[level] = wrapper;
    } else if (!on && wrappers.has(level)) {
      // the page may have patched console after us — never clobber its patch
      if (console[level] === wrappers.get(level)) console[level] = originals.get(level)!;
      wrappers.delete(level);
      originals.delete(level);
    }
  }
}

if (root) {
  setWrapped(capturing());
  new MutationObserver(() => setWrapped(capturing())).observe(root, {
    attributes: true,
    attributeFilter: [CAPTURE_ATTR],
  });
  window.addEventListener('error', (ev) => emit('error', `${ev.message} (${ev.filename}:${ev.lineno})`));
  window.addEventListener('unhandledrejection', (ev) => emit('error', `unhandledrejection: ${String(ev.reason)}`));
}
