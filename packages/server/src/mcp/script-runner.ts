import vm from 'node:vm';

import { ExtAgentError, UNKNOWN_OUTCOME_CODES, type RunEndState } from '@haipham22/browser-ext-agent-shared';
import { beginRun, codeOf, finishRun } from './scenario-runner.js';
import { CONTEXT_BOOTSTRAP, CONTEXT_SERIALIZE, MAX_RESULT_CHARS } from './script-context-sources.js';
import type { ToolCtx } from './tool-helpers.js';

/**
 * browser_script (ROADMAP R14, D63): agent JS runs in a node:vm context whose
 * only capability is a `browser` object over the same ctx.send the scenario
 * runner uses. vm is NOT a security boundary — accepted because the agent
 * already has shell access (same argument as D56); the context simply has no
 * require / process / fs, so a script cannot reach them by accident.
 */

export const SCRIPT_LIMITS = { defaultTimeoutMs: 60_000, maxTimeoutMs: 300_000, maxResultChars: MAX_RESULT_CHARS, maxTrace: 200 } as const;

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
  if (e instanceof ExtAgentError) return e.message;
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

/** Per-run state of one browser_script call: the browser calls it made and whether more are allowed. */
class ScriptSession {
  readonly trace: TraceEntry[] = [];
  readonly logs: string[] = [];
  calls = 0;
  traceDropped = 0;
  logsDropped = 0;
  unknownOutcome: string | null = null;
  // set once the tool call is over: a script still running in the background must not act on the page
  private closed: string | null = null;
  // aborted when the script stops: in-flight calls are cancelled in the browser too
  private readonly stopped = new AbortController();
  private readonly inflight = new Set<string>();

  constructor(
    private readonly ctx: ToolCtx,
    private readonly o: ScriptOptions,
    private readonly tag: { run?: { runId: string; step: number } },
  ) {}

  async call(name: string, action: string, params: Record<string, unknown>): Promise<unknown> {
    if (this.closed) throw new ExtAgentError('COMMAND_CANCELLED', `browser.${name} refused: the script is ${this.closed}`);
    const p = this.o.tabId !== undefined && params.tabId === undefined ? { ...params, tabId: this.o.tabId } : params;
    const t = Date.now();
    this.calls++;
    const key = `${this.calls}:${name}`;
    this.inflight.add(key);
    try {
      const signal = AbortSignal.any([this.o.signal, this.stopped.signal]);
      const r = await this.ctx.send(action as Parameters<ToolCtx['send']>[0], p, { ...this.tag, signal });
      this.record({ call: name, ok: true, ms: Date.now() - t });
      return r.result;
    } catch (e) {
      this.record({ call: name, ok: false, ms: Date.now() - t, error: errText(e).slice(0, 300) });
      const c = codeOf(e);
      if (c && UNKNOWN_OUTCOME_CODES.has(c)) this.unknownOutcome ??= `browser.${name} outcome unknown: ${c}`;
      throw e;
    } finally {
      this.inflight.delete(key);
    }
  }

  log(line: string): void {
    if (this.logs.length >= 100) this.logsDropped++;
    else this.logs.push(String(line).slice(0, 500));
  }

  /** No more browser calls; calls still in flight are cancelled and listed. */
  close(ok: boolean): void {
    this.closed = ok ? 'finished' : 'stopped';
    for (const k of this.inflight) this.trace.push({ call: k.split(':')[1]!, ok: false, ms: 0, error: 'still running when the script stopped — cancelled in the browser' });
    this.stopped.abort();
  }

  private record(t: TraceEntry): void {
    if (this.closed) return;
    this.trace.push(t);
    if (this.trace.length > SCRIPT_LIMITS.maxTrace) this.traceDropped += this.trace.splice(0, this.trace.length - SCRIPT_LIMITS.maxTrace).length;
  }
}

/** Rejects on the overall timeout or the agent's abort; dispose() when the script settled first. */
function stopper(timeoutMs: number, signal: AbortSignal): { stop: Promise<never>; dispose: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const stop = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ExtAgentError('COMMAND_TIMEOUT', `script still running after ${timeoutMs}ms`)), timeoutMs);
    onAbort = () => reject(new ExtAgentError('COMMAND_CANCELLED', 'the agent aborted the call'));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  stop.catch(() => {}); // settles unobserved when the script ends first
  return {
    stop,
    dispose: () => {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    },
  };
}

