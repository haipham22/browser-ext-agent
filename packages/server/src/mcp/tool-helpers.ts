import { createHash } from 'node:crypto';

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { ACTION_EVIDENCE, ExtAgentError, actionEvidence } from '@haipham22/browser-ext-agent-shared';

import { codeOf } from './scenario-runner.js';

export type SendCommand = (
  action: Parameters<ReturnType<typeof import('../bridge.js').makeSendCommand>>[0],
  params?: Record<string, unknown>,
  opts?: import('../bridge.js').SendOptions,
) => Promise<{ result?: unknown }>;

export interface ToolCtx {
  send: SendCommand;
  cdpUrl?: string;
  /** the server's blockedDomains — the CDP fallback must honour them too (A4) */
  blockedDomains?: () => readonly string[];
  /**
   * browser_attach_files source (R10, D52+D53): non-empty dirs = allowlist
   * mode (D52, session-independent); empty = staging mode (D53), where the
   * session's inbox is created/returned per call. stdio has no session id:
   * the per-process id inside file-stage.ts stands in for it.
   */
  attachDirs: () => readonly string[];
  attachInbox: (sessionId?: string) => string;
  /** the calling MCP session's id, when the transport provides one (HTTP mode) */
  sessionId?: string;
}

export type TextContent = { type: 'text'; text: string };

export interface SnapshotResult {
  outline?: string;
  total?: number;
  nextOffset?: number | null;
}

// zod's default for a missing field is a bare "Invalid input" (dogfood: "Invalid input at option")
z.config({ customError: (iss) => (iss.input === undefined ? 'required field is missing' : undefined) });

const TARGET_KEYS: ReadonlySet<string> = new Set(['role', 'name', 'text', 'selector']);

/** `selector: "button"` next to `target` instead of inside it: say where it goes. */
function misplacedTargetKey(iss: { code?: string; keys?: unknown }): string | undefined {
  if (iss.code !== 'unrecognized_keys' || !Array.isArray(iss.keys)) return undefined;
  const key = (iss.keys as string[]).find((k) => TARGET_KEYS.has(k));
  return key === undefined
    ? undefined
    : `Unrecognized key: "${key}" — elements are passed as target: {role, name}, {text} or {selector}`;
}

/**
 * Every tool refuses keys it does not know (R30): `timeout` instead of `timeoutMs` used to be dropped
 * silently and the call waited the default 10 s — scenario steps were already strict (R22).
 */
export function strictTools(server: McpServer): void {
  const register = server.registerTool.bind(server) as (...a: unknown[]) => unknown;
  (server as unknown as { registerTool: (...a: unknown[]) => unknown }).registerTool = (name, config, cb) => {
    const c = config as { inputSchema?: z.ZodRawShape };
    return register(
      name,
      c.inputSchema ? { ...c, inputSchema: z.strictObject(c.inputSchema, { error: misplacedTargetKey }) } : config,
      cb,
    );
  };
}

/** Pagination footer — tells the agent which offset to request next. */
export function snapshotFooter(s: SnapshotResult, offset = 0): string {
  if (s.total && !s.nextOffset && offset > 0)
    return offset < s.total ? `\n\n(entries ${offset + 1}-${s.total} of ${s.total} — end)` : '';
  if (!s.total || !s.nextOffset) return '';
  return `\n\n(entries ${offset + 1}-${s.nextOffset} of ${s.total} — next page: browser_snapshot {"scope":"full","offset":${s.nextOffset}})`;
}

