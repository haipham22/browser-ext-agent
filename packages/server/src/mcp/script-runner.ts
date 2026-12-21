import vm from 'node:vm';

import { ExtAgentError, UNKNOWN_OUTCOME_CODES, type RunEndState } from '@haipham22/browser-ext-agent-shared';
import { beginRun, codeOf, finishRun } from './scenario-runner.js';
import type { ToolCtx } from './tool-helpers.js';

/**
 * browser_script (ROADMAP R14, D63): agent JS runs in a node:vm context whose
 * only capability is a `browser` object over the same ctx.send the scenario
 * runner uses. vm is NOT a security boundary — accepted because the agent
 * already has shell access (same argument as D56); the context simply has no
 * require / process / fs, so a script cannot reach them by accident.
 */

export const SCRIPT_LIMITS = { defaultTimeoutMs: 60_000, maxTimeoutMs: 300_000, maxResultChars: 20_000, maxTrace: 200 } as const;

/** method -> wire action; attach_files is left out (it needs the server-side file read path) */
const METHODS = {
  navigate: 'navigate',
  click: 'click',
  type: 'type',
  press: 'press',
  selectOption: 'select_option',
  setChecked: 'set_checked',
  scroll: 'scroll',
  waitFor: 'wait_for',
  newTab: 'tab_new',
  selectTab: 'tab_select',
  frames: 'frame_list',
  find: 'find',
} as const;

/** The script's own throw / reject, already turned into text inside the vm. */
class ScriptError extends Error {}

