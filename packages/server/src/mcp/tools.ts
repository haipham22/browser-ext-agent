import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ExtAgentError, SCRIPT_LIMITS, targetSchema } from '@haipham22/browser-ext-agent-shared';
import { cdpEval } from '../cdp.js';
import { log } from '../log.js';
import { registerAttachTools } from './attach-tools.js';
import { registerElementTools } from './element-tools.js';
import { registerFormTools } from './form-tools.js';
import { registerTabTools } from './tab-tools.js';
import { codeOf, registerScenarioTools } from './scenario-tools.js';
import {
  elementParams,
  scoped,
  sendAction,
  snapshotFooter,
  strictTools,
  withSnapshot,
  type SnapshotResult,
  type ToolCtx,
} from './tool-helpers.js';

export type { SendCommand, ToolCtx } from './tool-helpers.js';

/**
 * browser_eval falls back to Playwright CDP ONLY when the extension cannot take the command at
 * all (A4). Any other failure (DOMAIN_BLOCKED, EVAL_FAILED, a timeout/cancel whose expression may
 * already have run, …) is final — a fallback would bypass the block or run the expression twice.
 */
const CDP_FALLBACK_CODES: ReadonlySet<string> = new Set(['EXTENSION_NOT_CONNECTED', 'EXTENSION_OUTDATED']);

const EVAL_MAX_CHARS = SCRIPT_LIMITS.maxResultChars;

/** R40: a huge value (3 MB seen) must not land in the agent's context whole; it pages by slicing. */
export function capEvalValue(v: string, total = v.length): string {
  if (total <= EVAL_MAX_CHARS) return v;
  // never end on half a surrogate pair (an emoji became U+FFFD, dogfood r4)
  const end = /[\uD800-\uDBFF]/.test(v.charAt(EVAL_MAX_CHARS - 1)) ? EVAL_MAX_CHARS - 1 : EVAL_MAX_CHARS;
  const next = `${EVAL_MAX_CHARS}, ${2 * EVAL_MAX_CHARS}`;
  return `${v.slice(0, end)}… (cut at ${end} of ${total} chars — return less, or page it: a string with (expr).slice(${next}), anything else with JSON.stringify(expr).slice(${next}))`;
}

export async function evalTool(
  ctx: ToolCtx,
  args: { tabId?: number; expression: string; urlPart?: string },
  cdp: typeof cdpEval = cdpEval,
): Promise<string> {
  const { value, total } = await evalRaw(ctx, args, cdp);
  return capEvalValue(value, total);
}

async function evalRaw(
  ctx: ToolCtx,
  args: { tabId?: number; expression: string; urlPart?: string },
  cdp: typeof cdpEval,
): Promise<{ value: string; total?: number }> {
  const { tabId, expression, urlPart } = args;
  try {
    const r = await ctx.send('eval_js', { tabId, expression });
    // total = the value's full length when the extension carried only its head (dogfood r4)
    const res = r.result as { value?: string; total?: number } | undefined;
    if (res?.value === undefined) {
      // surface the raw envelope — silent "undefined" hides protocol bugs
      log.warn('eval_js returned no value', { payload: JSON.stringify(r).slice(0, 400) });
    }
    return res?.value === undefined
      ? { value: `EVAL_PAYLOAD: ${JSON.stringify(r).slice(0, 400)}` }
      : { value: res.value, total: res.total };
  } catch (e) {
    const code = codeOf(e);
    if (urlPart && ctx.cdpUrl && code && CDP_FALLBACK_CODES.has(code)) {
      return { value: (await cdp(ctx.cdpUrl, urlPart, expression, ctx.blockedDomains?.() ?? [])).value };
    }
    throw e;
  }
}

