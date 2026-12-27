/**
 * Source of the browser_script Worker (D76). script-sandbox.ts turns it into a Blob Worker inside the
 * manifest sandbox page: null origin, no chrome.* APIs, and the sandbox CSP forbids every network
 * request (connect-src 'none'). The agent's code is compiled here with new Function — the ONE
 * code-generation sink of the extension, allowed only by the sandbox CSP and exempted by name in the
 * store gate (scripts/check-store-bundle.mjs). Its only capability is `browser.*`: each call is posted
 * up as {name, params-JSON}; the service worker maps the name to a fixed action (unknown names refused)
 * and runs it as one ordinary command — this Worker is treated as untrusted.
 *
 * Messages up:   {type:'call', id, name, params} | {type:'log', line} | {type:'done', ok, result | error}
 * Messages down: {type:'start', code, methods, sleepCap, max} | {type:'reply', id, ok, value | error}
 */
export const WORKER_SOURCE = String.raw`'use strict';
(() => {
  const post = self.postMessage.bind(self);
  // both reach Chrome's main process without the limits of log(): a loop over either froze the browser
  delete Object.getPrototypeOf(self).postMessage;
  for (const k of Object.keys(self.console || {})) self.console[k] = () => {};
  const pending = new Map();
  let seq = 0;
  let started = false;
  // an un-awaited rejected browser call must not end the run
  self.addEventListener('unhandledrejection', (e) => e.preventDefault());

  self.addEventListener('message', (ev) => {
    const m = ev.data;
    if (!m || typeof m !== 'object') return;
    if (m.type === 'reply') {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.ok) p.resolve(m.value === undefined ? undefined : JSON.parse(m.value));
      else p.reject(new Error(String(m.error)));
    } else if (m.type === 'start' && !started) {
      started = true;
      run(m);
    }
  });

  const quiet = (p) => { p.catch(() => {}); return p; };
  const call = (name, params) =>
    quiet(new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      post({ type: 'call', id, name, params: JSON.stringify(params === undefined ? {} : params) });
    }));

  function describe(e) {
    try {
      if (e && typeof e === 'object' && typeof e.message === 'string') {
        const n = typeof e.name === 'string' ? e.name : 'Error';
        return n === 'Error' || e.message.includes(n) ? e.message : n + ': ' + e.message;
      }
      return typeof e === 'object' && e !== null ? JSON.stringify(e) : String(e);
    } catch (x) {
      return '(thrown value could not be read)';
    }
  }

  function pack(v, max) {
    if (v === undefined) return JSON.stringify(null);
    if (typeof v === 'string') return JSON.stringify(v.length <= max ? v : v.slice(0, max) + '… (cut at ' + max + ' chars)');
    let j;
    try {
      j = JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? String(x) : x instanceof Map ? Object.fromEntries(x) : x instanceof Set ? [...x] : x));
    } catch (x) {
      return JSON.stringify('(result is not JSON-serializable: ' + describe(x) + ')');
    }
    if (j === undefined) return JSON.stringify(String(v));
    return j.length <= max ? j : JSON.stringify(j.slice(0, max) + '… (cut at ' + max + ' chars of JSON)');
  }

  async function run({ code, methods, sleepCap, max, maxLogs }) {
    const browser = {};
    for (const name of methods) browser[name] = (p) => call(name, p);
    browser.snapshot = async (p) => {
      const s = (await call('snapshot', p)) || {};
      // the paging footer of browser_snapshot: without it a loop stopped after the first page
      const more = s.nextOffset ? '\n(' + s.total + ' entries — next page: browser.snapshot({scope:"full", offset:' + s.nextOffset + '}))' : '';
      return (s.outline || '') + more;
    };
    // takes ("expr", {tabId}) or the tool's own params object {expression, tabId} (dogfood r2)
    browser.eval = async (expression, p) => {
      const params = expression && typeof expression === 'object' ? Object.assign({}, expression) : Object.assign({}, p, { expression: String(expression) });
      return ((await call('eval', params)) || {}).value;
    };
    browser.tabs = () => call('tabs', {});
    browser.sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(Math.max(0, Number(ms) || 0), sleepCap)));
    let logged = 0;
    const log = (...a) => {
      // past the kept lines nothing is posted: a log in a tight loop flooded Chrome's main process
      if (++logged > maxLogs) return;
      let line;
      try { line = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '); } catch (e) { line = '(log value not serializable)'; }
      post({ type: 'log', line: String(line).slice(0, 500) });
    };
    let fn;
    try {
      fn = new Function('browser', 'log', '"use strict";\nreturn (async () => {\n' + code + '\n})();');
    } catch (e) {
      post({ type: 'done', ok: false, error: describe(e) });
      return;
    }
    // defence in depth: the sandbox CSP (connect-src 'none') is what actually blocks the network
    for (const k of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'WebTransport', 'importScripts', 'Worker', 'SharedWorker', 'BroadcastChannel', 'indexedDB', 'caches']) {
      try { Object.defineProperty(self, k, { value: undefined, configurable: false, writable: false }); } catch (e) { /* left as is */ }
    }
    let out;
    try {
      const api = Object.freeze(browser);
      const names = Object.keys(browser).join(', ');
      // browser.applyConfig() used to fail as "is not a function" — say what exists instead (R35)
      const guarded = new Proxy(api, {
        get(t, k) {
          if (typeof k !== 'string' || k in t || k === 'then') return t[k];
          return () => Promise.reject(new Error('INVALID_PARAMS: browser.' + k + ' does not exist — available: ' + names));
        },
      });
      const v = await fn(guarded, Object.freeze(log));
      out = { type: 'done', ok: true, result: pack(v, max) };
    } catch (e) {
      out = { type: 'done', ok: false, error: describe(e) };
    }
    if (logged > maxLogs) out.logsDropped = logged - maxLogs;
    post(out);
  }
})();
`;
