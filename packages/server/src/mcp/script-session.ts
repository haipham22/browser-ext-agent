import { ExtAgentError, UNKNOWN_OUTCOME_CODES } from '@haipham22/browser-ext-agent-shared';
import { codeOf } from './scenario-runner.js';
import type { ToolCtx } from './tool-helpers.js';

/** Bookkeeping for one browser_script run: the browser calls it made, its logs, whether more calls are allowed. */

export const SCRIPT_MAX_TRACE = 200;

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

export function errText(e: unknown): string {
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
export class ScriptSession {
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
    if (this.trace.length > SCRIPT_MAX_TRACE) this.traceDropped += this.trace.splice(0, this.trace.length - SCRIPT_MAX_TRACE).length;
  }
}