export function registerTools(server: McpServer, baseCtx: ToolCtx): void {
  strictTools(server);
  server.registerTool(
    'browser_navigate',
    {
      description:
        'Open a URL in the user browser. Pass tabId to load it in a tab you already use; without tabId every call opens a NEW tab, so check browser_tab_list first. Returns title+url, then a DOM snapshot outline. Load event != app ready: on SPAs, browser_wait_for the element you need before acting on it.',
      inputSchema: { url: z.url(), tabId: z.number().int().optional() },
    },
    async ({ url, tabId }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await sendAction(ctx, 'navigate', { url, tabId });
      return withSnapshot(ctx, { tabId }, r.result);
    },
  );

  server.registerTool(
    'browser_snapshot',
    {
      description:
        'Text outline of the page: interactive elements + meaningful text, each with a ref like [ref=e12]. Use refs for click/type — or a target that survives re-snapshots: {role, name} copied from a line (`[ref=e3] button "Save"` -> {role:"button", name:"Save"}). Default scope:"viewport" prints only what is on screen (plus its containers) with "↑ N omitted above" / "↓ N omitted below" markers ("→ N cut off to the right" = a container that scrolls sideways, with the browser_scroll call to use; and "⊘ N covered by another element" for on-screen lines under an open drawer/modal — close it — or a sticky header — scroll) — scroll, or pass scope:"full" for the whole page (paginated: pass offset from the footer). limit = node budget (default 200), cut breadth-first: a line ending "(truncated, N more)" can be expanded alone by passing its ref (or a target) here. Open shadow DOM is included; iframes show as a line — browser_frames gives their frameId, then pass frameId here (and to click/type/...) to see and act inside.',
      inputSchema: {
        tabId: z.number().int().optional(),
        scope: z.enum(['viewport', 'full']).optional(),
        limit: z.number().int().min(1).max(2000).optional(),
        offset: z.number().int().min(0).optional(),
        ref: z.string().optional(),
        target: targetSchema.optional(),
        frameId: z.number().int().min(0).optional(),
      },
    },
    async ({ tabId, scope, limit, offset, ref, target, frameId }, extra) => {
      const ctx = scoped(baseCtx, extra);
      if (offset && (scope === 'viewport' || ref !== undefined || target !== undefined)) {
        throw new ExtAgentError(
          'INVALID_PARAMS',
          'offset pages scope:"full" only — drop offset, or pass scope:"full" without ref/target',
        );
      }
      if (offset) scope = 'full';
      const r = await ctx.send('snapshot', { tabId, scope, limit, offset, ref, target, frameId });
      const s = (r.result ?? {}) as SnapshotResult;
      let outline = s.outline || '(empty page — nothing visible to outline)';
      if (!s.outline && s.total && offset)
        outline = `(offset ${offset} is past the last entry — the page has ${s.total})`;
      return { content: [{ type: 'text', text: outline + snapshotFooter(s, offset) }] };
    },
  );

  registerPageTools(server, baseCtx);
}

/** scroll, screenshot, the element / form / attach / tab tool groups, frames, eval — in tools/list order */
function registerPageTools(server: McpServer, baseCtx: ToolCtx): void {
  server.registerTool(
    'browser_scroll',
    {
      description:
        'Scroll the page via a trusted (isTrusted) input event, or — with ref/target — scroll the nearest scrollable container of that element (wide table, sidebar, list; moved:false = already at the end). amount in px, default 600. method (page only): "wheel" (default) or "key" (PageDown/PageUp, up/down only — try when a feed ignores wheels). Returns the new scroll position.',
      inputSchema: {
        direction: z.enum(['up', 'down', 'left', 'right']),
        ref: z.string().optional(),
        target: targetSchema.optional(),
        amount: z.number().int().optional(),
        method: z.enum(['wheel', 'key']).optional(),
        tabId: z.number().int().optional(),
      },
    },
    async ({ direction, ref, target, amount, method, tabId }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await sendAction(ctx, 'scroll', {
        direction,
        amount,
        method,
        tabId,
        ...(ref !== undefined || target !== undefined ? elementParams(ref, target) : {}),
      });
      return { content: [{ type: 'text', text: JSON.stringify(r.result) }] };
    },
  );

  server.registerTool(
    'browser_screenshot',
    {
      description:
        'Screenshot a tab (PNG, sensitive fields are masked) — the active tab by default. A background tabId works only when the user allowed background tabs in the extension popup (else TAB_NOT_ACTIVE — tab_select it first). Returns an image.',
      inputSchema: { tabId: z.number().int().optional() },
    },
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

  registerElementTools(server, baseCtx);
  registerFormTools(server, baseCtx);
  registerAttachTools(server, baseCtx);
  registerTabTools(server, baseCtx);

  server.registerTool(
    'browser_frames',
    {
      description:
        "List the frames of the active tab: [{frameId, url, title, name, frameTitle}] — frameId 0 is the top page (full URL); child-frame URLs drop their query/hash; frameTitle = the iframe element's title (same-origin frames). Snapshots show iframes as a line; pass a frameId to browser_snapshot / click / type / press / select_option / set_checked / wait_for to see and act INSIDE that frame (works for cross-origin iframes too). frameIds change when the frame reloads — list again after a navigation. Trusted clicks are top-frame only.",
      inputSchema: { tabId: z.number().int().optional() },
    },
    async ({ tabId }, extra) => {
      const r = await scoped(baseCtx, extra).send('frame_list', { tabId });
      return { content: [{ type: 'text', text: JSON.stringify(r.result) }] };
    },
  );

  registerScenarioTools(server, (extra) => scoped(baseCtx, extra));

  server.registerTool(
    'browser_eval',
    {
      description:
        'Run a JS expression in a real tab and get the value. Preferred path: chrome.debugger via the extension (tabId, no Chrome flags — a "debugging this tab" banner flashes). Fallback (only when the extension is not connected or too old): Playwright CDP (urlPart + CDP_URL, needs --remote-debugging-port=9222); blockedDomains apply on both paths. Use for DOM probes and anything the snapshot outline cannot answer. Values over 20000 chars are cut (the note says how to page). It reads the page as the page itself can — field values and text are NOT masked here (snapshots and screenshots mask them): never return passwords or tokens to the conversation.',
      inputSchema: {
        tabId: z.number().int().optional(),
        expression: z.string(),
        urlPart: z.string().optional(),
      },
    },
    async (args, extra) => ({ content: [{ type: 'text', text: await evalTool(scoped(baseCtx, extra), args) }] }),
  );
}
