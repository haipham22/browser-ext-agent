import { randomUUID } from 'node:crypto';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import {
  ERROR_CODES,
  ExtAgentError,
  UNKNOWN_OUTCOME_CODES,
  fillScenario,
  type ErrorCode,
  type RunEndState,
  type RunRecord,
  lastConfirmedStep,
  prepareScenarioForSave,
  savedScenarioSchema,
  scenarioStepSchema,
  type ScenarioStep,
} from '@haipham22/browser-ext-agent-shared';
import { withAttachments } from '../file-attach.js';
import { log } from '../log.js';
import type { ToolCtx } from './tools.js';

type Scoped = (extra: { signal: AbortSignal }) => ToolCtx;

interface RunOptions {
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
async function beginRun(ctx: ToolCtx, steps: ScenarioStep[], o: RunOptions): Promise<string | null> {
  const runId = randomUUID();
  try {
    await ctx.send('run_begin', { runId, name: o.name ?? null, actions: steps.map((s) => s.action) });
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
export async function runSteps(ctx: ToolCtx, steps: ScenarioStep[], o: RunOptions): Promise<string> {
  const runId = await beginRun(ctx, steps, o);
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
      // a step's own tabId (tab_select {tabId: 5}) wins over the run-wide one (B1)
      const tabId = (s.params.tabId as number | undefined) ?? o.tabId;
      const base = tabId === undefined ? { ...s.params } : { ...s.params, tabId };
      // a step stores paths only; the bytes are read now, from the allowed folders (D52)
      const params = s.action === 'attach_files' ? await withAttachments(base, ctx.attachDirs?.() ?? []) : base;
      const r = await ctx.send(s.action, params, runId ? { run: { runId, step: i } } : {});
      const res = r.result as Record<string, unknown> | undefined;
      const summary = s.action === 'snapshot' ? `total=${res?.total ?? '?'}` : JSON.stringify(res ?? {}).slice(0, 200);
      results.push({ action: s.action, ok: true, summary });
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
  let extracted: string | null = null;
  if (o.extract && (state === 'ok' || (state === 'stopped' && o.stopOnError === false))) {
    try {
      const r = await ctx.send('eval_js', o.tabId === undefined ? { expression: o.extract } : { expression: o.extract, tabId: o.tabId });
      extracted = (r.result as { value?: string } | undefined)?.value ?? null;
    } catch (e) {
      extracted = `EXTRACT_FAILED: ${errText(e)}`;
    }
  }
  if (runId) {
    try {
      await ctx.send('run_end', { runId, state, reason });
    } catch (e) {
      // expected when the connection is what broke the run; the extension marked it interrupted itself
      log.warn('run_end not recorded', { runId, error: errText(e) });
    }
  }
  const lastConfirmed = lastConfirmedStep(results.map((r) => ({ action: r.action, state: r.ok ? 'ok' : 'failed' })));
  const failedAt = results.findIndex((r) => !r.ok) + 1;
  const status =
    state === 'ok'
      ? 'ok'
      : state === 'interrupted'
        ? `interrupted — last confirmed step ${lastConfirmed}/${steps.length}; ${reason}. Steps that ran are NOT undone and nothing is replayed: inspect the page (snapshot) before running again`
        : `stopped at step ${failedAt}/${steps.length} — inspect the page before running it again (steps that ran are NOT undone)`;
  return JSON.stringify(
    { status, state, lastConfirmedStep: lastConfirmed, runId: runId ?? 'not journaled (extension predates R9)', results, extracted },
    null,
    1,
  );
}

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });

const RUN_STEPS_HELP =
  'steps: [{action, params}] using the same actions as the individual tools (navigate/click/type/eval_js/scroll/wait_for/...; snapshot steps return only total entry count, not the outline). extract: optional JS expression evaluated in the active tab at the end (its value is the main payload). stopOnError default true. Steps are never retried — after a failure, look at the page before running again.';

export function registerScenarioTools(server: McpServer, scoped: Scoped): void {
  server.tool(
    'browser_scenario',
    `Run a MULTI-STEP browser flow server-side and return ONLY the extracted data — saves context vs one snapshot per step. ${RUN_STEPS_HELP} Prefer target {role, name} over ref in steps: refs go stale after a navigation inside the flow.`,
    {
      steps: z.array(scenarioStepSchema).min(1),
      extract: z.string().optional(),
      tabId: z.number().int().optional(),
      stopOnError: z.boolean().optional(),
    },
    async ({ steps, extract, tabId, stopOnError }, extra) =>
      text(await runSteps(scoped(extra), steps, { extract, tabId, stopOnError, signal: extra.signal })),
  );

  server.tool(
    'browser_scenario_save',
    'Save a flow for later reuse (stored in the user\'s browser profile, not on this server). ONLY call after the user said yes: when you finish a multi-step flow (3+ page actions that succeeded), ASK the user whether to save it, and under what name. Steps: [{action, params}] with actions navigate/click/type/press/select_option/set_checked/scroll/snapshot/wait_for/eval_js/tab_new/attach_files (top frame only — frameId is rejected); elements MUST be target {role, name} / {text} / {selector} — refs are rejected (they die with their snapshot). Values that change per run (search terms, quantities, recipients) become {{param}} placeholders, e.g. {action:"type", params:{target:{role:"textbox", name:"Search"}, text:"{{query}}"}}; describe each in params {query:"what to search"}. Passwords, OTPs, card numbers and other secrets MUST be {{param}} — a literal typed into such a field is refused (SCENARIO_SECRET_VALUE). attach_files steps store {paths, target, mode} — never file contents; paths may be {{param}}. Optional extract = JS expression run at the end. Existing name -> SCENARIO_EXISTS unless overwrite:true (ask the user first).',
    {
      name: z.string(),
      description: z.string().max(500).optional(),
      steps: z.array(scenarioStepSchema).min(1),
      params: z.record(z.string(), z.string()).optional(),
      extract: z.string().optional(),
      overwrite: z.boolean().optional(),
    },
    async ({ name, description, steps, params, extract, overwrite }, extra) => {
      // fail fast here; the extension re-checks (and also knows which values were typed into secret fields)
      const scenario = prepareScenarioForSave({ name, description, steps, params, extract });
      const r = await scoped(extra).send('scenario_save', { scenario, overwrite: overwrite === true });
      return text(JSON.stringify(r.result));
    },
  );

  server.tool(
    'browser_scenario_list',
    'List flows the user saved earlier (name, description, params with what to pass, step count). Check this before re-doing a routine task by hand — a saved scenario replays it in one call.',
    {},
    async (_args, extra) => {
      const r = await scoped(extra).send('scenario_list', {});
      return text(JSON.stringify(r.result, null, 1));
    },
  );

  server.tool(
    'browser_scenario_run',
    `Replay a saved scenario by name (see browser_scenario_list). params: a value for every {{param}} the scenario declares (missing -> INVALID_PARAMS before any step runs). Returns per-step summaries + the extract value, like browser_scenario. It runs the steps as saved — verify the outcome (snapshot / wait_for) instead of trusting "ok"; a failed run is NOT undone and NOT retried. status "interrupted" (connection lost / timeout) = the last step's outcome is unknown — inspect the page; if this call itself died, browser_scenario_runs shows how far it got.`,
    {
      name: z.string(),
      params: z.record(z.string(), z.string()).optional(),
      tabId: z.number().int().optional(),
      stopOnError: z.boolean().optional(),
    },
    async ({ name, params, tabId, stopOnError }, extra) => {
      const ctx = scoped(extra);
      const r = await ctx.send('scenario_get', { name });
      const parsed = savedScenarioSchema.safeParse(r.result);
      if (!parsed.success) throw new ExtAgentError('INVALID_PARAMS', `stored scenario "${name}" is malformed`);
      const { steps, extract } = fillScenario(parsed.data, params);
      return text(await runSteps(ctx, steps, { name, extract, tabId, stopOnError, signal: extra.signal }));
    },
  );

  server.tool(
    'browser_scenario_runs',
    'Journal of the last 20 browser_scenario / browser_scenario_run runs, newest first, kept in the extension (survives a server or browser restart). Each: runId, name (null = ad-hoc), state ok | stopped | interrupted | running, reason, lastConfirmedStep, steps [{action, state pending|intent|ok|failed, error}]. A step in state "intent" was dispatched but its outcome is unknown. Check this when a scenario call died (server restart, lost connection, "interrupted"): look at the page, then continue by hand from the step after lastConfirmedStep only if the page confirms it — never re-run the whole flow blindly.',
    { runId: z.string().optional() },
    async ({ runId }, extra) => {
      const r = await scoped(extra).send('run_list', {});
      const all = (r.result as RunRecord[] | undefined) ?? [];
      const view = all
        .filter((x) => !runId || x.runId === runId)
        .map((x) => ({ ...x, lastConfirmedStep: lastConfirmedStep(x.steps) }));
      if (runId && view.length === 0) throw new ExtAgentError('INVALID_PARAMS', `no run ${runId} in the journal`);
      return text(JSON.stringify(view, null, 1));
    },
  );

  server.tool(
    'browser_scenario_delete',
    'Delete a saved scenario by name (only when the user asks).',
    { name: z.string() },
    async ({ name }, extra) => {
      const r = await scoped(extra).send('scenario_delete', { name });
      return text(JSON.stringify(r.result));
    },
  );
}
