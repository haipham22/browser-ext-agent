import {
  type Command,
  ExtAgentError,
  SCRIPT_LIMITS,
  SCRIPT_METHODS,
  type RunTabs,
  type RunTag,
  UNKNOWN_OUTCOME_CODES,
  assertKnownParams,
  assertParamValues,
  runTagSchema,
} from '@haipham22/browser-ext-agent-shared';

import type { LocalResponse } from './script-host.js';

/** One browser_script run on the SW side (D76): its state, its params, and each call its Worker asks for. */

const SPECIAL = new Set(['snapshot', 'eval', 'tabs']);
export const WORKER_METHODS = Object.keys(SCRIPT_METHODS).filter((n) => !SPECIAL.has(n));

export type WorkerMsg =
  | { type: 'call'; id: number; name: string; params: string }
  | { type: 'log'; line: string }
  | { type: 'done'; ok: boolean; result?: string; error?: string; logsDropped?: number };

export type Outcome = { ok: true; result: unknown } | { ok: false; error: string };

interface ScriptRunCtx {
  scriptId: string;
  tabId?: number;
  session?: string;
  journal?: RunTag;
}

/** Bookkeeping of one script: its calls, logs, and whether more calls are allowed. */
export class ScriptRun {
  readonly trace: string[] = [];
  readonly logs: string[] = [];
  traceDropped = 0;
  logsDropped = 0;
  calls = 0;
  unknownOutcome?: string;
  closed: string | null = null;
  /** command id -> method name, for calls still running */
  readonly inflight = new Map<string, string>();
  settle: (o: Outcome) => void = () => {};
  readonly done = new Promise<Outcome>((resolve) => (this.settle = resolve));

  constructor(
    readonly ctx: ScriptRunCtx,
    readonly tabs: RunTabs,
  ) {}

  record(line: string): void {
    if (this.closed) return;
    this.trace.push(line);
    if (this.trace.length > SCRIPT_LIMITS.maxTrace)
      this.traceDropped += this.trace.splice(0, this.trace.length - SCRIPT_LIMITS.maxTrace).length;
  }

  log(line: string): void {
    if (this.logs.length >= SCRIPT_LIMITS.maxLogs) this.logsDropped++;
    else this.logs.push(line.slice(0, SCRIPT_LIMITS.maxLogChars));
  }
}

export const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function readParams(p: Record<string, unknown>): {
  code: string;
  timeoutMs: number;
  ctx: Omit<ScriptRunCtx, 'scriptId'>;
} {
  const code = typeof p.code === 'string' ? p.code : '';
  if (!code.trim()) throw new ExtAgentError('INVALID_PARAMS', 'script_run needs code');
  if (code.length > SCRIPT_LIMITS.maxCodeChars)
    throw new ExtAgentError('INVALID_PARAMS', `code is longer than ${SCRIPT_LIMITS.maxCodeChars} chars`);
  const asked =
    typeof p.timeoutMs === 'number' && Number.isFinite(p.timeoutMs) ? p.timeoutMs : SCRIPT_LIMITS.defaultTimeoutMs;
  const timeoutMs = Math.min(Math.max(1_000, asked), SCRIPT_LIMITS.maxTimeoutMs);
  const journal = runTagSchema.safeParse(p.journal);
  return {
    code,
    timeoutMs,
    ctx: {
      ...(typeof p.tabId === 'number' ? { tabId: p.tabId } : {}),
      ...(typeof p.session === 'string' ? { session: p.session } : {}),
      ...(journal.success ? { journal: journal.data } : {}),
    },
  };
}

/** Params of one Worker call -> command params, or the reason it is refused. */
export function callParams(
  run: ScriptRun,
  m: { name: unknown; params: unknown },
): { action: string; params: Record<string, unknown> } | string {
  const name = String(m.name).slice(0, 40);
  const action = Object.hasOwn(SCRIPT_METHODS, name) ? SCRIPT_METHODS[name as keyof typeof SCRIPT_METHODS] : undefined;
  if (!action || typeof m.params !== 'string' || m.params.length > SCRIPT_LIMITS.maxParamsChars)
    return `browser.${name} is not available`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(m.params);
  } catch {
    return 'params must be JSON';
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return `browser.${name} params must be an object`;
  const params: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };
  // the script acts as its MCP session, never as another one (R19 tab ownership, D70)
  delete params.session;
  try {
    assertKnownParams(action, params, `browser.${name}`);
    assertParamValues(action, params, `browser.${name}`);
  } catch (e) {
    return errMessage(e);
  }
  if (run.ctx.session) params.session = run.ctx.session;
  if (params.tabId === undefined) {
    try {
      const tab = run.tabs.tabFor(action);
      if (tab !== undefined) params.tabId = tab;
    } catch (e) {
      return errMessage(e);
    }
  }
  return { action, params };
}

export type WorkerCall = { id: unknown; name: unknown; params: unknown };

/** One `browser.<name>(p)` of a Worker: refused, or run as ONE local command, traced, answered. */
export async function runCall(
  run: ScriptRun,
  m: WorkerCall,
  exec: (cmd: Command) => Promise<LocalResponse>,
  now: () => number,
  reply: (x: Record<string, unknown>) => Promise<void>,
): Promise<void> {
  const { scriptId } = run.ctx;
  if (run.closed)
    return reply({ ok: false, error: `browser.${String(m.name).slice(0, 40)} refused: the script is ${run.closed}` });
  const call = callParams(run, m);
  if (typeof call === 'string') return reply({ ok: false, error: call });
  const name = String(m.name);
  run.calls++;
  const id = `${scriptId}#${run.calls}`;
  run.inflight.set(id, name);
  const t = now();
  const res = await exec({
    id,
    action: call.action,
    params: call.params,
    ...(run.ctx.journal ? { run: run.ctx.journal } : {}),
  } as Command);
  run.inflight.delete(id);
  const ms = now() - t;
  if (res.ok) {
    run.record(`${name} ok ${ms}ms`);
    run.tabs.after(call.action, call.params.tabId as number | undefined, res.result);
    return reply({ ok: true, value: res.result === undefined ? undefined : JSON.stringify(res.result) });
  }
  const code = res.error?.code ?? 'COMMAND_TIMEOUT';
  const raw = res.error?.message ?? code;
  const message = raw.startsWith(code) ? raw : `${code}: ${raw}`;
  run.record(`${name} FAIL ${ms}ms: ${message.slice(0, 300)}`);
  if ((UNKNOWN_OUTCOME_CODES as ReadonlySet<string>).has(code))
    run.unknownOutcome ??= `browser.${name} outcome unknown: ${code}`;
  return reply({ ok: false, error: message });
}
