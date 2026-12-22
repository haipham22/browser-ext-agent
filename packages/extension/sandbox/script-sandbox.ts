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

const up = (scriptId: string, msg: unknown): void =>
  window.parent.postMessage({ kind: 'worker', scriptId, msg }, PARENT_ORIGIN);

function start(scriptId: string, startMsg: Record<string, unknown>): void {
  workers.get(scriptId)?.terminate();
  const w = new Worker(workerUrl);
  workers.set(scriptId, w);
  w.onmessage = (e: MessageEvent) => up(scriptId, e.data);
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
