import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ATTACH_LIMITS, ATTACH_MODES, ExtAgentError, targetSchema } from '@haipham22/browser-ext-agent-shared';
import { unstageFiles, withAttachments } from '../file-attach.js';
import { TARGET_SEE_CLICK, elementParams, scoped, sendAction, withSnapshot, type ToolCtx } from './tool-helpers.js';

/** Local files into a page without the OS picker (R10, D52/D56): staging inbox, attach, unstage. */
export function registerAttachTools(server: McpServer, baseCtx: ToolCtx): void {
  server.registerTool(
    'browser_attach_inbox',
    {
      description: `Where browser_attach_files reads files from: by default each agent session gets a PRIVATE staging inbox ({dir} — one folder per session, cleaned up when the session ends or after 24h idle). Copy the files you want to attach into it with your own tools (shell cp / Write), then pass the file NAMES to browser_attach_files. If the server was started with --attach-dir / ATTACH_DIRS, returns {dirs} instead: files may come straight from those folders, no inbox needed.`,
      inputSchema: {},
    },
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
    {
      description: `Attach local files to the page without the OS file picker or the clipboard — e.g. send an image in a web chat, fill an upload field. paths: file names relative to your staging inbox (call browser_attach_inbox first and copy the files there with your own tools; an absolute path must be inside it) — or, when the server was started with --attach-dir / ATTACH_DIRS, paths may be absolute inside those folders, with a relative path starting at the first one. The server reads the bytes itself — they never enter your context. Another session's inbox is unreachable; missing / not a regular file / outside / too big (${ATTACH_LIMITS.maxFiles} files, ${ATTACH_LIMITS.maxFileBytes / 1048576} MiB each, ${ATTACH_LIMITS.maxTotalBytes / 1048576} MiB total) -> ATTACH_REFUSED. In staging mode clean up afterwards with browser_unstage_files. mode: input = target is an <input type=file> (hidden ones too: target {selector:"input[type=file]"}), its files are set + change fired; paste = the files are pasted into the target (a chat composer / editor); drop = dropped onto the target (a drop zone); auto (default) = input for a file input, else paste. Paste/drop are synthetic events: result handled:true means the page took them (preventDefault) — still verify (snapshot / wait_for the preview or the sent message) before clicking Send. Works in background tabs when the user allowed them. ${TARGET_SEE_CLICK} Returns result + fresh snapshot.`,
      inputSchema: {
        paths: z.array(z.string().min(1)).min(1).max(ATTACH_LIMITS.maxFiles),
        ref: z.string().optional(),
        target: targetSchema.optional(),
        mode: z.enum(ATTACH_MODES).optional(),
        tabId: z.number().int().optional(),
        frameId: z.number().int().min(0).optional(),
      },
    },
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
    {
      description:
        'Delete files you staged for browser_attach_files from your session inbox (relative paths; absolute paths must be inside the inbox). Returns which were removed and which were not found. Refused when the server runs in --attach-dir mode: the server never deletes from owner-chosen folders.',
      inputSchema: {
        paths: z.array(z.string().min(1)).min(1),
      },
    },
    async ({ paths }, extra) => {
      const ctx = scoped(baseCtx, extra);
      if (ctx.attachDirs().length > 0) {
        throw new ExtAgentError(
          'INVALID_PARAMS',
          'browser_unstage_files works only in staging mode (no --attach-dir / ATTACH_DIRS)',
        );
      }
      const dir = await ctx.attachInbox(ctx.sessionId);
      const r = await unstageFiles(paths, dir);
      return { content: [{ type: 'text', text: JSON.stringify(r) }] };
    },
  );
}
