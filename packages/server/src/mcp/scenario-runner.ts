import { randomUUID } from 'node:crypto';

import {
  ERROR_CODES,
  ExtAgentError,
  UNKNOWN_OUTCOME_CODES,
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
export async function beginRun(ctx: ToolCtx, actions: string[], o: RunOptions): Promise<string | null> {
  const runId = randomUUID();
  try {
    await ctx.send('run_begin', { runId, name: o.name ?? null, actions });
    return runId;
  } catch (e) {
    if (codeOf(e) === 'EXTENSION_OUTDATED') return null;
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
  o: RunOptions,
): Promise<string> {
  // a step's own tabId (tab_select {tabId: 5}) wins over the run-wide one (B1)
  const tabId = (s.params.tabId as number | undefined) ?? o.tabId;
  const base = tabId === undefined ? { ...s.params } : { ...s.params, tabId };
  let params = base;
  if (s.action === 'attach_files') {
    // a step stores paths only; the bytes are read now — allowlist folders (D52) or the session's staging inbox (D53)
    const allowed = ctx.attachDirs();
    const dirs = allowed.length > 0 ? allowed : [await ctx.attachInbox(ctx.sessionId)];
    params = await withAttachments(base, dirs);
  }
  const r = await ctx.send(s.action, params, runId ? { run: { runId, step: i } } : {});
  const res = r.result as Record<string, unknown> | undefined;
  if (s.action === 'snapshot') {
    const total = typeof res?.total === 'number' ? res.total : '?';
    return `total=${total}`;
  }
  return JSON.stringify(res ?? {}).slice(0, 200);
}

async function runExtract(ctx: ToolCtx, o: RunOptions): Promise<string | null> {
  if (!o.extract) return null;
  try {
    const r = await ctx.send('eval_js', o.tabId === undefined ? { expression: o.extract } : { expression: o.extract, tabId: o.tabId });
    return (r.result as { value?: string } | undefined)?.value ?? null;
  } catch (e) {
    return `EXTRACT_FAILED: ${errText(e)}`;
  }
}

export async function finishRun(ctx: ToolCtx, runId: string | null, state: RunEndState, reason: string | undefined): Promise<void> {
  if (!runId) return;
  try {
    // not under the call's abort signal: an aborted run must still be closed in the journal (dogfood: stayed "running")
    await ctx.send('run_end', { runId, state, reason }, { signal: undefined });
  } catch (e) {
    // expected when the connection is what broke the run; the extension marked it interrupted itself
    log.warn('run_end not recorded', { runId, error: errText(e) });
  }
}

function formatRunStatus(state: RunEndState, total: number, lastConfirmed: number, failedAt: number, reason: string | undefined): string {
  if (state === 'ok') return 'ok';
  if (state === 'interrupted') {
    return `interrupted — last confirmed step ${lastConfirmed}/${total}; ${reason}. Steps that ran are NOT undone and nothing is replayed: inspect the page (snapshot) before running again`;
  }
  return `stopped at step ${failedAt}/${total} — inspect the page before running it again (steps that ran are NOT undone)`;
}

export async function runSteps(ctx: ToolCtx, steps: ScenarioStep[], o: RunOptions): Promise<string> {
  const runId = await beginRun(ctx, steps.map((s) => s.action), o);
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
      results.push({ action: s.action, ok: true, summary: await executeStep(ctx, s, i, runId, o) });
    } catch (e) {
      results.push({ action: s.action, ok: false, summary: errText(e) });
      const code = codeOf(e);
      if (o.signal.aborted || (code && UNKNOWN_OUTCOME_CODES.has(code))) {
        // the step may or may not have acted on the page — no later step makes sense
        state = 'interrupted';
        reason = `step ${i + 1} outcome unknown: ${code ?? 'aborted'}`;
        break;
      }
      state = 'stopped';
      reason ??= `step ${i + 1} failed: ${code ?? 'error'}`;
      if (o.stopOnError !== false) break;
    }
  }
  const shouldExtract = state === 'ok' || (state === 'stopped' && o.stopOnError === false);
  const extracted = shouldExtract ? await runExtract(ctx, o) : null;
  await finishRun(ctx, runId, state, reason);
  const lastConfirmed = lastConfirmedStep(results.map((r) => ({ action: r.action, state: r.ok ? 'ok' : 'failed' })));
  const failedAt = results.findIndex((r) => !r.ok) + 1;
  const status = formatRunStatus(state, steps.length, lastConfirmed, failedAt, reason);
  return JSON.stringify(
    { status, state, lastConfirmedStep: lastConfirmed, runId: runId ?? 'not journaled (the extension has no run journal for this call)', results, extracted });
}
