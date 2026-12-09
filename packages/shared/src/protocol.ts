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
  'apply_config',
  // saved scenarios in extension storage (R8, D42)
  'scenario_save',
  'scenario_list',
  'scenario_get',
  'scenario_delete',
  // server -> extension: stop command params.id (timeout / MCP abort, R4); never answered
  'cancel',
] as const;

export type CommandAction = (typeof COMMAND_ACTIONS)[number];

export const commandSchema = z.object({
  id: z.string().min(1),
  action: z.enum(COMMAND_ACTIONS),
  params: z.record(z.string(), z.unknown()).default({}),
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

/** Scenario (v2, D7): list step cung shape voi 1 command. */
export const scenarioStepSchema = z.object({
  action: z.enum(COMMAND_ACTIONS),
  params: z.record(z.string(), z.unknown()).default({}),
});
export type ScenarioStep = z.infer<typeof scenarioStepSchema>;

/**
 * Semantic element target (ROADMAP R1) — survives a re-snapshot, unlike a ref.
 * Either a CSS selector, or role/name/text as shown in the snapshot outline
 * (`- [ref=e3] button "Save"` -> {role:"button", name:"Save"}). exact
 * (default true) = whole-string, case-sensitive; exact:false = case-insensitive
 * substring. More than one visible match is an error (AMBIGUOUS_TARGET), never a pick.
 */
export const targetSchema = z
  .object({
    selector: z.string().min(1).optional(),
    role: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    text: z.string().min(1).optional(),
    exact: z.boolean().optional(),
  })
  .strict()
  .refine(
    (t) => (t.selector ? !t.role && !t.name && !t.text : !!(t.role || t.name || t.text)),
    { message: 'target needs either selector, or at least one of role/name/text (not both kinds)' },
  );
export type Target = z.infer<typeof targetSchema>;

export const scenarioSchema = z.object({
  name: z.string().min(1),
  steps: z.array(scenarioStepSchema).min(1),
});
export type Scenario = z.infer<typeof scenarioSchema>;
