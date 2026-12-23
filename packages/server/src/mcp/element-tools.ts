import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import {
  ATTACH_LIMITS,
  ATTACH_MODES,
  ExtAgentError,
  MAX_WAIT_MS,
  WAIT_STATES,
  normalizeWaitParams,
  parseKeyCombo,
  targetSchema,
} from '@haipham22/browser-ext-agent-shared';
import { unstageFiles, withAttachments } from '../file-attach.js';
import { TARGET_HELP, TARGET_SEE_CLICK, elementParams, scoped, sendAction, withSnapshot, type ToolCtx } from './tool-helpers.js';

const EXPECT_HELP =
  'expect:"navigation" waits (listener armed before dispatch) until this tab finished loading a new URL and returns navigation:{tabId,url,title}; expect:"popup" waits for a NEW tab opened by this one and returns popup:{tabId,url,title} (then tab_select / pass that tabId). Not reached within expectTimeoutMs (default 10000) -> WAIT_TIMEOUT: the action WAS dispatched, never repeat it blindly.';
const expectSchema = {
  expect: z.enum(['navigation', 'popup']).optional(),
  expectTimeoutMs: z.number().int().min(100).max(20_000).optional(),
};

export function registerElementTools(server: McpServer, baseCtx: ToolCtx): void {
  server.registerTool(
    'browser_click',
    { description: `Click an element. ${TARGET_HELP} Fails without clicking (safe to retry) if it is hidden, disabled or covered (ELEMENT_OBSCURED). Returns action result + fresh snapshot — check it: a successful click is not a saved/sent result; confirm the effect (toast, new URL, changed list) or browser_wait_for it. The server never retries a click: after a timeout or COMMAND_CANCELLED, look at the page before clicking again (it may have gone through). trusted=true dispatches a real (isTrusted) mouse click via chrome.debugger — use when the site ignores synthetic clicks (anti-bot variation pickers). ${EXPECT_HELP}`, inputSchema: {
      ref: z.string().optional(),
      target: targetSchema.optional(),
      tabId: z.number().int().optional(),
      frameId: z.number().int().min(0).optional(),
      trusted: z.boolean().optional(),
      ...expectSchema,
    } },
    async ({ ref, target, tabId, frameId, trusted, expect, expectTimeoutMs }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await sendAction(ctx, 'click', { ...elementParams(ref, target), tabId, frameId, trusted, expect, expectTimeoutMs });
      return withSnapshot(ctx, { tabId, frameId }, r.result);
    },
  );

  server.registerTool(
    'browser_find',
    { description: 'List EVERY element matching a target — {role, name} / {text} / {selector}, exact:false = case-insensitive substring — as {total, matches:[{ref, role, name, rect:{x,y,w,h}, visible, inViewport}]} (first 50; [] when none). Read-only: nothing is clicked. Use it when a target is AMBIGUOUS_TARGET or to count/compare rows, then act on the ref you chose.', inputSchema: {
      target: targetSchema,
      tabId: z.number().int().optional(),
      frameId: z.number().int().min(0).optional(),
    } },
    async ({ target, tabId, frameId }, extra) => {
      const r = await scoped(baseCtx, extra).send('find', { target, tabId, frameId });
      return { content: [{ type: 'text', text: JSON.stringify(r.result) }] };
    },
  );

  server.registerTool(
    'browser_type',
    { description: `Replace the text of an input/textarea or a rich editor (contenteditable). ${TARGET_SEE_CLICK} The value is read back: verified "exact" or "reformatted" (input mask), else TYPE_VERIFY_FAILED and no submit. submit=true presses Enter / submits the form. Returns result + fresh snapshot; after a submit, confirm the outcome before moving on (with submit:true, expect:"navigation" returns the URL the form led to). Result sensitive:true = a secret field — never put that value in a saved scenario (use a {{param}}).`, inputSchema: {
      ref: z.string().optional(),
      target: targetSchema.optional(),
      text: z.string(),
      submit: z.boolean().optional(),
      tabId: z.number().int().optional(),
      frameId: z.number().int().min(0).optional(),
      ...expectSchema,
    } },
    async ({ ref, target, text, submit, tabId, frameId, expect, expectTimeoutMs }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await sendAction(ctx, 'type', { ...elementParams(ref, target), text, submit, tabId, frameId, expect, expectTimeoutMs });
      return withSnapshot(ctx, { tabId, frameId }, r.result);
    },
  );

  server.registerTool(
    'browser_wait_for',
    { description: `Wait for a page state instead of sleeping. state: attached | visible | hidden | absent | enabled | value (need ref or target, same as browser_click) | text (inside the element, or page-wide without one; case-insensitive substring) | url (tab URL contains url; survives navigation). Default state: visible with an element, text with only text, url with only url. Legacy selector = attached. timeoutMs default 10000, max ${MAX_WAIT_MS}. Not reached in time -> WAIT_TIMEOUT error with what was last observed (never a silent success). Returns {state, ms, ref?}.`, inputSchema: {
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
    } },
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
    { description: `Press a key or shortcut as trusted keyboard input: "Enter", "Tab", "Escape", "ArrowDown", "PageDown", "Backspace", "F5", one character ("a", "/"), or a combo with + ("Control+a", "Meta+Shift+K", "Control++"). Optional ref/target (and frameId) focuses that element first; without one the key goes to whatever has focus. Waits for a navigation the key starts (Enter submitting a form). Returns result + fresh snapshot — confirm the effect. expect / expectTimeoutMs: same as browser_click.`, inputSchema: {
      key: z.string().min(1),
      ref: z.string().optional(),
      target: targetSchema.optional(),
      tabId: z.number().int().optional(),
      frameId: z.number().int().min(0).optional(),
      ...expectSchema,
    } },
    async ({ key, ref, target, tabId, frameId, expect, expectTimeoutMs }, extra) => {
      parseKeyCombo(key); // fail fast with INVALID_PARAMS
      if (ref !== undefined && target !== undefined) throw new ExtAgentError('INVALID_PARAMS', 'pass at most one of ref or target');
      const ctx = scoped(baseCtx, extra);
      const r = await sendAction(ctx, 'press', { key, ref, target, tabId, frameId, expect, expectTimeoutMs });
      return withSnapshot(ctx, { tabId, frameId }, r.result);
    },
  );

  server.registerTool(
    'browser_select_option',
    { description: `Choose option(s) of a native <select>. ${TARGET_SEE_CLICK} option = the option's value or its visible label (exact), or an array for a multi-select. Fires input+change and reads the selection back (STATE_VERIFY_FAILED if the page reverts it). A custom dropdown (div/ARIA combobox) is not a <select>: click it open, then click the option. Returns result + fresh snapshot.`, inputSchema: {
      ref: z.string().optional(),
      target: targetSchema.optional(),
      option: z.union([z.string(), z.array(z.string()).min(1)]),
      tabId: z.number().int().optional(),
      frameId: z.number().int().min(0).optional(),
    } },
    async ({ ref, target, option, tabId, frameId }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await sendAction(ctx, 'select_option', { ...elementParams(ref, target), option, tabId, frameId });
      return withSnapshot(ctx, { tabId, frameId }, r.result);
    },
  );

  server.registerTool(
    'browser_set_checked',
    { description: `Set a checkbox, radio or switch (native or ARIA role) to checked:true|false. ${TARGET_SEE_CLICK} A <label> target works too. Already in that state -> no click, changed:false. A visually hidden native input is toggled through its visible label. Reads the state back (STATE_VERIFY_FAILED if it did not stick). A radio cannot be unchecked — check another option. Returns result + fresh snapshot.`, inputSchema: {
      ref: z.string().optional(),
      target: targetSchema.optional(),
      checked: z.boolean(),
      tabId: z.number().int().optional(),
      frameId: z.number().int().min(0).optional(),
    } },
    async ({ ref, target, checked, tabId, frameId }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await sendAction(ctx, 'set_checked', { ...elementParams(ref, target), checked, tabId, frameId });
      return withSnapshot(ctx, { tabId, frameId }, r.result);
    },
  );

  server.registerTool(
    'browser_attach_inbox',
    { description: `Where browser_attach_files reads files from: by default each agent session gets a PRIVATE staging inbox ({dir} — one folder per session, cleaned up when the session ends or after 24h idle). Copy the files you want to attach into it with your own tools (shell cp / Write), then pass the file NAMES to browser_attach_files. If the server was started with --attach-dir / ATTACH_DIRS, returns {dirs} instead: files may come straight from those folders, no inbox needed.`, inputSchema: {} },
    async (_args, extra) => {
      const ctx = scoped(baseCtx, extra);
      const dirs = ctx.attachDirs();
      if (dirs.length > 0) return { content: [{ type: 'text', text: JSON.stringify({ dirs }) }] };
      const dir = await ctx.attachInbox(ctx.sessionId);
      return { content: [{ type: 'text', text: JSON.stringify({ dir }) }] };
    },
  );

  server.registerTool(
    'browser_attach_files',
    { description: `Attach local files to the page without the OS file picker or the clipboard — e.g. send an image in a web chat, fill an upload field. paths: file names relative to your staging inbox (call browser_attach_inbox first and copy the files there with your own tools; an absolute path must be inside it) — or, when the server was started with --attach-dir / ATTACH_DIRS, paths may be absolute inside those folders, with a relative path starting at the first one. The server reads the bytes itself — they never enter your context. Another session's inbox is unreachable; missing / not a regular file / outside / too big (${ATTACH_LIMITS.maxFiles} files, ${ATTACH_LIMITS.maxFileBytes / 1048576} MiB each, ${ATTACH_LIMITS.maxTotalBytes / 1048576} MiB total) -> ATTACH_REFUSED. In staging mode clean up afterwards with browser_unstage_files. mode: input = target is an <input type=file> (hidden ones too: target {selector:"input[type=file]"}), its files are set + change fired; paste = the files are pasted into the target (a chat composer / editor); drop = dropped onto the target (a drop zone); auto (default) = input for a file input, else paste. Paste/drop are synthetic events: result handled:true means the page took them (preventDefault) — still verify (snapshot / wait_for the preview or the sent message) before clicking Send. Works in background tabs when the user allowed them. ${TARGET_SEE_CLICK} Returns result + fresh snapshot.`, inputSchema: {
      paths: z.array(z.string().min(1)).min(1).max(ATTACH_LIMITS.maxFiles),
      ref: z.string().optional(),
      target: targetSchema.optional(),
      mode: z.enum(ATTACH_MODES).optional(),
      tabId: z.number().int().optional(),
      frameId: z.number().int().min(0).optional(),
    } },
    async ({ paths, ref, target, mode, tabId, frameId }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const allowed = ctx.attachDirs();
      const dirs = allowed.length > 0 ? allowed : [await ctx.attachInbox(ctx.sessionId)];
      const params = await withAttachments({ paths, ...elementParams(ref, target), mode, tabId, frameId }, dirs);
      const r = await sendAction(ctx, 'attach_files', params);
      return withSnapshot(ctx, { tabId, frameId }, r.result);
    },
  );

  server.registerTool(
    'browser_unstage_files',
    { description: 'Delete files you staged for browser_attach_files from your session inbox (relative paths; absolute paths must be inside the inbox). Returns which were removed and which were not found. Refused when the server runs in --attach-dir mode: the server never deletes from owner-chosen folders.', inputSchema: {
      paths: z.array(z.string().min(1)).min(1),
    } },
    async ({ paths }, extra) => {
      const ctx = scoped(baseCtx, extra);
      if (ctx.attachDirs().length > 0) {
        throw new ExtAgentError('INVALID_PARAMS', 'browser_unstage_files works only in staging mode (no --attach-dir / ATTACH_DIRS)');
      }
      const dir = await ctx.attachInbox(ctx.sessionId);
      const r = await unstageFiles(paths, dir);
      return { content: [{ type: 'text', text: JSON.stringify(r) }] };
    },
  );

  server.registerTool(
    'browser_handle_dialog',
    { description: 'Answer the NEXT JS dialog of the tab (alert / confirm / prompt / beforeunload "leave site?") — call it BEFORE the click/press/navigation that opens the dialog: a dialog that is already open cannot be answered by the agent. accept:true = OK/Leave, false = Cancel/Stay; promptText = the answer typed into a prompt. One-shot, stays armed for timeoutMs (default 30000, max 120000; a "debugging this tab" banner shows meanwhile); disarm:true cancels it. The command that triggered the dialog reports it as dialog:{type, message, accepted}. If an action fails with DIALOG_OPEN, the dialog opened unarmed: ask the user to answer it in the browser.', inputSchema: {
      accept: z.boolean(),
      promptText: z.string().optional(),
      timeoutMs: z.number().int().min(1000).max(120_000).optional(),
      disarm: z.boolean().optional(),
      tabId: z.number().int().optional(),
    } },
    async ({ accept, promptText, timeoutMs, disarm, tabId }, extra) => {
      const r = await scoped(baseCtx, extra).send('handle_dialog', { accept, promptText, timeoutMs, disarm, tabId });
      return { content: [{ type: 'text', text: JSON.stringify(r.result) }] };
    },
  );
}
