import { z } from 'zod';

/**
 * Protocol server <-> extension (WebSocket). 1 scenario (v2) = list step nay (D7).
 * Extension -> server frames: responses below, plus one `capabilities` frame on connect (capabilities.ts, R7).
 */

export const COMMAND_ACTIONS = [
  'navigate',
  'click',
  'type',
  'scroll',
  'snapshot',
  'screenshot',
  'wait_for',
  'eval_js',
  'tab_list',
  'tab_new',
  'tab_select',
  'tab_close',
  'console_logs',
  // R6: keyboard, form controls, JS dialogs, frames
  'press',
  'select_option',
  'set_checked',
  'handle_dialog',
  'frame_list',
  // local files handed to the page (R10, D52)
  'attach_files',
  // every match of a semantic target (R15, D64)
  'find',
  'apply_config',
  // saved scenarios in extension storage (R8, D42)
  'scenario_save',
  'scenario_list',
  'scenario_get',
  'scenario_delete',
  // checkpointed scenario runs (R9, D44): journal kept in extension storage
  'run_begin',
  'run_end',
  'run_list',
  // browser_script: agent JS run in the extension's sandboxed Worker (D76); its browser.* calls run as local commands
  'script_run',
  // server -> extension: an MCP session closed, release its tabs (R19, D70); never answered
  'session_end',
  // server -> extension: stop command params.id (timeout / MCP abort, R4); never answered
  'cancel',
  // server -> extension: tool calls fail EXTENSION_OUTDATED (params.issue) — the popup says so instead of "connected" (R28); never answered
  'compat_status',
] as const;

export type CommandAction = (typeof COMMAND_ACTIONS)[number];

/** Marks a command as step `step` (0-based) of journaled run `runId` (R9, D44). */
export const runTagSchema = z.object({
  runId: z.string().min(1),
  step: z.number().int().min(0),
});
export type RunTag = z.infer<typeof runTagSchema>;

export const commandSchema = z.object({
  id: z.string().min(1),
  action: z.enum(COMMAND_ACTIONS),
  params: z.record(z.string(), z.unknown()).default({}),
  // optional: extensions built before R9 ignore it
  run: runTagSchema.optional(),
  // server-side wait budget for this command instead of the default 30 s (script_run, D76); the extension ignores it
  timeoutMs: z.number().int().min(1).max(600_000).optional(),
});
export type Command = z.infer<typeof commandSchema>;

export const responseSchema = z.object({
  id: z.string().min(1),
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
});
export type AgentResponse = z.infer<typeof responseSchema>;

export const secretConfigSchema = z.object({
  blockedDomains: z.array(z.string()).default([]),
  blockedSelectors: z.array(z.string()).default([]),
  sensitivePatterns: z.array(z.string()).default([]),
});
export type SecretConfig = z.infer<typeof secretConfigSchema>;

/**
 * Actions a scenario step may use (A2): page/tab actions only. Server-internal
 * frames (apply_config, cancel), the run journal (run_*) and scenario storage
 * (scenario_*) are refused — an agent (possibly prompt-injected) must not turn
 * off blockedDomains/redaction, forge journal entries or skip the save prompt.
 */
export const SCENARIO_STEP_ACTIONS = [
  'navigate',
  'click',
  'type',
  'press',
  'select_option',
  'set_checked',
  'scroll',
  'snapshot',
  'screenshot',
  'wait_for',
  'eval_js',
  'tab_list',
  'tab_new',
  'tab_select',
  'tab_close',
  'console_logs',
  'handle_dialog',
  'frame_list',
  'attach_files',
] as const satisfies readonly CommandAction[];

/** Scenario (v2, D7): list step cung shape voi 1 command. */
// strict: `{action:"click", target:{…}}` (params forgotten) is refused up front, not by a misleading later error (R22)
export const scenarioStepSchema = z
  .object({
    action: z.enum(SCENARIO_STEP_ACTIONS),
    params: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();
export type ScenarioStep = z.infer<typeof scenarioStepSchema>;

/**
 * Semantic element target (ROADMAP R1) — survives a re-snapshot, unlike a ref.
 * Either a CSS selector, or role/name/text as shown in the snapshot outline
 * (`- [ref=e3] button "Save"` -> {role:"button", name:"Save"}). exact
 * (default true) = whole-string, case-sensitive; exact:false = case-insensitive
 * substring. More than one visible match is an error (AMBIGUOUS_TARGET), never a pick.
 */
export const targetSchema = z
  .strictObject(
    {
      selector: z.string().min(1).optional(),
      role: z.string().min(1).optional(),
      name: z.string().min(1).optional(),
      text: z.string().min(1).optional(),
      exact: z.boolean().optional(),
    },
    {
      error: (iss) =>
        iss.code === 'invalid_type' ? 'target must be an object: {role, name}, {text} or {selector}' : undefined,
    },
  )
  .refine(
    (t) => {
      const semantic = !!(t.role || t.name || t.text);
      return t.selector ? !semantic : semantic;
    },
    { message: 'target needs either selector, or at least one of role/name/text (not both kinds)' },
  );
export type Target = z.infer<typeof targetSchema>;

export const scenarioSchema = z.object({
  name: z.string().min(1),
  steps: z.array(scenarioStepSchema).min(1),
});
export type Scenario = z.infer<typeof scenarioSchema>;