/** A fresh vm context whose only globals are built inside it (D73). */
function scriptContext(session: ScriptSession, timeoutMs: number): vm.Context {
  // host side of the bridge: strings in, strings out — no host object ever reaches the script
  const bridge = async (name: string, action: string, paramsJson: string): Promise<string | undefined> => {
    try {
      const r = await session.call(name, action, JSON.parse(paramsJson) as Record<string, unknown>);
      return r === undefined ? undefined : JSON.stringify(r);
    } catch (e) {
      // caught inside the bootstrap closure and re-thrown there as a vm-realm Error carrying only this text
      throw new Error(errText(e));
    }
  };
  const log = (line: string): void => session.log(line);
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, Math.min(Math.max(0, Number(ms) || 0), timeoutMs)));
  // null prototype: the sandbox object is the script's `this`/globalThis — a host {} hands out the host Object/Function
  const context = vm.createContext(Object.create(null) as object, { name: 'browser_script', codeGeneration: { strings: false, wasm: false } });
  // the host callbacks live only in the bootstrap's closure (dogfood: shell access via this.constructor.constructor)
  (vm.runInContext(CONTEXT_BOOTSTRAP, context, { timeout: 1000 }) as (b: typeof bridge, l: typeof log, s: typeof sleep, m: string) => void)( // NOSONAR S1523 — fixed bootstrap source from script-context-sources.ts
    bridge,
    log,
    sleep,
    JSON.stringify(METHODS),
  );
  return context;
}

/** Run the script; its value or its own throw come back as text serialized inside the vm. */
async function evaluate(context: vm.Context, code: string, timeoutMs: number, stop: Promise<never>): Promise<unknown> {
  const script = new vm.Script(`(async () => {\n${code}\n})().then((v) => { __bea.out = v; }, (e) => { __bea.err = e; __bea.failed = true; });`, { // NOSONAR S1523 — running the agent's script is the tool's purpose (D63); sandbox per D73
    filename: 'browser_script.js',
    lineOffset: -1,
  });
  // timeout bounds the synchronous part (a busy loop); awaits are bounded by `stop`
  const run = script.runInContext(context, { timeout: Math.min(timeoutMs, 10_000) }) as Promise<unknown>;
  await Promise.race([run, stop]);
  // serialized inside the vm under a timeout: a script's own toJSON / toString / getters must not run on the server thread
  const packed: unknown = vm.runInContext(CONTEXT_SERIALIZE, context, { timeout: 1000 }); // NOSONAR S1523 — fixed serializer source from script-context-sources.ts
  const out = typeof packed === 'string' ? (JSON.parse(packed) as { result?: unknown; failed?: boolean; error?: string }) : { failed: true, error: 'result could not be read' };
  if (out.failed) throw new ScriptError(String(out.error));
  return out.result ?? null;
}

export async function runScript(ctx: ToolCtx, code: string, o: ScriptOptions): Promise<string> {
  const timeoutMs = Math.min(o.timeoutMs ?? SCRIPT_LIMITS.defaultTimeoutMs, SCRIPT_LIMITS.maxTimeoutMs);
  // the whole script is ONE journaled step: every call is tagged with it, so a call cut off mid-flight leaves it in `intent`
  const runId = await beginRun(ctx, ['script'], { name: 'browser_script', signal: o.signal });
  const session = new ScriptSession(ctx, o, runId ? { run: { runId, step: 0 } } : {});
  const context = scriptContext(session, timeoutMs);
  const { stop, dispose } = stopper(timeoutMs, o.signal);

  let ok = true;
  let result: unknown = null;
  let error: string | undefined;
  try {
    if (o.signal.aborted) throw new ExtAgentError('COMMAND_CANCELLED', 'the agent aborted the call before the script started');
    result = await evaluate(context, code, timeoutMs, stop);
  } catch (e) {
    ok = false;
    error = errText(e);
    const c = codeOf(e);
    if (c === 'COMMAND_TIMEOUT' || c === 'COMMAND_CANCELLED') session.unknownOutcome ??= error;
  } finally {
    session.close(ok);
    dispose();
  }

  let state: RunEndState = 'ok';
  if (!ok) state = session.unknownOutcome ? 'interrupted' : 'stopped';
  const reason = ok ? `${session.calls} browser calls` : `${session.calls} browser calls; ${session.unknownOutcome ?? error}`;
  await finishRun(ctx, runId, state, reason.slice(0, 300));
  const { trace, logs, traceDropped, logsDropped } = session;
  return JSON.stringify({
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
