import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import {
  ExtAgentError,
  MAX_WAIT_MS,
  WAIT_STATES,
  normalizeWaitParams,
  scenarioStepSchema,
  targetSchema,
} from '@haipham22/browser-ext-agent-shared';
import { cdpEval } from '../cdp.js';
import { log } from '../log.js';

export type SendCommand = (
  action: Parameters<ReturnType<typeof import('../bridge.js').makeSendCommand>>[0],
  params?: Record<string, unknown>,
  opts?: import('../bridge.js').SendOptions,
) => Promise<{ result?: unknown }>;

export interface ToolCtx {
  send: SendCommand;
  cdpUrl?: string;
}

type TextContent = { type: 'text'; text: string };

interface SnapshotResult {
  outline?: string;
  total?: number;
  nextOffset?: number | null;
}

/** Footer pagination — agent tự biết gọi trang kế bằng offset nào. */
function snapshotFooter(s: SnapshotResult): string {
  if (!s.total || !s.nextOffset) return '';
  const shown = s.nextOffset;
  return `\n\n(page 1-${shown} of ${s.total} entries — next page: browser_snapshot {offset: ${shown}})`;
}

/** Sau navigate/click/type tự kèm snapshot (D11) — agent có vòng lặp nhìn->hành động. */
async function withSnapshot(
  ctx: ToolCtx,
  params: Record<string, unknown>,
  result: unknown,
): Promise<{ content: TextContent[] }> {
  let snap: { result?: unknown } | null = null;
  try {
    snap = await ctx.send('snapshot', params);
  } catch {
    // snapshot fail (vd ref stale, trang đang navigation) -> vẫn trả kết quả chính
  }
  const lines: string[] = [];
  lines.push(typeof result === 'string' ? result : JSON.stringify(result));
  const text = snap?.result as SnapshotResult | undefined;
  if (text?.outline) {
    lines.push('\n--- snapshot ---\n' + text.outline + snapshotFooter(text));
  }
  return { content: [{ type: 'text', text: lines.join('\n') }] };
}

/** Per-call ctx: every command of one tool call carries that call's abort signal (R4). */
function scoped(base: ToolCtx, extra: { signal: AbortSignal }): ToolCtx {
  return { ...base, send: (action, params, opts) => base.send(action, params, { signal: extra.signal, ...opts }) };
}

const TARGET_HELP =
  'Element: pass ref (from the last snapshot) OR target. target survives re-snapshots: {role, name} as shown in a snapshot line (`[ref=e3] button "Save"` -> {role:"button", name:"Save"}), and/or {text}, or {selector: CSS}; exact:false = case-insensitive substring. Several matches -> AMBIGUOUS_TARGET listing refs (never picks one).';

/** Exactly one of ref / target (R1). */
function elementParams(ref: string | undefined, target: unknown): Record<string, unknown> {
  if ((ref === undefined) === (target === undefined)) {
    throw new ExtAgentError('INVALID_PARAMS', 'pass exactly one of ref or target');
  }
  return ref !== undefined ? { ref } : { target };
}

