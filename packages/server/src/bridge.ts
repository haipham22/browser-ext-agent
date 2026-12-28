import { randomUUID } from 'node:crypto';

import {
  ERROR_CODES,
  ExtAgentError,
  type ErrorCode,
  type CommandAction,
  type AgentResponse,
  type RunTag,
} from '@haipham22/browser-ext-agent-shared';
import type { WsServer } from './ws-server.js';

/** Any failure of a send -> ExtAgentError with the code named once and its advice. */
export function toExtError(e: unknown): ExtAgentError {
  if (e instanceof ExtAgentError) return e;
  const msg = e instanceof Error ? e.message : String(e);
  // WsServer failures are "CODE" or "CODE: detail"
  const sep = msg.indexOf(': ');
  const head = sep < 0 ? msg : msg.slice(0, sep);
  const code: ErrorCode = head in ERROR_CODES ? (head as ErrorCode) : 'COMMAND_TIMEOUT';
  return new ExtAgentError(code, sep < 0 ? undefined : msg.slice(sep + 2));
}

/**
 * Bridge: 1 agent call -> 1 WS command -> await response (timeout in WsServer).
 * Extension disconnected / disabled -> clear error for agent (D9).
 */
export interface SendOptions {
  /** MCP request abort — cancels the command on the extension side (R4) */
  signal?: AbortSignal;
  /** journal this command as a scenario run step (R9, D44) */
  run?: RunTag;
  /** wait this long for the reply instead of the default (script_run, D76) */
  timeoutMs?: number;
}

/**
 * Server-internal, fire-and-forget frames (the extension never answers them):
 * only WsServer itself may send them — never a tool call (A2, B2).
 */
export const INTERNAL_ONLY_ACTIONS: ReadonlySet<string> = new Set([
  'apply_config',
  'cancel',
  'session_end',
  'compat_status',
]);

export function makeSendCommand(ws: WsServer) {
  return function sendCommand(
    action: CommandAction,
    params: Record<string, unknown> = {},
    opts: SendOptions = {},
  ): Promise<AgentResponse> {
    if (INTERNAL_ONLY_ACTIONS.has(action)) {
      return Promise.reject(new ExtAgentError('INVALID_PARAMS', `"${action}" is server-internal`));
    }
    // not connected: WsServer.dispatch fails it at once and knows WHY (switched off by the user, R30)
    const { signal, run, timeoutMs } = opts;
    if (signal?.aborted)
      return Promise.reject(new ExtAgentError('COMMAND_CANCELLED', 'aborted before it was sent (not performed)'));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const onAbort = (): void => ws.cancel(id);
      signal?.addEventListener('abort', onAbort, { once: true });
      const settle = (): void => signal?.removeEventListener('abort', onAbort);
      ws.dispatch(
        { id, action, params, ...(run ? { run } : {}), ...(timeoutMs ? { timeoutMs } : {}) },
        (r) => {
          settle();
          if (r.ok) {
            resolve(r);
          } else {
            const code: ErrorCode =
              r.error?.code && r.error.code in ERROR_CODES ? (r.error.code as ErrorCode) : 'COMMAND_TIMEOUT';
            reject(new ExtAgentError(code, r.error?.message));
          }
        },
        (e) => {
          settle();
          reject(toExtError(e));
        },
      );
    });
  };
}
