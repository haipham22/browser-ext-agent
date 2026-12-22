import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it } from 'vitest';

import { ExtAgentError } from '@haipham22/browser-ext-agent-shared';
import { registerTools } from '../src/mcp/tools.js';

type Sent = { action: string; params?: Record<string, unknown> };

async function connect(snapshot: () => unknown) {
  const sent: Sent[] = [];
  const server = new McpServer({ name: 't', version: '0' });
  registerTools(server, {
    send: (action, params) => {
      sent.push({ action, params });
      return Promise.resolve({ result: action === 'snapshot' ? snapshot() : { tabId: 4 } });
    },
    attachDirs: () => [],
    attachInbox: () => '/tmp/x',
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'c', version: '0' });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    return { isError: r.isError === true, text: r.content[0]!.text };
  };
  return { call, sent };
}

describe('browser_snapshot offset', () => {
  it('pages the full scope, whether or not it is named', async () => {
    const { call, sent } = await connect(() => ({ outline: '- a', total: 30, nextOffset: null }));
    expect((await call('browser_snapshot', { offset: 20 })).text).toContain('(entries 21-30 of 30 — end)');
    expect(sent[0]!.params).toMatchObject({ offset: 20, scope: 'full' });
  });

  it.each([{ scope: 'viewport' }, { ref: 'e1' }, { target: { role: 'main' } }])(
    'is refused with %j, which it cannot page',
    async (extra) => {
      const { call, sent } = await connect(() => ({}));
      const r = await call('browser_snapshot', { offset: 20, ...extra });
      expect(r).toMatchObject({ isError: true, text: expect.stringContaining('INVALID_PARAMS') as unknown });
      expect(sent).toEqual([]);
    },
  );
});

describe('snapshot appended to an action', () => {
  it('says the page is empty', async () => {
    const { call } = await connect(() => ({ outline: '', total: 0 }));
    expect((await call('browser_navigate', { url: 'https://a.example' })).text).toContain('(empty page');
  });

  it('says why it is missing; the action still succeeded', async () => {
    const { call } = await connect(() => {
      throw new ExtAgentError('TAB_NOT_FOUND', 'gone');
    });
    const r = await call('browser_navigate', { url: 'https://a.example' });
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/not available: .*TAB_NOT_FOUND: gone/);
  });
});
