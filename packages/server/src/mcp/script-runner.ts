import {
  ExtAgentError,
  SCRIPT_LIMITS,
  type RunEndState,
  type ScriptRunResult,
} from '@haipham22/browser-ext-agent-shared';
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

/** the script was (maybe) running when its answer was lost: its calls may have acted on the page */
const LOST_ANSWER_CODES: ReadonlySet<string> = new Set([
  'COMMAND_TIMEOUT',
  'COMMAND_CANCELLED',
  'EXTENSION_NOT_CONNECTED',
  'EXTENSION_NOT_ENABLED',
]);

async function execute(ctx: ToolCtx, code: string, o: ScriptOptions, runId: string | null): Promise<ScriptRunResult> {
  const timeoutMs = Math.min(o.timeoutMs ?? SCRIPT_LIMITS.defaultTimeoutMs, SCRIPT_LIMITS.maxTimeoutMs);
  try {
    if (o.signal.aborted)
      throw new ExtAgentError('COMMAND_CANCELLED', 'the agent aborted the call before the script started');
    const reply = await ctx.send(
      'script_run',
      {
        code,
        timeoutMs,
        ...(o.tabId !== undefined ? { tabId: o.tabId } : {}),
        ...(runId ? { journal: { runId, step: 0 } } : {}),
      },
      { timeoutMs: timeoutMs + ANSWER_MARGIN_MS },
    );
    return reply.result as ScriptRunResult;
  } catch (e) {
    const error = errText(e);
    const lost = LOST_ANSWER_CODES.has(codeOf(e) ?? '');
    return { ok: false, error, calls: 0, trace: [], ...(lost ? { unknownOutcome: error } : {}) };
  }
}

function endState(r: ScriptRunResult): RunEndState {
  if (r.ok) return 'ok';
  return r.unknownOutcome ? 'interrupted' : 'stopped';
}

function hintFor(r: ScriptRunResult, code: string): string | undefined {
  if (!r.ok) {
    const noDom = /\b(document|window|location) is not defined/.test(r.error ?? '');
    return noDom
      ? 'the script has no DOM — read the page with browser.eval(expression) or browser.snapshot()'
      : undefined;
  }
  const noReturn = r.result == null && !/\breturn\b/.test(code);
  return noReturn ? 'the script returned nothing — end it with return <value> to get data back' : undefined;
}

export async function runScript(ctx: ToolCtx, code: string, o: ScriptOptions): Promise<string> {
  // the whole script is ONE journaled step: every call is tagged with it, so a call cut off mid-flight leaves it in `intent`
  const { runId } = await beginRun(ctx, ['script'], { name: 'browser_script', signal: o.signal });
  const r = await execute(ctx, code, o, runId);
  const state = endState(r);
  // a lost answer says nothing about how many calls ran: "0 browser calls" was written while 4 clicks had landed (dogfood r4)
  const lost = r.trace.length === 0 && r.calls === 0 && r.unknownOutcome !== undefined && r.unknownOutcome === r.error;
  const calls = lost ? "browser calls unknown (the script's answer was lost)" : `${r.calls} browser calls`;
  const reason = r.ok ? calls : `${calls}; ${r.unknownOutcome ?? r.error}`;
  await finishRun(ctx, runId, state, reason.slice(0, 300));
  // JSON.stringify drops the undefined fields
  return JSON.stringify({
    ok: r.ok,
    state,
    ...(r.ok ? { result: parsed(r.result) } : { error: r.error }),
    hint: hintFor(r, code),
    note:
      state === 'interrupted'
        ? 'a browser call may have acted on the page — inspect it before running again; nothing is replayed'
        : undefined,
    trace: r.trace,
    traceDropped: r.traceDropped || undefined,
    logs: r.logs?.length ? r.logs : undefined,
    logsDropped: r.logsDropped || undefined,
    runId: runId ?? 'not journaled (the extension has no run journal for this call)',
  });
}
