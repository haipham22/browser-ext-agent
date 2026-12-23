import type { ErrorCode } from './errors.js';

/**
 * Checkpointed scenario runs (ROADMAP R9, D44). The server runs the steps; the
 * extension keeps the journal (intent before each step, result after) in
 * storage so it survives a dead service worker or a dead server.
 */

export const RUN_STATES = ['running', 'ok', 'stopped', 'interrupted'] as const;
export type RunState = (typeof RUN_STATES)[number];

/** How the runner may close a run (run_end). */
export type RunEndState = Exclude<RunState, 'running'>;

/** pending = not reached; intent = dispatched, outcome not recorded; ok / failed = result recorded */
export type RunStepState = 'pending' | 'intent' | 'ok' | 'failed';

export interface RunStepRecord {
  action: string;
  state: RunStepState;
  /** error code only — never page text or typed values (D8) */
  error?: string;
}

export interface RunRecord {
  runId: string;
  /** saved scenario name; null = ad-hoc browser_scenario */
  name: string | null;
  state: RunState;
  startedAt: number;
  endedAt?: number;
  /** why it ended interrupted / stopped */
  reason?: string;
  steps: RunStepRecord[];
}

/**
 * Step errors whose outcome is unknown: the command may or may not have acted
 * on the page (lost connection, deadline, abort). A run hitting one is
 * `interrupted`, not `stopped` — nothing tells whether the step happened.
 */
export const UNKNOWN_OUTCOME_CODES: ReadonlySet<ErrorCode> = new Set([
  'EXTENSION_NOT_CONNECTED',
  'EXTENSION_NOT_ENABLED',
  'COMMAND_TIMEOUT',
  'COMMAND_CANCELLED',
  'RUN_INTERRUPTED',
]);

/** 1-based number of the last step whose success was recorded in order; 0 = none. */
export function lastConfirmedStep(steps: readonly RunStepRecord[]): number {
  let n = 0;
  while (n < steps.length && steps[n]?.state === 'ok') n++;
  return n;
}
