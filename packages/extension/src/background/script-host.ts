import {
  type Command,
  ExtAgentError,
  RunTabs,
  SCRIPT_LIMITS,
  SCRIPT_METHODS,
  type RunTag,
  type ScriptRunResult,
  UNKNOWN_OUTCOME_CODES,
  assertKnownParams,
  runTagSchema,
} from '@haipham22/browser-ext-agent-shared';
import { OFFSCREEN_TARGET, type ToOffscreen } from '../../sandbox/messages.js';

/**
 * browser_script host in the service worker (R14, D76). The agent's code runs in a Worker inside the
 * manifest sandbox page (embedded by the offscreen document); this side treats that Worker as untrusted:
 * every `browser.<name>(p)` it asks for is mapped to a FIXED action (unknown names refused), stripped of a
 * forged session, and run as ONE ordinary local command — same pipeline as a tool call (domain guard, tab
 * ownership, lanes, activity log, run journal). Timeout or abort stops the Worker (terminate) and cancels
 * the calls still in flight.
 */

export interface LocalResponse {
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string };
}

export interface ScriptHostDeps {
  /** run one command through the normal pipeline (never throws) */
  exec(cmd: Command): Promise<LocalResponse>;
  /** cancel a command started by exec */
  cancel(id: string): void;
  /** message to the offscreen document */
  send(m: ToOffscreen): Promise<void>;
  /** make sure the offscreen document (and its sandbox iframe) exists */
  openDoc(): Promise<void>;
  /** close it — called when no script is left running */
  closeDoc(): Promise<void>;
  /** the active tab when a script starts: it stays there even if the user switches tabs */
  activeTab?(): Promise<number | undefined>;
  now?: () => number;
}

/** methods the Worker builds generically; snapshot / eval / tabs have their own shape there */
const SPECIAL = new Set(['snapshot', 'eval', 'tabs']);
export const WORKER_METHODS = Object.keys(SCRIPT_METHODS).filter((n) => !SPECIAL.has(n));

type WorkerMsg =
  | { type: 'call'; id: number; name: string; params: string }
  | { type: 'log'; line: string }
  | { type: 'done'; ok: boolean; result?: string; error?: string };

type Outcome = { ok: true; result: unknown } | { ok: false; error: string };

interface ScriptRunCtx {
  scriptId: string;
  tabId?: number;
  session?: string;
  journal?: RunTag;
}

/** Bookkeeping of one script: its calls, logs, and whether more calls are allowed. */
class ScriptRun {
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

const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function readParams(p: Record<string, unknown>): {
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
function callParams(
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

export function createScriptHost(deps: ScriptHostDeps) {
  const now = deps.now ?? Date.now;
  const runs = new Map<string, ScriptRun>();

  const toWorker = (scriptId: string, msg: unknown): Promise<void> =>
    deps.send({ target: OFFSCREEN_TARGET, type: 'reply', scriptId, msg }).catch(() => {});

  async function handleCall(run: ScriptRun, m: { id: unknown; name: unknown; params: unknown }): Promise<void> {
    const { scriptId } = run.ctx;
    const reply = (x: Record<string, unknown>): Promise<void> => toWorker(scriptId, { type: 'reply', id: m.id, ...x });
    if (run.closed)
      return reply({ ok: false, error: `browser.${String(m.name).slice(0, 40)} refused: the script is ${run.closed}` });
    const call = callParams(run, m);
    if (typeof call === 'string') return reply({ ok: false, error: call });
    const name = String(m.name);
    run.calls++;
    const id = `${scriptId}#${run.calls}`;
    run.inflight.set(id, name);
    const t = now();
    const res = await deps.exec({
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

  /** No more calls; calls still in flight are cancelled in the browser and listed. */
  function close(run: ScriptRun, ok: boolean): void {
    run.closed = ok ? 'finished' : 'stopped';
    for (const [id, name] of run.inflight) {
      deps.cancel(id);
      run.trace.push(`${name} FAIL 0ms: still running when the script stopped — cancelled in the browser`);
    }
    run.inflight.clear();
  }

  async function run(cmd: Command, signal: AbortSignal): Promise<ScriptRunResult> {
    const { code, timeoutMs, ctx } = readParams(cmd.params ?? {});
    const scriptId = cmd.id;
    const r = new ScriptRun({ scriptId, ...ctx }, new RunTabs(ctx.tabId, await deps.activeTab?.()));
    runs.set(scriptId, r);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    let outcome: Outcome;
    try {
      const stop = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`COMMAND_TIMEOUT: script still running after ${timeoutMs}ms`)),
          timeoutMs,
        );
        onAbort = () => reject(new Error('COMMAND_CANCELLED: the agent aborted the call'));
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      });
      stop.catch(() => {});
      await Promise.race([deps.openDoc(), stop]);
      await deps.send({
        target: OFFSCREEN_TARGET,
        type: 'start',
        scriptId,
        start: { code, methods: WORKER_METHODS, sleepCap: timeoutMs, max: SCRIPT_LIMITS.maxResultChars },
      });
      outcome = await Promise.race([r.done, stop]);
    } catch (e) {
      const error = errMessage(e);
      outcome = { ok: false, error };
      // "interrupted" = a browser call's outcome is unknown; a pure-JS loop killed at the deadline only stopped (dogfood r2)
      if (/^COMMAND_(TIMEOUT|CANCELLED)/.test(error) && r.inflight.size > 0) r.unknownOutcome ??= error;
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
      runs.delete(scriptId);
    }
    close(r, outcome.ok);
    await deps.send({ target: OFFSCREEN_TARGET, type: 'stop', scriptId }).catch(() => {});
    if (runs.size === 0) await deps.closeDoc().catch(() => {});
    return {
      ok: outcome.ok,
      ...(outcome.ok ? { result: outcome.result } : { error: outcome.error }),
      ...(r.unknownOutcome && !outcome.ok ? { unknownOutcome: r.unknownOutcome } : {}),
      calls: r.calls,
      trace: r.trace,
      ...(r.traceDropped ? { traceDropped: r.traceDropped } : {}),
      ...(r.logs.length ? { logs: r.logs } : {}),
      ...(r.logsDropped ? { logsDropped: r.logsDropped } : {}),
    };
  }

  /** One message from a script's Worker, relayed by the offscreen document. */
  function onEvent(scriptId: string, raw: unknown): void {
    const r = runs.get(scriptId);
    const m = raw as WorkerMsg | null;
    if (!r || !m || typeof m !== 'object') return;
    if (m.type === 'call') void handleCall(r, m);
    else if (m.type === 'log') r.log(String(m.line));
    else if (m.type === 'done') {
      if (!m.ok) r.settle({ ok: false, error: String(m.error) });
      else {
        try {
          r.settle({ ok: true, result: JSON.parse(String(m.result)) as unknown });
        } catch {
          r.settle({ ok: false, error: 'script result could not be read' });
        }
      }
    }
  }

  /** R44: the user switched the extension off — every running script ends now and answers with its trace. */
  function stopAll(error: string): void {
    for (const r of runs.values()) {
      if (r.inflight.size > 0) r.unknownOutcome ??= error;
      r.settle({ ok: false, error });
    }
  }

  return { run, onEvent, stopAll, active: () => runs.size };
}

export type ScriptHost = ReturnType<typeof createScriptHost>;
