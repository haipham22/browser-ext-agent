import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import {
  ExtAgentError,
  fillScenario,
  prepareScenarioForSave,
  savedScenarioSchema,
  scenarioStepSchema,
  type ScenarioStep,
} from '@haipham22/browser-ext-agent-shared';
import type { ToolCtx } from './tools.js';

type Scoped = (extra: { signal: AbortSignal }) => ToolCtx;

interface RunOptions {
  extract?: string;
  tabId?: number;
  stopOnError?: boolean;
  signal: AbortSignal;
}

/**
 * Runs steps one command at a time (browser_scenario and saved scenarios share it).
 * Never retries: a failed step stops the run (stopOnError default) and the agent
 * must inspect the page before running it again (D35).
 */
export async function runSteps(ctx: ToolCtx, steps: ScenarioStep[], o: RunOptions): Promise<string> {
  const results: Array<{ action: string; ok: boolean; summary: string }> = [];
  for (const s of steps) {
    if (o.signal.aborted) break; // agent gave up — don't start the next step
    try {
      const r = await ctx.send(s.action, { ...s.params, tabId: o.tabId });
      const res = r.result as Record<string, unknown> | undefined;
      const summary = s.action === 'snapshot' ? `total=${res?.total ?? '?'}` : JSON.stringify(res ?? {}).slice(0, 200);
      results.push({ action: s.action, ok: true, summary });
    } catch (e) {
      results.push({ action: s.action, ok: false, summary: e instanceof Error ? e.message : String(e) });
      if (o.stopOnError !== false) break;
    }
  }
  let extracted: string | null = null;
  const allOk = results.length === steps.length && results.every((r) => r.ok);
  if (o.extract && (allOk || o.stopOnError === false)) {
    try {
      const r = await ctx.send('eval_js', { expression: o.extract, tabId: o.tabId });
      extracted = (r.result as { value?: string } | undefined)?.value ?? null;
    } catch (e) {
      extracted = `EXTRACT_FAILED: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  const failed = results.find((r) => !r.ok);
  const status = failed ? `stopped at step ${results.indexOf(failed) + 1}/${steps.length} — inspect the page before running it again (steps that ran are NOT undone)` : 'ok';
  return JSON.stringify({ status, results, extracted }, null, 1);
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
    'Save a flow for later reuse (stored in the user\'s browser profile, not on this server). ONLY call after the user said yes: when you finish a multi-step flow (3+ page actions that succeeded), ASK the user whether to save it, and under what name. Steps: [{action, params}] with actions navigate/click/type/press/select_option/set_checked/scroll/snapshot/wait_for/eval_js/tab_new (top frame only — frameId is rejected); elements MUST be target {role, name} / {text} / {selector} — refs are rejected (they die with their snapshot). Values that change per run (search terms, quantities, recipients) become {{param}} placeholders, e.g. {action:"type", params:{target:{role:"textbox", name:"Search"}, text:"{{query}}"}}; describe each in params {query:"what to search"}. Passwords, OTPs, card numbers and other secrets MUST be {{param}} — a literal typed into such a field is refused (SCENARIO_SECRET_VALUE). Optional extract = JS expression run at the end. Existing name -> SCENARIO_EXISTS unless overwrite:true (ask the user first).',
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
    `Replay a saved scenario by name (see browser_scenario_list). params: a value for every {{param}} the scenario declares (missing -> INVALID_PARAMS before any step runs). Returns per-step summaries + the extract value, like browser_scenario. It runs the steps as saved — verify the outcome (snapshot / wait_for) instead of trusting "ok"; a failed run is NOT undone and NOT retried.`,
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
      return text(await runSteps(ctx, steps, { extract, tabId, stopOnError, signal: extra.signal }));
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