/** Auto-append snapshot after navigate/click/type (D11) — gives agent an observe->act loop. */
export async function withSnapshot(
  ctx: ToolCtx,
  params: Record<string, unknown>,
  result: unknown,
): Promise<{ content: TextContent[] }> {
  let snap: { result?: unknown } | null = null;
  let missing = '(empty page — nothing visible to outline)';
  // R60: taken by the extension right after the action, in the same lane turn
  const carried = (result as { followUpSnapshot?: { error?: string } } | undefined)?.followUpSnapshot;
  if (carried) {
    result = Object.fromEntries(
      Object.entries(result as Record<string, unknown>).filter(([k]) => k !== 'followUpSnapshot'),
    );
    if (carried.error) missing = `(not available: ${carried.error})`;
    else snap = { result: carried };
  }
  // R37: snapshot the tab the action reported, or the tab it opened to go on with (R51: a popup window's tab is
  // not "the active tab" any more, so it is named explicitly)
  const r = (result ?? {}) as { tabId?: unknown; openedTab?: unknown };
  const reported = typeof r.openedTab === 'number' ? r.openedTab : r.tabId;
  const tabId = params.tabId ?? (typeof reported === 'number' ? reported : undefined);
  try {
    // an extension without followUpSnapshot: ask, ahead of calls queued behind this action (R60)
    if (!carried) snap = await ctx.send('snapshot', { ...params, tabId, followUp: true });
  } catch (e) {
    // the action itself succeeded: still return its result
    missing = `(not available: ${e instanceof Error ? e.message : String(e)})`;
  }
  const lines: string[] = [];
  lines.push(typeof result === 'string' ? result : JSON.stringify(result));
  const text = snap?.result as SnapshotResult | undefined;
  lines.push('\n--- snapshot ---\n' + (text?.outline ? text.outline + snapshotFooter(text) : missing));
  return { content: [{ type: 'text', text: lines.join('\n') }] };
}

/** Per-call ctx: every command of one tool call carries that call's abort signal (R4) + session id. */
export function scoped(base: ToolCtx, extra: { signal: AbortSignal; sessionId?: string }): ToolCtx {
  // every session tags its commands so the extension can keep one session's tab out of another's hands (R19, D70)
  // stdio has no session id: whoever owns the port tags its commands (owner-failover, ws-peer-socket)
  const session = extra.sessionId === undefined ? undefined : sessionTag(extra.sessionId);
  return {
    ...base,
    sessionId: extra.sessionId,
    send: (action, params, opts) => base.send(action, { ...params, session }, { signal: extra.signal, ...opts }),
  };
}

/** Short, stable id the extension sees for an MCP session — the full session id never leaves the server. */
export function sessionTag(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 12);
}

/** R25: the full rules live once, in browser_click (and the MCP instructions) — the tool list was ~30k chars. */
export const TARGET_SEE_CLICK = 'Element: ref or target, same rules as browser_click.';

export const TARGET_HELP =
  'Element: pass ref (from the last snapshot) OR target. target survives re-snapshots: {role, name} as shown in a snapshot line (`[ref=e3] button "Save"` -> {role:"button", name:"Save"}), and/or {text}, or {selector: CSS}; exact:false = case-insensitive substring. Several matches -> AMBIGUOUS_TARGET listing refs (never picks one). exact defaults to true. An action error carries [evidence: NOT_DISPATCHED] (nothing reached the page, safe to retry) or [evidence: DISPATCHED_UNCONFIRMED] (inspect before repeating).';

/** Exactly one of ref / target (R1). */
export function elementParams(ref: string | undefined, target: unknown): Record<string, unknown> {
  if ((ref === undefined) === (target === undefined)) {
    throw new ExtAgentError('INVALID_PARAMS', 'pass exactly one of ref or target (not performed)');
  }
  return ref !== undefined ? { ref } : { target };
}

/**
 * Send a page ACTION and tag its error with action evidence (R16, D65): the agent learns
 * whether anything could have reached the page, so it knows whether a retry is safe.
 */
/** actions whose tool answer carries a fresh snapshot (D11): the extension takes it in the same lane turn (R60) */
const FOLLOWED_BY_SNAPSHOT: ReadonlySet<string> = new Set([
  'navigate',
  'click',
  'type',
  'press',
  'select_option',
  'set_checked',
  'attach_files',
]);

export async function sendAction(
  ctx: ToolCtx,
  action: Parameters<SendCommand>[0],
  params: Record<string, unknown>,
): Promise<{ result?: unknown }> {
  const followUpSnapshot = FOLLOWED_BY_SNAPSHOT.has(action)
    ? { tabId: params.tabId, frameId: params.frameId }
    : undefined;
  try {
    return await ctx.send(action, followUpSnapshot ? { ...params, followUpSnapshot } : params);
  } catch (e) {
    const code = codeOf(e);
    let raw: string;
    if (e instanceof ExtAgentError) raw = e.detail ?? '';
    else raw = e instanceof Error ? e.message : String(e);
    const ev = code ? actionEvidence(code, raw) : 'DISPATCHED_UNCONFIRMED';
    const tagged = `${raw ? raw + ' ' : ''}[evidence: ${ev} — ${ACTION_EVIDENCE[ev]}]`;
    if (code) throw new ExtAgentError(code, tagged);
    throw new Error(tagged, { cause: e });
  }
}
