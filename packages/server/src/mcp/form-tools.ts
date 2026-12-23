import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { targetSchema } from '@haipham22/browser-ext-agent-shared';
import { TARGET_SEE_CLICK, elementParams, scoped, sendAction, withSnapshot, type ToolCtx } from './tool-helpers.js';

/** Native form controls and JS dialogs: select_option, set_checked, handle_dialog (R6). */
export function registerFormTools(server: McpServer, baseCtx: ToolCtx): void {
  server.registerTool(
    'browser_select_option',
    {
      description: `Choose option(s) of a native <select>. ${TARGET_SEE_CLICK} option = the option's value or its visible label (exact), or an array for a multi-select. Fires input+change and reads the selection back (STATE_VERIFY_FAILED if the page reverts it). A custom dropdown (div/ARIA combobox) is not a <select>: click it open, then click the option. Returns result + fresh snapshot.`,
      inputSchema: {
        ref: z.string().optional(),
        target: targetSchema.optional(),
        option: z.union([z.string(), z.array(z.string()).min(1)]),
        tabId: z.number().int().optional(),
        frameId: z.number().int().min(0).optional(),
      },
    },
    async ({ ref, target, option, tabId, frameId }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await sendAction(ctx, 'select_option', { ...elementParams(ref, target), option, tabId, frameId });
      return withSnapshot(ctx, { tabId, frameId }, r.result);
    },
  );

  server.registerTool(
    'browser_set_checked',
    {
      description: `Set a checkbox, radio or switch (native or ARIA role) to checked:true|false. ${TARGET_SEE_CLICK} A <label> target works too. Already in that state -> no click, changed:false. A visually hidden native input is toggled through its visible label. Reads the state back (STATE_VERIFY_FAILED if it did not stick). A radio cannot be unchecked — check another option. Returns result + fresh snapshot.`,
      inputSchema: {
        ref: z.string().optional(),
        target: targetSchema.optional(),
        checked: z.boolean(),
        tabId: z.number().int().optional(),
        frameId: z.number().int().min(0).optional(),
      },
    },
    async ({ ref, target, checked, tabId, frameId }, extra) => {
      const ctx = scoped(baseCtx, extra);
      const r = await sendAction(ctx, 'set_checked', { ...elementParams(ref, target), checked, tabId, frameId });
      return withSnapshot(ctx, { tabId, frameId }, r.result);
    },
  );

  server.registerTool(
    'browser_handle_dialog',
    {
      description:
        'Answer the NEXT JS dialog of the tab (alert / confirm / prompt / beforeunload "leave site?") — call it BEFORE the click/press/navigation that opens the dialog: a dialog that is already open cannot be answered by the agent. accept:true = OK/Leave, false = Cancel/Stay; promptText = the answer typed into a prompt. One-shot, stays armed for timeoutMs (default 30000, max 120000; a "debugging this tab" banner shows meanwhile); disarm:true cancels it. The command that triggered the dialog reports it as dialog:{type, message, accepted}. If an action fails with DIALOG_OPEN, the dialog opened unarmed: ask the user to answer it in the browser.',
      inputSchema: {
        accept: z.boolean(),
        promptText: z.string().optional(),
        timeoutMs: z.number().int().min(1000).max(120_000).optional(),
        disarm: z.boolean().optional(),
        tabId: z.number().int().optional(),
      },
    },
    async ({ accept, promptText, timeoutMs, disarm, tabId }, extra) => {
      const r = await scoped(baseCtx, extra).send('handle_dialog', { accept, promptText, timeoutMs, disarm, tabId });
      return { content: [{ type: 'text', text: JSON.stringify(r.result) }] };
    },
  );
}
