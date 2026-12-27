import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import {
  ExtAgentError,
  fillScenario,
  lastConfirmedStep,
  prepareScenarioForSave,
  savedScenarioSchema,
  scenarioStepSchema,
  type RunRecord,
} from '@haipham22/browser-ext-agent-shared';
import { runSteps } from './scenario-runner.js';
import { SCRIPT_LIMITS, runScript } from './script-runner.js';
import type { ToolCtx } from './tool-helpers.js';

export { codeOf, runSteps } from './scenario-runner.js';

type Scoped = (extra: { signal: AbortSignal }) => ToolCtx;

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });

/** A run that did not finish ok is an error result (R30): the agent's client flags it like any failed tool. */
const runText = (t: string) => {
  const state = (JSON.parse(t) as { state?: string }).state;
  return state === 'ok' ? text(t) : { ...text(t), isError: true };
};

const RUN_STEPS_HELP =
  'steps: [{action, params}] using the same actions as the individual tools (navigate/click/type/eval_js/scroll/wait_for/...; snapshot steps return only total entry count, not the outline). extract: optional JS expression evaluated in the active tab at the end (its value is the main payload). stopOnError default true. Steps are never retried — after a failure, look at the page before running again.';

export function registerScenarioTools(server: McpServer, scoped: Scoped): void {
  server.registerTool(
    'browser_scenario',
    {
      description: `Run a MULTI-STEP browser flow server-side and return ONLY the extracted data — saves context vs one snapshot per step. ${RUN_STEPS_HELP} Prefer target {role, name} over ref in steps: refs go stale after a navigation inside the flow.`,
      inputSchema: {
        steps: z.array(scenarioStepSchema).min(1),
        extract: z.string().optional(),
        tabId: z.number().int().optional(),
        stopOnError: z.boolean().optional(),
      },
    },
    async ({ steps, extract, tabId, stopOnError }, extra) =>
      runText(await runSteps(scoped(extra), steps, { extract, tabId, stopOnError, signal: extra.signal })),
  );

  server.registerTool(
    'browser_script',
    {
      description: `Run JavaScript that drives the browser — for flows a step list cannot express (loops, branches, retry-until, paging through results). The body runs as an async function: use await and return; the returned value (JSON, cut at ${SCRIPT_LIMITS.maxResultChars} chars) is the payload. Globals: log(...) and browser with navigate(p) click(p) type(p) press(p) selectOption(p) setChecked(p) scroll(p) waitFor(p) newTab(p) selectTab(p) frames() find(p) tabs() sleep(ms), snapshot(p) -> outline text, eval(expression) -> value — p = the same params as the matching browser_* tool (e.g. browser.click({target:{role:"button", name:"Next"}})). Runs inside the extension in a sandboxed Worker: no DOM, no chrome.* APIs, no network (fetch/WebSocket blocked), no files; each browser call goes through the same checks as a tool call; killed at timeoutMs. Returns {ok, state, result|error, trace:["click ok 530ms", "click FAIL 6ms: <error>"], runId} — flagged as an error result unless state is ok. A failed browser call throws inside the script (catch it to branch). Nothing is retried for you: state "interrupted" = a call's outcome is unknown — inspect the page before running again. timeoutMs default ${SCRIPT_LIMITS.defaultTimeoutMs}, max ${SCRIPT_LIMITS.maxTimeoutMs}; after it (or an abort) every further browser call is refused.`,
      inputSchema: {
        code: z.string().min(1).max(SCRIPT_LIMITS.maxCodeChars),
        tabId: z.number().int().optional(),
        timeoutMs: z.number().int().min(1000).max(SCRIPT_LIMITS.maxTimeoutMs).optional(),
      },
    },
    async ({ code, tabId, timeoutMs }, extra) =>
      runText(await runScript(scoped(extra), code, { tabId, timeoutMs, signal: extra.signal })),
  );

  server.registerTool(
    'browser_scenario_save',
    {
      description:
        'Save a flow for later reuse (stored in the user\'s browser profile, not on this server). ONLY call after the user said yes: when you finish a multi-step flow (3+ page actions that succeeded), ASK the user whether to save it, and under what name. Steps: [{action, params}] with actions navigate/click/type/press/select_option/set_checked/scroll/snapshot/wait_for/eval_js/tab_new/attach_files (top frame only — frameId is rejected); elements MUST be target {role, name} / {text} / {selector} — refs are rejected (they die with their snapshot). Values that change per run (search terms, quantities, recipients) become {{param}} placeholders, e.g. {action:"type", params:{target:{role:"textbox", name:"Search"}, text:"{{query}}"}}; describe each in params {query:"what to search"}. Passwords, OTPs, card numbers and other secrets MUST be {{param}} — a literal typed into such a field, or into a field named only by {selector}, is refused (SCENARIO_SECRET_VALUE). attach_files steps store {paths, target, mode} — never file contents; paths may be {{param}}. Optional extract = JS expression run at the end. Existing name -> SCENARIO_EXISTS unless overwrite:true (ask the user first).',
      inputSchema: {
        name: z.string(),
        description: z.string().max(500).optional(),
        steps: z.array(scenarioStepSchema).min(1),
        params: z.record(z.string(), z.string()).optional(),
        extract: z.string().optional(),
        overwrite: z.boolean().optional(),
      },
    },
    async ({ name, description, steps, params, extract, overwrite }, extra) => {
      // fail fast here; the extension re-checks (and also knows which values were typed into secret fields)
      const scenario = prepareScenarioForSave({ name, description, steps, params, extract });
      const r = await scoped(extra).send('scenario_save', { scenario, overwrite: overwrite === true });
      return text(JSON.stringify(r.result));
    },
  );

  server.registerTool(
    'browser_scenario_list',
    {
      description:
        'List flows the user saved earlier (name, description, params with what to pass, step count). Check this before re-doing a routine task by hand — a saved scenario replays it in one call.',
      inputSchema: {},
    },
    async (_args, extra) => {
      const r = await scoped(extra).send('scenario_list', {});
      return text(JSON.stringify(r.result));
    },
  );

  server.registerTool(
    'browser_scenario_run',
    {
      description: `Replay a saved scenario by name (see browser_scenario_list). params: a value for every {{param}} the scenario declares (missing -> INVALID_PARAMS before any step runs). Returns per-step summaries + the extract value, like browser_scenario. It runs the steps as saved — verify the outcome (snapshot / wait_for) instead of trusting "ok"; a failed run is NOT undone and NOT retried. status "interrupted" (connection lost / timeout) = the last step's outcome is unknown — inspect the page; if this call itself died, browser_scenario_runs shows how far it got.`,
      inputSchema: {
        name: z.string(),
        params: z.record(z.string(), z.string()).optional(),
        tabId: z.number().int().optional(),
        stopOnError: z.boolean().optional(),
      },
    },
    async ({ name, params, tabId, stopOnError }, extra) => {
      const ctx = scoped(extra);
      const r = await ctx.send('scenario_get', { name });
      const parsed = savedScenarioSchema.safeParse(r.result);
      if (!parsed.success) throw new ExtAgentError('INVALID_PARAMS', `stored scenario "${name}" is malformed`);
      const { steps, extract } = fillScenario(parsed.data, params);
      return runText(await runSteps(ctx, steps, { name, extract, tabId, stopOnError, signal: extra.signal }));
    },
  );

  server.registerTool(
    'browser_scenario_runs',
    {
      description:
        'Journal of the last 20 browser_scenario / browser_scenario_run runs, newest first, kept in the extension (survives a server or browser restart). Each: runId, name (null = ad-hoc), state ok | stopped | interrupted | running, reason, lastConfirmedStep, steps [{action, state pending|intent|ok|failed, error}]. A step in state "intent" was dispatched but its outcome is unknown. Check this when a scenario call died (server restart, lost connection, "interrupted"): look at the page, then continue by hand from the step after lastConfirmedStep only if the page confirms it — never re-run the whole flow blindly.',
      inputSchema: { runId: z.string().optional() },
    },
    async ({ runId }, extra) => {
      const r = await scoped(extra).send('run_list', {});
      const all = (r.result as RunRecord[] | undefined) ?? [];
      const view = all
        .filter((x) => !runId || x.runId === runId)
        .map((x) => ({ ...x, lastConfirmedStep: lastConfirmedStep(x.steps) }));
      if (runId && view.length === 0) throw new ExtAgentError('INVALID_PARAMS', `no run ${runId} in the journal`);
      return text(JSON.stringify(view));
    },
  );

  server.registerTool(
    'browser_scenario_delete',
    { description: 'Delete a saved scenario by name (only when the user asks).', inputSchema: { name: z.string() } },
    async ({ name }, extra) => {
      const r = await scoped(extra).send('scenario_delete', { name });
      return text(JSON.stringify(r.result));
    },
  );
}