export function registerTools(server: McpServer, baseCtx: ToolCtx): void {
  server.tool(
    'browser_navigate',
    'Open a URL in the user browser (new tab if no tabId). Returns title+url, then a DOM snapshot outline.',
    { url: z.string().url(), tabId: z.number().int().optional() },
    async ({ url, tabId }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await ctx.send('navigate', { url, tabId });
      return withSnapshot(ctx, { tabId }, r.result);
    },
  );

  server.tool(
    'browser_snapshot',
    'Text outline of the page: interactive elements + meaningful text, each with a ref like [ref=e12]. Use refs for click/type — or a target that survives re-snapshots: {role, name} copied from a line (`[ref=e3] button "Save"` -> {role:"button", name:"Save"}). Open shadow DOM is included. Long pages are paginated — pass offset from the footer to get the next page.',
    { tabId: z.number().int().optional(), offset: z.number().int().min(0).optional() },
    async ({ tabId, offset }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await ctx.send('snapshot', { tabId, offset });
      const s = (r.result ?? {}) as SnapshotResult;
      const outline = s.outline ?? '(empty page)';
      return { content: [{ type: 'text', text: outline + snapshotFooter(s) }] };
    },
  );

  server.tool(
    'browser_click',
    `Click an element. ${TARGET_HELP} Fails without clicking (safe to retry) if it is hidden, disabled or covered (ELEMENT_OBSCURED). Returns action result + fresh snapshot. trusted=true dispatches a real (isTrusted) mouse click via chrome.debugger — use when the site ignores synthetic clicks (anti-bot variation pickers).`,
    {
      ref: z.string().optional(),
      target: targetSchema.optional(),
      tabId: z.number().int().optional(),
      trusted: z.boolean().optional(),
    },
    async ({ ref, target, tabId, trusted }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await ctx.send('click', { ...elementParams(ref, target), tabId, trusted });
      return withSnapshot(ctx, { tabId }, r.result);
    },
  );

  server.tool(
    'browser_type',
    `Replace the text of an input/textarea or a rich editor (contenteditable). ${TARGET_HELP} The value is read back: verified "exact" or "reformatted" (input mask), else TYPE_VERIFY_FAILED and no submit. submit=true presses Enter / submits the form. Returns result + fresh snapshot.`,
    {
      ref: z.string().optional(),
      target: targetSchema.optional(),
      text: z.string(),
      submit: z.boolean().optional(),
      tabId: z.number().int().optional(),
    },
    async ({ ref, target, text, submit, tabId }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await ctx.send('type', { ...elementParams(ref, target), text, submit, tabId });
      return withSnapshot(ctx, { tabId }, r.result);
    },
  );

  server.tool(
    'browser_scroll',
    'Scroll the page up/down via a trusted (isTrusted) input event. method: "wheel" (mouse wheel, default) or "key" (PageDown/PageUp key events — try when a feed ignores wheels). Returns new scroll position.',
    {
      direction: z.enum(['up', 'down']),
      amount: z.number().int().optional(),
      method: z.enum(['wheel', 'key']).optional(),
      tabId: z.number().int().optional(),
    },
    async ({ direction, amount, method, tabId }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await ctx.send('scroll', { direction, amount, method, tabId });
      return { content: [{ type: 'text', text: JSON.stringify(r.result) }] };
    },
  );

  server.tool(
    'browser_screenshot',
    'Screenshot the current visible tab (PNG, sensitive fields are masked). Errors with TAB_NOT_ACTIVE if tabId is a background tab — select it first (tab_select). Returns an image.',
    { tabId: z.number().int().optional() },
    async ({ tabId }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await ctx.send('screenshot', { tabId });
      const res = r.result as { dataUrl?: string };
      const base64 = res?.dataUrl?.split(',')[1];
      if (!base64) {
        return { content: [{ type: 'text', text: 'ERROR: no screenshot data' }] };
      }
      return {
        content: [{ type: 'image' as const, data: base64, mimeType: 'image/png' }],
      };
    },
  );

  server.tool(
    'browser_wait_for',
    `Wait for a page state instead of sleeping. state: attached | visible | hidden | absent | enabled | value (need ref or target, same as browser_click) | text (inside the element, or page-wide without one; case-insensitive substring) | url (tab URL contains url; survives navigation). Default state: visible with an element, text with only text, url with only url. Legacy selector = attached. timeoutMs default 10000, max ${MAX_WAIT_MS}. Not reached in time -> WAIT_TIMEOUT error with what was last observed (never a silent success). Returns {state, ms, ref?}.`,
    {
      state: z.enum(WAIT_STATES).optional(),
      ref: z.string().optional(),
      target: targetSchema.optional(),
      text: z.string().optional(),
      value: z.string().optional(),
      url: z.string().optional(),
      selector: z.string().optional(),
      timeoutMs: z.number().int().min(0).max(MAX_WAIT_MS).optional(),
      tabId: z.number().int().optional(),
    },
    async ({ state, ref, target, text, value, url, selector, timeoutMs, tabId }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const params = { state, ref, target, text, value, url, selector, timeoutMs };
      normalizeWaitParams(params); // fail fast with INVALID_PARAMS; the extension re-checks (scenario steps)
      const r = await ctx.send('wait_for', { ...params, tabId });
      return { content: [{ type: 'text', text: JSON.stringify(r.result) }] };
    },
  );

  server.tool(
    'browser_tab_list',
    'List open browser tabs (id, title, url, active).',
    {},
    async (_args, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await ctx.send('tab_list', {});
      return { content: [{ type: 'text', text: JSON.stringify(r.result, null, 2) }] };
    },
  );

  server.tool(
    'browser_tab_new',
    'Open a new browser tab, optionally with a URL.',
    { url: z.string().url().optional() },
    async ({ url }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await ctx.send('tab_new', { url });
      return { content: [{ type: 'text', text: JSON.stringify(r.result) }] };
    },
  );

  server.tool(
    'browser_tab_select',
    'Focus a browser tab by id.',
    { tabId: z.number().int() },
    async ({ tabId }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await ctx.send('tab_select', { tabId });
      return { content: [{ type: 'text', text: JSON.stringify(r.result) }] };
    },
  );

  server.tool(
    'browser_tab_close',
    'Close a browser tab (defaults to the active tab).',
    { tabId: z.number().int().optional() },
    async ({ tabId }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await ctx.send('tab_close', { tabId });
      return { content: [{ type: 'text', text: JSON.stringify(r.result) }] };
    },
  );

  server.tool(
    'browser_console_logs',
    'Read captured console logs (log/info/warn/error, uncaught exceptions) from a tab — for debugging.',
    {
      tabId: z.number().int().optional(),
      level: z.enum(['log', 'info', 'warn', 'error']).optional(),
      since: z.number().optional(),
    },
    async ({ tabId, level, since }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await ctx.send('console_logs', { tabId, level, since });
      return { content: [{ type: 'text', text: JSON.stringify(r.result, null, 2) }] };
    },
  );

  server.tool(
    'browser_scenario',
    'Run a MULTI-STEP browser flow server-side and return ONLY the extracted data — saves context vs one snapshot per step. steps: [{action, params}] using the same actions as the individual tools (navigate/click/type/eval_js/scroll/wait_for/...; snapshot steps return only total entry count, not the outline). extract: optional JS expression evaluated in the active tab at the end (its value is the main payload). stopOnError default true.',
    {
      steps: z.array(scenarioStepSchema).min(1),
      extract: z.string().optional(),
      tabId: z.number().int().optional(),
      stopOnError: z.boolean().optional(),
    },
    async ({ steps, extract, tabId, stopOnError }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const results: Array<{ action: string; ok: boolean; summary: string }> = [];
      for (const s of steps) {
        if (extra.signal.aborted) break; // agent gave up — don't start the next step
        try {
          const r = await ctx.send(s.action, { ...s.params, tabId });
          const res = r.result as Record<string, unknown> | undefined;
          let summary = '';
          if (s.action === 'snapshot') {
            summary = `total=${res?.total ?? '?'}`;
          } else {
            summary = JSON.stringify(res ?? {}).slice(0, 200);
          }
          results.push({ action: s.action, ok: true, summary });
        } catch (e) {
          results.push({
            action: s.action,
            ok: false,
            summary: e instanceof Error ? e.message : String(e),
          });
          if (stopOnError !== false) {
            break;
          }
        }
      }
      let extracted: string | null = null;
      if (extract) {
        try {
          const r = await ctx.send('eval_js', { expression: extract, tabId });
          const res = r.result as { value?: string } | undefined;
          extracted = res?.value ?? null;
        } catch (e) {
          extracted = `EXTRACT_FAILED: ${e instanceof Error ? e.message : String(e)}`;
        }
      }
      return {
        content: [{ type: 'text', text: JSON.stringify({ results, extracted }, null, 1) }],
      };
    },
  );

  server.tool(
    'browser_eval',
    'Run a JS expression in a real tab and get the value. Preferred path: chrome.debugger via the extension (tabId, no Chrome flags — a "debugging this tab" banner flashes). Fallback: Playwright CDP (urlPart + CDP_URL, needs --remote-debugging-port=9222). Use for DOM probes and anything the snapshot outline cannot answer.',
    {
      tabId: z.number().int().optional(),
      expression: z.string(),
      urlPart: z.string().optional(),
    },
    async ({ tabId, expression, urlPart }, extra) => {
      const ctx = scoped(baseCtx, extra);
      try {
        const r = await ctx.send('eval_js', { tabId, expression });
        const res = r.result as { value?: string } | undefined;
        if (res?.value === undefined) {
          // surface the raw envelope — silent "undefined" hides protocol bugs
          log.warn('eval_js returned no value', { payload: JSON.stringify(r).slice(0, 400) });
        }
        return { content: [{ type: 'text', text: res?.value ?? `EVAL_PAYLOAD: ${JSON.stringify(r).slice(0, 400)}` }] };
      } catch (e) {
        if (urlPart && ctx.cdpUrl) {
          const r = await cdpEval(ctx.cdpUrl, urlPart, expression);
          return { content: [{ type: 'text', text: r.value }] };
        }
        throw e;
      }
    },
  );
}
