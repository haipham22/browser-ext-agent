import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it } from 'vitest';

import { agentGuide } from '../src/mcp/agent-guide.js';
import { registerTools, type ToolCtx } from '../src/mcp/tools.js';

describe('R17 agent guide (MCP instructions)', () => {
  it.each([false, true])('is short, versioned, and names only tools this server registers (sandbox %s)', (sandbox) => {
    const names: string[] = [];
    const fake = { registerTool: (name: string) => names.push(name) } as unknown as McpServer;
    const ctx: ToolCtx = { send: async () => ({}), sandbox, attachDirs: () => [], attachInbox: async () => '/tmp/x' };
    registerTools(fake, ctx);
    expect(names.includes('browser_script')).toBe(sandbox);
    const guide = agentGuide('9.8.7', sandbox);
    expect(guide.split('\n').length).toBeLessThanOrEqual(60);
    expect(guide).toContain('browser-ext-agent 9.8.7');
    const mentioned = new Set(guide.match(/browser_[a-z_]+/g));
    // "browser_tab_list / _new / _select / _close" shorthand: the full names must exist too
    for (const n of mentioned) expect(names, n).toContain(n);
    for (const n of ['browser_tab_new', 'browser_tab_select', 'browser_tab_close']) expect(names).toContain(n);
  });
});
