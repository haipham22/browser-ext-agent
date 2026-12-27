import { randomUUID } from 'node:crypto';

import {
  ERROR_CODES,
  ExtAgentError,
  RunTabs,
  UNKNOWN_OUTCOME_CODES,
  assertKnownParams,
  assertParamValues,
  lastConfirmedStep,
  type ErrorCode,
  type RunEndState,
  type ScenarioStep,
} from '@haipham22/browser-ext-agent-shared';
import { withAttachments } from '../file-attach.js';
import { log } from '../log.js';
import type { ToolCtx } from './tool-helpers.js';

export interface RunOptions {
  /** saved scenario name; undefined = ad-hoc browser_scenario */
  name?: string;
  extract?: string;
  tabId?: number;
  stopOnError?: boolean;
  signal: AbortSignal;
}

/** Error code of a failed send — ExtAgentError, or "CODE: detail" from the peer proxy. */
export function codeOf(e: unknown): ErrorCode | null {
  if (e instanceof ExtAgentError) return e.code;
  const msg = e instanceof Error ? e.message : String(e);
  const head = msg.split(':', 1)[0] ?? '';
  return head in ERROR_CODES ? (head as ErrorCode) : null;
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Opens a run in the extension's journal (R9, D44). null = this extension
 * predates the journal: the run still happens, just without checkpoints.
 */
export async function beginRun(
  ctx: ToolCtx,
  actions: string[],
  o: RunOptions,
): Promise<{ runId: string | null; activeTabId?: number }> {
  const runId = randomUUID();
  try {
    const r = await ctx.send('run_begin', { runId, name: o.name ?? null, actions });
    return { runId, activeTabId: (r.result as { activeTabId?: number } | undefined)?.activeTabId };
  } catch (e) {
    if (codeOf(e) === 'EXTENSION_OUTDATED') return { runId: null };
    throw e; // not connected etc. — no step could run either
  }
}

/**
 * Runs steps one command at a time (browser_scenario and saved scenarios share it).
 * Never retries: a failed step stops the run (stopOnError default) and the agent
 * must inspect the page before running it again (D35). Each step is journaled
 * in the extension (intent before, result after, R9): a step whose outcome is
 * unknown (lost connection, deadline, abort) makes the run `interrupted` and
 * the report names the last confirmed step — nothing is replayed.
 */
async function executeStep(
  ctx: ToolCtx,
  s: ScenarioStep,
  i: number,
  runId: string | null,
  tabs: RunTabs,
): Promise<string> {
  // a step's own tabId (tab_select {tabId: 5}) wins over the run's tab (B1)
  const tabId = (s.params.tabId as number | undefined) ?? tabs.tabFor(s.action);
  const base = tabId === undefined ? { ...s.params } : { ...s.params, tabId };
  let params = base;
  if (s.action === 'attach_files') {
    // a step stores paths only; the bytes are read now — allowlist folders (D52) or the session's staging inbox (D53)
    const allowed = ctx.attachDirs();
    const dirs = allowed.length > 0 ? allowed : [ctx.attachInbox(ctx.sessionId)];
    params = await withAttachments(base, dirs);
  }
  const r = await ctx.send(s.action, params, runId ? { run: { runId, step: i } } : {});
  tabs.after(s.action, tabId, r.result);
  const res = r.result as Record<string, unknown> | undefined;
  if (s.action === 'snapshot') {
    const total = typeof res?.total === 'number' ? res.total : '?';
    return `total=${total}`;
  }
  return JSON.stringify(res ?? {}).slice(0, 200);
}

async function runExtract(ctx: ToolCtx, extract: string | undefined, tabs: RunTabs): Promise<string | null> {
  if (!extract) return null;
  try {
    const tabId = tabs.tabFor('eval_js');
    const r = await ctx.send('eval_js', { expression: extract, ...(tabId === undefined ? {} : { tabId }) });
    return (r.result as { value?: string } | undefined)?.value ?? null;
  } catch (e) {
    return `EXTRACT_FAILED: ${errText(e)}`;
  }
}

export async function finishRun(
  ctx: ToolCtx,
  runId: string | null,
  state: RunEndState,
  reason: string | undefined,
): Promise<void> {
  if (!runId) return;
  try {
    // not under the call's abort signal: an aborted run must still be closed in the journal (dogfood: stayed "running")
    await ctx.send('run_end', { runId, state, reason }, { signal: undefined });
  } catch (e) {
    // expected when the connection is what broke the run; the extension marked it interrupted itself
    log.warn('run_end not recorded', { runId, error: errText(e) });
  }
}

function formatRunStatus(
  state: RunEndState,
  results: Array<{ ok: boolean }>,
  total: number,
  lastConfirmed: number,
  reason: string | undefined,
): string {
  if (state === 'ok') return 'ok';
  const failed = results.flatMap((r, i) => (r.ok ? [] : [i + 1]));
  if (state === 'interrupted') {
    return `interrupted — last confirmed step ${lastConfirmed}/${total}; ${reason}. Steps that ran are NOT undone and nothing is replayed: inspect the page (snapshot) before running again`;
  }
  // stopOnError:false went on: "stopped at step 1" would invite a second run of the steps after it
  if (results.length === total && failed.length > 0 && failed[0]! < total)
    return `ran all ${total} steps, failed: step ${failed.join(', ')} — the other steps DID run: inspect the page before running it again`;
  return `stopped at step ${failed[0] ?? 0}/${total} — inspect the page before running it again (steps that ran are NOT undone)`;
}

/** What a failed step means for the run: outcome unknown = interrupted, refused or failed = stopped. */
function failedStep(e: unknown, step: number, aborted: boolean): { state: RunEndState; reason: string } {
  const code = codeOf(e);
  if (aborted || (code && UNKNOWN_OUTCOME_CODES.has(code)))
    return { state: 'interrupted', reason: `step ${step} outcome unknown: ${code ?? 'aborted'}` };
  return { state: 'stopped', reason: `step ${step} failed: ${code ?? 'error'}` };
}

export async function runSteps(ctx: ToolCtx, steps: ScenarioStep[], o: RunOptions): Promise<string> {
  // up front: a typo in step 5 must not leave steps 1-4 done (R47)
  for (const [i, s] of steps.entries()) {
    assertKnownParams(s.action, s.params, `step ${i + 1}`);
    assertParamValues(s.action, s.params, `step ${i + 1}`);
  }
  const { runId, activeTabId } = await beginRun(
    ctx,
    steps.map((s) => s.action),
    o,
  );
  const tabs = new RunTabs(o.tabId, activeTabId);
  const results: Array<{ action: string; ok: boolean; summary: string }> = [];
  let state: RunEndState = 'ok';
  let reason: string | undefined;
  for (const [i, s] of steps.entries()) {
    if (o.signal.aborted) {
      // agent gave up — don't start the next step
      state = 'interrupted';
      reason = 'the agent aborted the call';
      break;
    }
    try {
      results.push({ action: s.action, ok: true, summary: await executeStep(ctx, s, i, runId, tabs) });
    } catch (e) {
      results.push({ action: s.action, ok: false, summary: errText(e) });
      const failed = failedStep(e, i + 1, o.signal.aborted);
      state = failed.state;
      // the first failure names the run, unless a later step's outcome is unknown
      reason = state === 'interrupted' ? failed.reason : (reason ?? failed.reason);
      if (state === 'interrupted' || o.stopOnError !== false) break;
    }
  }
  const shouldExtract = state === 'ok' || (state === 'stopped' && o.stopOnError === false);
  const extracted = shouldExtract ? await runExtract(ctx, o.extract, tabs) : null;
  await finishRun(ctx, runId, state, reason);
  const lastConfirmed = lastConfirmedStep(results.map((r) => ({ action: r.action, state: r.ok ? 'ok' : 'failed' })));
  const status = formatRunStatus(state, results, steps.length, lastConfirmed, reason);
  return JSON.stringify({
    status,
    state,
    lastConfirmedStep: lastConfirmed,
    runId: runId ?? 'not journaled (the extension has no run journal for this call)',
    results,
    extracted,
  });
}
