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

function clip(value: unknown): unknown {
  if (value === undefined) return null;
  const max = SCRIPT_LIMITS.maxResultChars;
  if (typeof value === 'string') return value.length <= max ? value : `${value.slice(0, max)}… (cut at ${max} chars)`;
  let json: string | undefined;
  try {
    json = JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v instanceof Map ? Object.fromEntries(v) : v instanceof Set ? [...v] : v));
  } catch (e) {
    return `(result is not JSON-serializable: ${errText(e)})`;
  }
  if (json === undefined) return String(value);
  return json.length <= max ? JSON.parse(json) : `${json.slice(0, max)}… (cut at ${max} chars of JSON)`;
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

  const browser: Record<string, unknown> = {};
  for (const [name, action] of Object.entries(METHODS)) {
    browser[name] = (params: Record<string, unknown> = {}) => call(name, action, params);
  }
  browser.snapshot = async (params: Record<string, unknown> = {}) =>
    ((await call('snapshot', 'snapshot', params)) as { outline?: string } | undefined)?.outline ?? '';
  browser.eval = async (expression: string, params: Record<string, unknown> = {}) =>
    ((await call('eval', 'eval_js', { ...params, expression })) as { value?: unknown } | undefined)?.value;
  browser.tabs = () => call('tabs', 'tab_list', {});
  browser.sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.min(Math.max(0, ms), timeoutMs)));
  const log = (...a: unknown[]): void => {
    if (logs.length >= 100) logsDropped++;
    else logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ').slice(0, 500));
  };

  const context = vm.createContext({ browser: Object.freeze(browser), log }, {
    name: 'browser_script',
    codeGeneration: { strings: false, wasm: false },
  });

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
    const script = new vm.Script(`(async () => {\n${code}\n})()`, { filename: 'browser_script.js', lineOffset: -1 });
    // timeout bounds the synchronous part (a busy loop); awaits are bounded by `stop`
    const run = script.runInContext(context, { timeout: Math.min(timeoutMs, 10_000) }) as Promise<unknown>;
    result = clip(await Promise.race([run, stop]));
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