const CONTEXT_BOOTSTRAP = `(function (bridge, logHost, sleepHost, methodsJson) {
  'use strict';
  const quiet = (p) => { p.catch(() => {}); return p; }; // an un-awaited call must not become an unhandled rejection
  const call = (name, action, params) =>
    quiet((async () => {
      const json = JSON.stringify(params === undefined ? {} : params);
      let out;
      try { out = await bridge(name, action, json); } catch (e) { throw new Error(String(e)); }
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

const CONTEXT_SERIALIZE = `(() => {
  const max = ${SCRIPT_LIMITS.maxResultChars};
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

export interface TraceEntry {
  call: string;
  ok: boolean;
  ms: number;
  error?: string;
}

export interface ScriptOptions {
  tabId?: number;
  timeoutMs?: number;
  signal: AbortSignal;
}

function errText(e: unknown): string {
  // errors thrown inside the vm come from another realm: instanceof Error is false for them
  const err = e as { name?: unknown; message?: unknown } | null;
  if (err && typeof err === 'object' && typeof err.message === 'string') {
    const name = typeof err.name === 'string' ? err.name : 'Error';
    return name === 'Error' || err.message.includes(name) ? err.message : `${name}: ${err.message}`;
  }
  if (typeof e === 'object' && e !== null) {
    try {
      return JSON.stringify(e);
    } catch {
      // fall through to String()
    }
  }
  return String(e);
}

export async function runScript(ctx: ToolCtx, code: string, o: ScriptOptions): Promise<string> {
  const timeoutMs = Math.min(o.timeoutMs ?? SCRIPT_LIMITS.defaultTimeoutMs, SCRIPT_LIMITS.maxTimeoutMs);
  const trace: TraceEntry[] = [];
  const logs: string[] = [];
  let calls = 0;
  // set once the tool call is over: a script still running in the background must not act on the page
  let closed: string | null = null;
  // aborted when the script stops: in-flight calls are cancelled in the browser too (a hung eval is terminated)
  const stopped = new AbortController();
  const inflight = new Set<string>();
  let traceDropped = 0;
  let logsDropped = 0;
  let unknownOutcome: string | null = null;

  // the whole script is ONE journaled step: every call is tagged with it, so a call cut off mid-flight leaves it in `intent`
  const runId = await beginRun(ctx, ['script'], { name: 'browser_script', signal: o.signal });
  const tag = runId ? { run: { runId, step: 0 } } : {};

  const call = async (name: string, action: string, params: Record<string, unknown>): Promise<unknown> => {
    if (closed) throw new ExtAgentError('COMMAND_CANCELLED', `browser.${name} refused: the script is ${closed}`);
    const p = o.tabId !== undefined && params.tabId === undefined ? { ...params, tabId: o.tabId } : params;
    const t = Date.now();
    calls++;
    const key = `${calls}:${name}`;
    inflight.add(key);
    try {
      const r = await ctx.send(action as Parameters<ToolCtx['send']>[0], p, { ...tag, signal: AbortSignal.any([o.signal, stopped.signal]) });
      if (!closed) trace.push({ call: name, ok: true, ms: Date.now() - t });
      return r.result;
    } catch (e) {
      if (!closed) trace.push({ call: name, ok: false, ms: Date.now() - t, error: errText(e).slice(0, 300) });
      const c = codeOf(e);
      if (c && UNKNOWN_OUTCOME_CODES.has(c)) unknownOutcome ??= `browser.${name} outcome unknown: ${c}`;
      throw e;
    } finally {
      inflight.delete(key);
      if (trace.length > SCRIPT_LIMITS.maxTrace) traceDropped += trace.splice(0, trace.length - SCRIPT_LIMITS.maxTrace).length;
    }
  };

  const log = (line: string): void => {
    if (logs.length >= 100) logsDropped++;
    else logs.push(String(line).slice(0, 500));
  };
  // host side of the bridge: strings in, strings out, rejections are strings — no host object ever reaches the script
  const bridge = (name: string, action: string, paramsJson: string): Promise<string | undefined> =>
    call(name, action, JSON.parse(paramsJson) as Record<string, unknown>).then(
      (r) => (r === undefined ? undefined : JSON.stringify(r)),
      (e: unknown) => Promise.reject(errText(e)),
    );
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, Math.min(Math.max(0, Number(ms) || 0), timeoutMs)));

  // null prototype: the sandbox object is the script's `this`/globalThis — a host {} hands out the host Object/Function (D73)
  const context = vm.createContext(Object.create(null) as object, { name: 'browser_script', codeGeneration: { strings: false, wasm: false } });
  // D73: everything the script can touch is created INSIDE the vm realm; the host callbacks live only in this closure
  // (a host function in reach hands out the host's Function constructor — dogfood: shell access via this.constructor.constructor)
  (vm.runInContext(CONTEXT_BOOTSTRAP, context, { timeout: 1000 }) as (b: typeof bridge, l: typeof log, s: typeof sleep, m: string) => void)(
    bridge,
    log,
    sleep,
    JSON.stringify(METHODS),
  );

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const stop = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ExtAgentError('COMMAND_TIMEOUT', `script still running after ${timeoutMs}ms`)), timeoutMs);
    onAbort = () => reject(new ExtAgentError('COMMAND_CANCELLED', 'the agent aborted the call'));
    if (o.signal.aborted) onAbort();
    else o.signal.addEventListener('abort', onAbort, { once: true });
  });
  stop.catch(() => {}); // settles unobserved when the script ends first

  let ok = true;
  let result: unknown = null;
  let error: string | undefined;
  try {
    if (o.signal.aborted) throw new ExtAgentError('COMMAND_CANCELLED', 'the agent aborted the call before the script started');
    const script = new vm.Script(`(async () => {\n${code}\n})().then((v) => { __bea.out = v; }, (e) => { __bea.err = e; __bea.failed = true; });`, {
      filename: 'browser_script.js',
      lineOffset: -1,
    });
    // timeout bounds the synchronous part (a busy loop); awaits are bounded by `stop`
    const run = script.runInContext(context, { timeout: Math.min(timeoutMs, 10_000) }) as Promise<unknown>;
    await Promise.race([run, stop]);
    // serialized inside the vm under a timeout: a script's own toJSON / toString / getters must not run on the server thread
    const packed: unknown = vm.runInContext(CONTEXT_SERIALIZE, context, { timeout: 1000 });
    const out = typeof packed === 'string' ? (JSON.parse(packed) as { result?: unknown; failed?: boolean; error?: string }) : { failed: true, error: 'result could not be read' };
    if (out.failed) throw new ScriptError(String(out.error));
    result = out.result ?? null;
  } catch (e) {
    ok = false;
    error = errText(e);
    const c = codeOf(e);
    if (c === 'COMMAND_TIMEOUT' || c === 'COMMAND_CANCELLED') unknownOutcome ??= error;
  } finally {
    closed = ok ? 'finished' : 'stopped';
    for (const k of inflight) trace.push({ call: k.split(':')[1]!, ok: false, ms: 0, error: 'still running when the script stopped — cancelled in the browser' });
    stopped.abort();
    clearTimeout(timer);
    if (onAbort) o.signal.removeEventListener('abort', onAbort);
  }

  let state: RunEndState = 'ok';
  if (!ok) state = unknownOutcome ? 'interrupted' : 'stopped';
  const reason = ok ? `${calls} browser calls` : `${calls} browser calls; ${unknownOutcome ?? error}`;
  await finishRun(ctx, runId, state, reason.slice(0, 300));
  return JSON.stringify(
    {
      ok,
      state,
      ...(ok ? { result } : { error }),
      ...(state === 'interrupted' ? { note: 'a browser call may have acted on the page — inspect it before running again; nothing is replayed' } : {}),
      // one line per call keeps a long loop's trace cheap in context
      trace: trace.map((t) => `${t.call} ${t.ok ? 'ok' : 'FAIL'} ${t.ms}ms${t.error ? ': ' + t.error : ''}`),
      ...(traceDropped ? { traceDropped } : {}),
      ...(logs.length ? { logs } : {}),
      ...(logsDropped ? { logsDropped } : {}),
      runId: runId ?? 'not journaled (extension predates R9)',
    });
}
