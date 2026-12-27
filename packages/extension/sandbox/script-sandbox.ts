import { WORKER_SOURCE } from './worker-runtime.js';

/**
 * Manifest sandbox page (D76): null origin, no chrome.* APIs, CSP from manifest `content_security_policy.sandbox`
 * (eval allowed here only, every network request blocked). Hosts one Blob Worker per browser_script run and
 * relays its messages to the offscreen document that embeds this page. terminate() is the hard stop — it
 * also cuts a busy loop, which no in-thread timeout can.
 */

type FromParent =
  | { kind: 'start'; scriptId: string; start: Record<string, unknown> }
  | { kind: 'to-worker'; scriptId: string; msg: unknown }
  | { kind: 'stop'; scriptId: string };

// the parent is the offscreen document of this extension; its origin is the extension's
const PARENT_ORIGIN = new URL(location.href).origin;
const workerUrl = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
const workers = new Map<string, Worker>();
/** an awaited browser call takes longer than a millisecond: no ordinary script comes near this */
const MAX_MESSAGES_PER_S = 2_000;
const MAX_CHARS_PER_S = 5_000_000;

/** The runtime sends flat records of strings and numbers; anything else was posted around it and has no known size. */
function charsOf(msg: unknown): number {
  if (!msg || typeof msg !== 'object') return Infinity;
  let n = 0;
  for (const v of Object.values(msg)) {
    if (typeof v === 'string') n += v.length;
    else if (v && typeof v === 'object') return Infinity;
  }
  return n;
}

const up = (scriptId: string, msg: unknown): void =>
  window.parent.postMessage({ kind: 'worker', scriptId, msg }, PARENT_ORIGIN);

function start(scriptId: string, startMsg: Record<string, unknown>): void {
  workers.get(scriptId)?.terminate();
  const w = new Worker(workerUrl);
  workers.set(scriptId, w);
  let windowStart = 0;
  let inWindow = 0;
  let chars = 0;
  // every message costs a hop through Chrome's main process: a flood froze the whole browser past the time limit
  w.onmessage = (e: MessageEvent) => {
    const t = performance.now();
    if (t - windowStart > 1000) {
      windowStart = t;
      inWindow = 0;
      chars = 0;
    }
    chars += charsOf(e.data);
    if (++inWindow <= MAX_MESSAGES_PER_S && chars <= MAX_CHARS_PER_S) return up(scriptId, e.data);
    w.onmessage = null;
    w.terminate();
    workers.delete(scriptId);
    up(scriptId, {
      type: 'done',
      ok: false,
      error: `the script was stopped: more than ${MAX_MESSAGES_PER_S} messages or ${MAX_CHARS_PER_S} characters in a second (browser.* calls without await in a tight loop?)`,
    });
  };
  w.onerror = (e: ErrorEvent) => {
    e.preventDefault();
    up(scriptId, { type: 'done', ok: false, error: `script worker error: ${e.message}` });
  };
  w.postMessage({ ...startMsg, type: 'start' });
}

window.addEventListener('message', (ev: MessageEvent) => {
  if (ev.source !== window.parent || ev.origin !== PARENT_ORIGIN) return;
  const m = ev.data as FromParent | null;
  if (!m || typeof m !== 'object' || typeof m.scriptId !== 'string') return;
  if (m.kind === 'start') start(m.scriptId, m.start);
  else if (m.kind === 'to-worker') workers.get(m.scriptId)?.postMessage(m.msg);
  else if (m.kind === 'stop') {
    workers.get(m.scriptId)?.terminate();
    workers.delete(m.scriptId);
  }
});

window.parent.postMessage({ kind: 'ready' }, PARENT_ORIGIN);
