/**
 * Source run INSIDE the browser_script vm (D73). Everything the script can reach is created here, in the vm
 * realm; the host callbacks are only ever arguments of the bootstrap, kept in its closure.
 */

export const MAX_RESULT_CHARS = 20_000;

export const CONTEXT_BOOTSTRAP = `(function (bridge, logHost, sleepHost, methodsJson) {
  'use strict';
  const quiet = (p) => { p.catch(() => {}); return p; }; // an un-awaited call must not become an unhandled rejection
  const call = (name, action, params) =>
    quiet((async () => {
      const json = JSON.stringify(params === undefined ? {} : params);
      let out;
      try { out = await bridge(name, action, json); } catch (e) { throw new Error(String(e && e.message)); }
      return out === undefined ? undefined : JSON.parse(out);
    })());
  const browser = {};
  for (const [name, action] of Object.entries(JSON.parse(methodsJson))) browser[name] = (p) => call(name, action, p);
  browser.snapshot = async (p) => ((await call('snapshot', 'snapshot', p)) || {}).outline || '';
  browser.eval = async (expression, p) => ((await call('eval', 'eval_js', Object.assign({}, p, { expression: String(expression) }))) || {}).value;
  browser.tabs = () => call('tabs', 'tab_list', {});
  browser.sleep = (ms) => quiet((async () => { await sleepHost(Number(ms)); })());
  const log = (...a) => {
    let line;
    try { line = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '); } catch (e) { line = '(log value not serializable)'; }
    logHost(String(line));
  };
  Object.defineProperty(globalThis, 'browser', { value: Object.freeze(browser) });
  Object.defineProperty(globalThis, 'log', { value: Object.freeze(log) });
  Object.defineProperty(globalThis, '__bea', { value: {} });
})`;

export const CONTEXT_SERIALIZE = `(() => {
  const max = ${MAX_RESULT_CHARS};
  const s = globalThis.__bea;
  if (s.failed) {
    const e = s.err;
    let m;
    try {
      if (e && typeof e === 'object' && typeof e.message === 'string') {
        const n = typeof e.name === 'string' ? e.name : 'Error';
        m = n === 'Error' || e.message.includes(n) ? e.message : n + ': ' + e.message;
      } else m = typeof e === 'object' && e !== null ? JSON.stringify(e) : String(e);
    } catch (x) { m = '(thrown value could not be read)'; }
    return JSON.stringify({ failed: true, error: String(m) });
  }
  const v = s.out;
  if (v === undefined) return JSON.stringify({ result: null });
  if (typeof v === 'string') return JSON.stringify({ result: v.length <= max ? v : v.slice(0, max) + '… (cut at ' + max + ' chars)' });
  let j;
  try {
    j = JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? String(x) : x instanceof Map ? Object.fromEntries(x) : x instanceof Set ? [...x] : x));
  } catch (x) {
    return JSON.stringify({ result: '(result is not JSON-serializable: ' + String(x && x.message) + ')' });
  }
  if (j === undefined) return JSON.stringify({ result: String(v) });
  return j.length <= max ? '{"result":' + j + '}' : JSON.stringify({ result: j.slice(0, max) + '… (cut at ' + max + ' chars of JSON)' });
})()`;
