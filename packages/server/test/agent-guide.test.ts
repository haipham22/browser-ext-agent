import { readFileSync } from 'node:fs';

import { ACTION_EVIDENCE, ERROR_CODES } from '@haipham22/browser-ext-agent-shared';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it } from 'vitest';

import { agentGuide } from '../src/mcp/agent-guide.js';
import { registerTools, type ToolCtx } from '../src/mcp/tools.js';

function registeredTools(): string[] {
  const names: string[] = [];
  const fake = { registerTool: (name: string) => names.push(name) } as unknown as McpServer;
  const ctx: ToolCtx = {
    send: () => Promise.resolve({}),
    attachDirs: () => [],
    attachInbox: () => '/tmp/x',
  };
  registerTools(fake, ctx);
  return names;
}

describe('R17 agent guide (MCP instructions)', () => {
  it('is short, versioned, and names only tools this server registers', () => {
    const names = registeredTools();
    // browser_script runs in the extension's sandbox (D76): always registered, no --sandbox flag
    expect(names).toContain('browser_script');
    const guide = agentGuide('9.8.7');
    expect(guide.split('\n').length).toBeLessThanOrEqual(60);
    expect(guide).toContain('browser-ext-agent 9.8.7');
    const mentioned = new Set(guide.match(/browser_[a-z_]+/g));
    // "browser_tab_list / _new / _select / _close" shorthand: the full names must exist too
    for (const n of mentioned) expect(names, n).toContain(n);
    for (const n of ['browser_tab_new', 'browser_tab_select', 'browser_tab_close']) expect(names).toContain(n);
  });
});

describe('agent skill (skills/browser-ext-agent, D143)', () => {
  const skill = readFileSync(new URL('../../../skills/browser-ext-agent/SKILL.md', import.meta.url), 'utf8');

  it('lists every registered tool in its table and names no other', () => {
    const table = skill.split('## Tools')[1]?.split('\n## ')[0] ?? '';
    const cells = [...table.matchAll(/^\|[^|]+\|([^|]+)\|$/gm)].map((m) => m[1] ?? '').slice(1);
    const listed = cells.flatMap((c) => [...c.matchAll(/`([a-z_]+)`/g)].map((m) => `browser_${m[1]}`));
    const names = registeredTools();
    // `expect` is a parameter named in the Wait row
    expect(new Set(listed.filter((n) => n !== 'browser_expect'))).toEqual(new Set(names));
    for (const n of skill.match(/browser_[a-z_]*[a-z]/g) ?? []) expect(names, n).toContain(n);
  });

  it('names only error codes that exist', () => {
    const known = [...Object.keys(ERROR_CODES), ...Object.keys(ACTION_EVIDENCE)];
    const named = skill.match(/\b[A-Z]+(?:_[A-Z]+)+\b/g) ?? [];
    expect(named.length).toBeGreaterThan(5);
    for (const c of named) expect(known, c).toContain(c);
  });
});
