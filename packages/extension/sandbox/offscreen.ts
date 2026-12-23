import { OFFSCREEN_TARGET, type ScriptEvent, type ToOffscreen } from './messages.js';

/**
 * Offscreen document (D76): the only extension context that can embed the sandbox page (a service worker
 * has no DOM). It relays, nothing more — service worker <-> sandbox iframe <-> Worker. It holds no state
 * about the script: the service worker validates every call and decides what runs.
 */

const frame = document.getElementById('sandbox') as HTMLIFrameElement;
let markReady: () => void = () => {};
const ready = new Promise<void>((resolve) => (markReady = resolve));

// the sandbox page has a null origin: '*' is the only target origin that reaches it, and frame.contentWindow is fixed
const down = (m: unknown): void => frame.contentWindow?.postMessage(m, '*'); // NOSONAR: opaque-origin sandbox page (D76), the frame is fixed

window.addEventListener('message', (ev: MessageEvent) => {
  // 'null' = the sandbox page's opaque origin
  if (ev.source !== frame.contentWindow || ev.origin !== 'null') return;
  const m = ev.data as { kind?: string; scriptId?: unknown; msg?: unknown } | null;
  if (m?.kind === 'ready') markReady();
  else if (m?.kind === 'worker' && typeof m.scriptId === 'string') {
    const event: ScriptEvent = { type: 'script_event', scriptId: m.scriptId, msg: m.msg };
    void chrome.runtime.sendMessage(event).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
  const m = raw as ToOffscreen | null;
  if (m?.target !== OFFSCREEN_TARGET || sender.id !== chrome.runtime.id) return false;
  void ready.then(() => {
    if (m.type === 'start') down({ kind: 'start', scriptId: m.scriptId, start: m.start });
    else if (m.type === 'reply') down({ kind: 'to-worker', scriptId: m.scriptId, msg: m.msg });
    else if (m.type === 'stop') down({ kind: 'stop', scriptId: m.scriptId });
    sendResponse({ accepted: true });
  });
  return true;
});
