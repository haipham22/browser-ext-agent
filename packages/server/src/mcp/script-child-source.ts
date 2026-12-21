/**
 * Source of the browser_script child process (D74), run as
 * `node --permission --disallow-code-generation-from-strings -e <this>` with an empty env and an IPC channel.
 * The OS process is the boundary: no fs, no child processes, no workers (Node permission model);
 * before the agent's code runs, everything that could reach the network or the host is removed from
 * its reach (process, require, fetch, WebSocket), eval / Function / dynamic import() are disabled.
 * The only capability left is `browser.*`, which asks the parent over IPC (strings only).
 */

export const MAX_RESULT_CHARS = 20_000;

export const CHILD_SOURCE = String.raw`'use strict';
const vm = require('vm');
const proc = process;
const send = (m) => { if (proc.connected) proc.send(m); };
const pending = new Map();
let seq = 0;
proc.on('unhandledRejection', () => {}); // an un-awaited rejection must not kill the run
proc.on('message', (m) => {
  if (!m || typeof m !== 'object') return;
  if (m.type === 'reply') {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.ok) p.resolve(m.value === undefined ? undefined : JSON.parse(m.value));
    else p.reject(new Error(String(m.error)));
  } else if (m.type === 'start' && !globalThis.__started) {
    Object.defineProperty(globalThis, '__started', { value: true });
    run(m);
  }
});

const quiet = (p) => { p.catch(() => {}); return p; };
const call = (name, params) =>
  quiet(new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    send({ type: 'call', id, name, params: JSON.stringify(params === undefined ? {} : params) });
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

async function run({ code, methods, sleepCap, max }) {
  const browser = {};
  for (const name of methods) browser[name] = (p) => call(name, p);
  browser.snapshot = async (p) => ((await call('snapshot', p)) || {}).outline || '';
  browser.eval = async (expression, p) => ((await call('eval', Object.assign({}, p, { expression: String(expression) }))) || {}).value;
  browser.tabs = () => call('tabs', {});
  browser.sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(Math.max(0, Number(ms) || 0), sleepCap)));
  const log = (...a) => {
    let line;
    try { line = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '); } catch (e) { line = '(log value not serializable)'; }
    send({ type: 'log', line: String(line).slice(0, 500) });
  };
  // compiled BEFORE the lockdown (vm needs require); runs after it
  let script;
  try {
    script = new vm.Script('(async () => {\n' + code + '\n})()', { filename: 'browser_script.js', lineOffset: -1 });
  } catch (e) {
    send({ type: 'done', ok: false, error: describe(e) });
    return;
  }
  for (const k of ['fetch', 'WebSocket', 'EventSource', 'require', 'module', 'exports', '__filename', '__dirname']) {
    try { delete globalThis[k]; } catch (e) { /* not configurable: left as is */ }
  }
  Object.defineProperty(globalThis, 'process', { value: undefined, configurable: false, writable: false });
  Object.defineProperty(globalThis, 'browser', { value: Object.freeze(browser) });
  Object.defineProperty(globalThis, 'log', { value: Object.freeze(log) });
  let out;
  try {
    // no importModuleDynamically: import() inside the script fails
    const v = await script.runInThisContext({ timeout: 10000 });
    out = { type: 'done', ok: true, result: pack(v, max) };
  } catch (e) {
    out = { type: 'done', ok: false, error: describe(e) };
  }
  send(out);
}
`;
