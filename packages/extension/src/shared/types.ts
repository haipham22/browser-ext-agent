import type { SecretConfig } from '@haipham22/browser-ext-agent-shared';

/** Keys trong chrome.storage — 1 chỗ duy nhất, không rải string magic. */
export const STORAGE_KEYS = {
  ENABLED: 'enabled',
  CONNECTED: 'connected',
  /** session: last ConnStatus ('connected' | 'disconnected' | 'replaced' | 'unauthorized') */
  CONN_STATUS: 'connStatus',
  SERVER_URL: 'serverUrl',
  EXT_TOKEN: 'extToken',
  SECRET_CONFIG: 'secretConfig',
  /** session: ActivityEntry[] ring buffer shown in the side panel (D32) */
  ACTIVITY_LOG: 'activityLog',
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
  status: 'running' | 'ok' | 'error' | 'info';
  ms?: number;
  summary?: string;
  error?: string;
}

/** SW -> content: chạy 1 action trong trang. */
export interface PageCommand {
  type: 'command';
  action: string;
  params: Record<string, unknown>;
}

export type CommandResult =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: string; message: string } };

export interface SecretConfigMessage {
  type: 'config_updated';
  config: SecretConfig;
}
