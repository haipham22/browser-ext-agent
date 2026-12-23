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

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function clip(value: unknown): unknown {
  if (value === undefined) return null;
  let json: string;
  try {
    json = JSON.stringify(value);
  } catch {
    return String(value);
  }
  if (json === undefined) return String(value);
  return json.length <= SCRIPT_LIMITS.maxResultChars ? value : `${json.slice(0, SCRIPT_LIMITS.maxResultChars)}… (cut at ${SCRIPT_LIMITS.maxResultChars} chars)`;
}

export async function runScript(ctx: ToolCtx, code: string, o: ScriptOptions): Promise<string> {
  const timeoutMs = Math.min(o.timeoutMs ?? SCRIPT_LIMITS.defaultTimeoutMs, SCRIPT_LIMITS.maxTimeoutMs);
  const trace: TraceEntry[] = [];
  const logs: string[] = [];
  let calls = 0;
  // set once the tool call is over: a script still running in the background must not act on the page
  let closed: string | null = null;
  let unknownOutcome: string | null = null;

  // the whole script is ONE journaled step: every call is tagged with it, so a call cut off mid-flight leaves it in `intent`
  const runId = await beginRun(ctx, ['script'], { name: 'browser_script', signal: o.signal });
  const tag = runId ? { run: { runId, step: 0 } } : {};

  const call = async (name: string, action: string, params: Record<string, unknown>): Promise<unknown> => {
    if (closed) throw new ExtAgentError('COMMAND_CANCELLED', `browser.${name} refused: the script is ${closed}`);
    const p = o.tabId !== undefined && params.tabId === undefined ? { ...params, tabId: o.tabId } : params;
    const t = Date.now();
    calls++;
    try {
      const r = await ctx.send(action as Parameters<ToolCtx['send']>[0], p, tag);
      trace.push({ call: name, ok: true, ms: Date.now() - t });
      return r.result;
    } catch (e) {
      trace.push({ call: name, ok: false, ms: Date.now() - t, error: errText(e).slice(0, 300) });
      const c = codeOf(e);
      if (c && UNKNOWN_OUTCOME_CODES.has(c)) unknownOutcome ??= `browser.${name} outcome unknown: ${c}`;
      throw e;
    } finally {
      if (trace.length > SCRIPT_LIMITS.maxTrace) trace.splice(0, trace.length - SCRIPT_LIMITS.maxTrace);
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
    if (logs.length < 100) logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ').slice(0, 500));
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
      ...(logs.length ? { logs } : {}),
      runId: runId ?? 'not journaled (extension predates R9)',
    },
    null,
    1,
  );
}
