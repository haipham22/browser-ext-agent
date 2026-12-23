import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ExtAgentError, targetSchema } from '@haipham22/browser-ext-agent-shared';
import { strictTools } from '../src/mcp/tool-helpers.js';

async function connect(): Promise<Client> {
  const server = new McpServer({ name: 't', version: '0' });
  strictTools(server);
  server.registerTool(
    'wait',
    { description: 'd', inputSchema: { text: z.string(), timeoutMs: z.number().optional() } },
    () =>
      Promise.resolve({
        content: [{ type: 'text', text: 'ok' }],
      }),
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'c', version: '0' });
  await client.connect(b);
  return client;
}

const textOf = (r: unknown): string => (r as { content: Array<{ text: string }> }).content[0]?.text ?? '';

import { snapshotFooter } from '../src/mcp/tool-helpers.js';

describe('paging footer', () => {
  it('valid JSON hint, end marker, nothing past the end', () => {
    expect(snapshotFooter({ total: 50, nextOffset: 40 }, 0)).toContain('browser_snapshot {"scope":"full","offset":40}');
    expect(snapshotFooter({ total: 50, nextOffset: null }, 40)).toContain('(entries 41-50 of 50 — end)');
    expect(snapshotFooter({ total: 50, nextOffset: null }, 900)).toBe('');
  });
});

describe('R30 one error shape', () => {
  it('a misspelled key is refused, not ignored', async () => {
    const c = await connect();
    const r = await c.callTool({ name: 'wait', arguments: { text: 'x', timeout: 1500 } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/timeout/);
    const ok = await c.callTool({ name: 'wait', arguments: { text: 'x', timeoutMs: 1500 } });
    expect(ok.isError).toBeFalsy();
  });

  it('element keys outside target, or a string target, show the right shape', async () => {
    const c = await connect();
    const r = await c.callTool({ name: 'wait', arguments: { text: 'x', selector: 'button' } });
    expect(textOf(r)).toMatch(/"selector".*target: \{role, name\}/);
    expect(targetSchema.safeParse('Save').error?.issues[0]?.message).toMatch(/must be an object: \{role, name\}/);
  });

  it('a missing field says so', async () => {
    const c = await connect();
    const r = await c.callTool({ name: 'wait', arguments: {} });
    expect(textOf(r)).toMatch(/required field is missing/);
  });

  it('the tools list advertises additionalProperties: false', async () => {
    const c = await connect();
    const { tools } = await c.listTools();
    expect(tools[0]!.inputSchema).toMatchObject({ additionalProperties: false });
  });

  it('every error text carries its code, once', () => {
    expect(new ExtAgentError('ATTACH_REFUSED', 'a.txt: no such file').message).toContain(
      '(ATTACH_REFUSED: a.txt: no such file)',
    );
    expect(new ExtAgentError('REF_STALE', 'REF_STALE: e6 removed').message).toContain('(REF_STALE: e6 removed)');
    expect(new ExtAgentError('INVALID_URL').message).toContain('(INVALID_URL)');
  });
});
