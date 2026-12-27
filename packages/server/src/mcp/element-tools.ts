import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  ExtAgentError,
  MAX_WAIT_MS,
  WAIT_STATES,
  normalizeWaitParams,
  parseKeyCombo,
  targetSchema,
} from '@haipham22/browser-ext-agent-shared';
import {
  TARGET_HELP,
  TARGET_SEE_CLICK,
  elementParams,
  scoped,
  sendAction,
  withSnapshot,
  type ToolCtx,
} from './tool-helpers.js';

const EXPECT_HELP =
  'expect:"navigation" waits (listener armed before dispatch) until this tab finished loading a new URL and returns navigation:{tabId,url,title}; expect:"popup" waits for a NEW tab opened by this one and returns popup:{tabId,url,title} (then tab_select / pass that tabId). Not reached within expectTimeoutMs (default 10000) -> WAIT_TIMEOUT: the action WAS dispatched, never repeat it blindly.';
const expectSchema = {
  expect: z.enum(['navigation', 'popup']).optional(),
  expectTimeoutMs: z.number().int().min(100).max(20_000).optional(),
};

export function registerElementTools(server: McpServer, baseCtx: ToolCtx): void {
  server.registerTool(
    'browser_click',
    {
      description: `Click an element. ${TARGET_HELP} Fails without clicking (safe to retry) if it is hidden, disabled or covered (ELEMENT_OBSCURED). Returns action result + fresh snapshot — check it: a successful click is not a saved/sent result; confirm the effect (toast, new URL, changed list) or browser_wait_for it. A click waits only 0.5 s for a navigation to START: when the page navigates later (a redirect after a request), pass expect:"navigation" or the snapshot shows the old page. The server never retries a click: after a timeout or COMMAND_CANCELLED, look at the page before clicking again (it may have gone through). trusted=true dispatches a real (isTrusted) mouse click via chrome.debugger — use when the site ignores synthetic clicks (anti-bot variation pickers) or the button opens a window with window.open(), which Chrome blocks on a plain click. ${EXPECT_HELP}`,
      inputSchema: {
        ref: z.string().optional(),
        target: targetSchema.optional(),
        tabId: z.number().int().optional(),
        frameId: z.number().int().min(0).optional(),
        trusted: z.boolean().optional(),
        ...expectSchema,
      },
    },
    async ({ ref, target, tabId, frameId, trusted, expect, expectTimeoutMs }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await sendAction(ctx, 'click', {
        ...elementParams(ref, target),
        tabId,
        frameId,
        trusted,
        expect,
        expectTimeoutMs,
      });
      return withSnapshot(ctx, { tabId, frameId }, r.result);
    },
  );

  server.registerTool(
    'browser_find',
    {
      description:
        'List EVERY element matching a target — {role, name} / {text} / {selector}, exact:false = case-insensitive substring — as {total, matches:[{ref, role, name, rect:{x,y,w,h}, visible, inViewport, covered}]} (first 50; [] when none). Read-only: nothing is clicked. Use it when a target is AMBIGUOUS_TARGET or to count/compare rows, then act on the ref you chose.',
      inputSchema: {
        target: targetSchema,
        tabId: z.number().int().optional(),
        frameId: z.number().int().min(0).optional(),
      },
    },
    async ({ target, tabId, frameId }, extra) => {
      const r = await scoped(baseCtx, extra).send('find', { target, tabId, frameId });
      const none =
        (r.result as { total?: number } | undefined)?.total === 0 &&
        target.exact !== false &&
        (target.name !== undefined || target.text !== undefined);
      const hint = none ? { hint: 'no exact match — exact:false matches a case-insensitive substring' } : {};
      return { content: [{ type: 'text', text: JSON.stringify({ ...(r.result as object), ...hint }) }] };
    },
  );

  server.registerTool(
    'browser_type',
    {
      description: `Replace the text of an input/textarea or a rich editor (contenteditable). ${TARGET_SEE_CLICK} The value is read back: verified "exact" or "reformatted" (input mask), else TYPE_VERIFY_FAILED and no submit. submit=true presses Enter / submits the form. Returns result + fresh snapshot; after a submit, confirm the outcome before moving on (with submit:true, expect:"navigation" returns the URL the form led to). Result sensitive:true = a secret field — never put that value in a saved scenario (use a {{param}}).`,
      inputSchema: {
        ref: z.string().optional(),
        target: targetSchema.optional(),
        text: z.string(),
        submit: z.boolean().optional(),
        tabId: z.number().int().optional(),
        frameId: z.number().int().min(0).optional(),
        ...expectSchema,
      },
    },
    async ({ ref, target, text, submit, tabId, frameId, expect, expectTimeoutMs }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await sendAction(ctx, 'type', {
        ...elementParams(ref, target),
        text,
        submit,
        tabId,
        frameId,
        expect,
        expectTimeoutMs,
      });
      return withSnapshot(ctx, { tabId, frameId }, r.result);
    },
  );

  registerWaitAndPress(server, baseCtx);
}

