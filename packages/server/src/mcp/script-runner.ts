import { ExtAgentError, SCRIPT_LIMITS, type RunEndState, type ScriptRunResult } from '@haipham22/browser-ext-agent-shared';
import { beginRun, codeOf, finishRun } from './scenario-runner.js';
import type { ToolCtx } from './tool-helpers.js';

/**
 * browser_script (ROADMAP R14, D76): the agent's JS runs in the EXTENSION, in a Worker inside a manifest
 * sandbox page (null origin, no extension APIs, CSP connect-src 'none'), killed with terminate() on timeout
 * or abort. Each `browser.*` call runs there as one local command through the same pipeline as a tool call
 * (domain guard, tab ownership, lanes, activity log, run journal). The server only opens/closes the journal
 * run and formats the answer — no agent code ever runs on this machine.
 */

export { SCRIPT_LIMITS };

export interface ScriptOptions {
  tabId?: number;
  timeoutMs?: number;
  signal: AbortSignal;
}

/** the extension stops the script itself at timeoutMs and answers; this margin only covers a lost answer */
const ANSWER_MARGIN_MS = 10_000;

/** the Worker packs the value as JSON text; hand it back as JSON, not a string of JSON (dogfood r2) */
function parsed(v: unknown): unknown {
  if (typeof v !== 'string') return v ?? null;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function runScript(ctx: ToolCtx, code: string, o: ScriptOptions): Promise<string> {
  const timeoutMs = Math.min(o.timeoutMs ?? SCRIPT_LIMITS.defaultTimeoutMs, SCRIPT_LIMITS.maxTimeoutMs);
  // the whole script is ONE journaled step: every call is tagged with it, so a call cut off mid-flight leaves it in `intent`
  const runId = await beginRun(ctx, ['script'], { name: 'browser_script', signal: o.signal });

  let r: ScriptRunResult;
  try {
    if (o.signal.aborted) throw new ExtAgentError('COMMAND_CANCELLED', 'the agent aborted the call before the script started');
    const reply = await ctx.send(
      'script_run',
      { code, timeoutMs, ...(o.tabId !== undefined ? { tabId: o.tabId } : {}), ...(runId ? { journal: { runId, step: 0 } } : {}) },
      { timeoutMs: timeoutMs + ANSWER_MARGIN_MS },
    );
    r = reply.result as ScriptRunResult;
  } catch (e) {
    const error = errText(e);
    const c = codeOf(e);
    // the script was (maybe) running when its answer was lost: its calls may have acted on the page
    const lost = c === 'COMMAND_TIMEOUT' || c === 'COMMAND_CANCELLED' || c === 'EXTENSION_NOT_CONNECTED' || c === 'EXTENSION_NOT_ENABLED';
    r = { ok: false, error, calls: 0, trace: [], ...(lost ? { unknownOutcome: error } : {}) };
  }

  let state: RunEndState = 'ok';
  if (!r.ok) state = r.unknownOutcome ? 'interrupted' : 'stopped';
  const reason = r.ok ? `${r.calls} browser calls` : `${r.calls} browser calls; ${r.unknownOutcome ?? r.error}`;
  await finishRun(ctx, runId, state, reason.slice(0, 300));
  return JSON.stringify({
    ok: r.ok,
    state,
    ...(r.ok ? { result: parsed(r.result) } : { error: r.error }),
    ...(!r.ok && /\b(document|window|location) is not defined/.test(r.error ?? '') ? { hint: 'the script has no DOM — read the page with browser.eval(expression) or browser.snapshot()' } : {}),
    ...(state === 'interrupted' && r.calls > 0 ? { note: 'a browser call may have acted on the page — inspect it before running again; nothing is replayed' } : {}),
    ...(r.ok && r.result == null && !/\breturn\b/.test(code) ? { hint: 'the script returned nothing — end it with return <value> to get data back' } : {}),
    trace: r.trace,
    ...(r.traceDropped ? { traceDropped: r.traceDropped } : {}),
    ...(r.logs?.length ? { logs: r.logs } : {}),
    ...(r.logsDropped ? { logsDropped: r.logsDropped } : {}),
    runId: runId ?? 'not journaled (the extension has no run journal for this call)',
  });
}
