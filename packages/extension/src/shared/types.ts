import { secretConfigSchema, type SecretConfig } from '@haipham22/browser-ext-agent-shared';

/** Keys in chrome.storage — single source of truth, no scattered magic strings. */
export const STORAGE_KEYS = {
  ENABLED: 'enabled',
  CONNECTED: 'connected',
  /** session: last ConnStatus ('connected' | 'disconnected' | 'replaced' | 'unauthorized' | 'outdated') */
  CONN_STATUS: 'connStatus',
  /** session: why tool calls fail EXTENSION_OUTDATED while connected (R28) */
  COMPAT_ISSUE: 'compatIssue',
  SERVER_URL: 'serverUrl',
  EXT_TOKEN: 'extToken',
  /** session (TRUSTED_CONTEXTS only): last secret config the server pushed — reloaded on SW start */
  SECRET_CONFIG: 'secretConfig',
  /** session: ActivityEntry[] ring buffer shown in the side panel (D32) */
  ACTIVITY_LOG: 'activityLog',
  /** local: Record<name, SavedScenario> — saved scenarios (R8, D42) */
  SCENARIOS: 'scenarios',
  /** local: RunRecord[] newest first, last 20 — checkpointed scenario runs (R9, D44) */
  SCENARIO_RUNS: 'scenarioRuns',
  /** session: sha256 of values typed into sensitive fields — never saved in a scenario (D8) */
  SENSITIVE_TYPED: 'sensitiveTyped',
  /** local: boolean — user allows page commands on background tabs (R5, D46); default off */
  BACKGROUND_TABS: 'backgroundTabs',
  /** local: boolean — mirror saved scenarios into chrome.storage.sync (the Chrome account, D116); default off */
  SCENARIO_SYNC: 'scenarioSync',
  /** local: names this device has seen in sync — one missing there now was deleted on another device */
  SCENARIO_SYNC_SEEN: 'scenarioSyncSeen',
  /** local: ScenarioSyncState shown in the side panel */
  SCENARIO_SYNC_STATE: 'scenarioSyncState',
} as const;

/** One row of the side-panel activity log (D32). */
export interface ActivityEntry {
  id: string;
  ts: number;
  kind: 'command' | 'connection';
  action: string;
  /** one-line description of what the command targets */
  target: string;
  params?: Record<string, unknown>;
  /** short tag of the MCP session that sent it (HTTP sessions only, D70) — tells two agents apart (R48) */
  session?: string;
  status: 'running' | 'ok' | 'error' | 'info';
  ms?: number;
  summary?: string;
  error?: string;
}

/** SW -> content: execute 1 action in the page. */
export interface PageCommand {
  type: 'command';
  action: string;
  params: Record<string, unknown>;
  /** server command id — lets a later PageCancel stop this action's waits (R4) */
  cmdId?: string;
  /** the SW's current secret config, sent with every command (D49) */
  config?: SecretConfig;
}

/** Config a page command runs under (D49). Missing = empty (no server config pushed yet). */
export function commandConfig(msg: Pick<PageCommand, 'config'>): SecretConfig {
  const r = secretConfigSchema.safeParse(msg.config ?? {});
  return r.success ? r.data : secretConfigSchema.parse({});
}

/** SW -> content: stop the waits of a running command (R4). */
export interface PageCancel {
  type: 'cancel';
  cmdId: string;
}

/** content -> SW: a JS dialog opened/closed in the page (R6, dialog-main.ts) */
export interface DialogNotice {
  type: 'dialog_notice';
  phase: 'open' | 'closed';
  kind: 'alert' | 'confirm' | 'prompt' | 'beforeunload';
  message: string;
}

export type CommandResult =
  { ok: true; result: unknown } | { ok: false; error: { code: string; message: string; sensitive?: boolean } };

export interface SecretConfigMessage {
  type: 'config_updated';
  config: SecretConfig;
}