function registerWaitAndPress(server: McpServer, baseCtx: ToolCtx): void {
  server.registerTool(
    'browser_wait_for',
    {
      description: `Wait for a page state instead of sleeping. state: attached | visible | hidden | absent | enabled | value (need ref or target, same as browser_click) | text (inside the element, or page-wide without one; case-insensitive substring) | url (tab URL contains url; survives navigation). Default state: visible with an element, text with only text, url with only url. Legacy selector = attached. timeoutMs default 10000, max ${MAX_WAIT_MS}. Not reached in time -> WAIT_TIMEOUT error with what was last observed (never a silent success). Returns {state, ms, ref?}.`,
      inputSchema: {
        state: z.enum(WAIT_STATES).optional(),
        ref: z.string().optional(),
        target: targetSchema.optional(),
        text: z.string().optional(),
        value: z.string().optional(),
        url: z.string().optional(),
        selector: z.string().optional(),
        timeoutMs: z.number().int().min(0).max(MAX_WAIT_MS).optional(),
        tabId: z.number().int().optional(),
        frameId: z.number().int().min(0).optional(),
      },
    },
    async ({ state, ref, target, text, value, url, selector, timeoutMs, tabId, frameId }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const params = { state, ref, target, text, value, url, selector, timeoutMs };
      normalizeWaitParams(params); // fail fast with INVALID_PARAMS; the extension re-checks (scenario steps)
      const r = await ctx.send('wait_for', { ...params, tabId, frameId });
      return { content: [{ type: 'text', text: JSON.stringify(r.result) }] };
    },
  );

  server.registerTool(
    'browser_press',
    {
      description: `Press a key or shortcut as trusted keyboard input: "Enter", "Tab", "Escape", "ArrowDown", "PageDown", "Backspace", "F5", one character ("a", "/"), or a combo with + ("Control+a", "Meta+Shift+K", "Control++"). Optional ref/target (and frameId) focuses that element first; without one the key goes to whatever has focus. Waits for a navigation the key starts (Enter submitting a form). Returns result + fresh snapshot — confirm the effect. expect / expectTimeoutMs: same as browser_click.`,
      inputSchema: {
        key: z.string().min(1),
        ref: z.string().optional(),
        target: targetSchema.optional(),
        tabId: z.number().int().optional(),
        frameId: z.number().int().min(0).optional(),
        ...expectSchema,
      },
    },
    async ({ key, ref, target, tabId, frameId, expect, expectTimeoutMs }, extra) => {
      parseKeyCombo(key); // fail fast with INVALID_PARAMS
      if (ref !== undefined && target !== undefined)
        throw new ExtAgentError('INVALID_PARAMS', 'pass at most one of ref or target');
      const ctx = scoped(baseCtx, extra);
      const r = await sendAction(ctx, 'press', { key, ref, target, tabId, frameId, expect, expectTimeoutMs });
      return withSnapshot(ctx, { tabId, frameId }, r.result);
    },
  );
}
