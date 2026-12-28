import { type Command, RunTabs, SCRIPT_LIMITS, type ScriptRunResult } from '@haipham22/browser-ext-agent-shared';
import { OFFSCREEN_TARGET, type ToOffscreen } from '../../sandbox/messages.js';
import {
  ScriptRun,
  WORKER_METHODS,
  errMessage,
  readParams,
  runCall,
  type Outcome,
  type WorkerCall,
  type WorkerMsg,
} from './script-run.js';

export { WORKER_METHODS } from './script-run.js';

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
export function createScriptHost(deps: ScriptHostDeps) {
  const now = deps.now ?? Date.now;
  const runs = new Map<string, ScriptRun>();

  const toWorker = (scriptId: string, msg: unknown): Promise<void> =>
    deps.send({ target: OFFSCREEN_TARGET, type: 'reply', scriptId, msg }).catch(() => {});

  const handleCall = (run: ScriptRun, m: WorkerCall): Promise<void> =>
    runCall(
      run,
      m,
      (c) => deps.exec(c),
      now,
      (x) => toWorker(run.ctx.scriptId, { type: 'reply', id: m.id, ...x }),
    );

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
        start: {
          code,
          methods: WORKER_METHODS,
          sleepCap: timeoutMs,
          max: SCRIPT_LIMITS.maxResultChars,
          maxLogs: SCRIPT_LIMITS.maxLogs,
        },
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
      if (typeof m.logsDropped === 'number') r.logsDropped += m.logsDropped;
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
