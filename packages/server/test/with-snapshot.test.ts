import { describe, expect, it } from 'vitest';

import { withSnapshot, type ToolCtx } from '../src/mcp/tool-helpers.js';

function ctxRecording(): { ctx: ToolCtx; sent: Array<Record<string, unknown> | undefined> } {
  const sent: Array<Record<string, unknown> | undefined> = [];
  const ctx: ToolCtx = {
    send: (_a, p) => {
      sent.push(p);
      return Promise.resolve({ result: { outline: '- x' } });
    },
    attachDirs: () => [],
    attachInbox: () => '/tmp/x',
  };
  return { ctx, sent };
}

describe('R37 snapshot follows the tab the action reported', () => {
  it('uses result.tabId when the call had none, keeps an explicit tabId, ignores it when a tab was opened', async () => {
    const { ctx, sent } = ctxRecording();
    await withSnapshot(ctx, { frameId: undefined }, { clicked: 'e1', tabId: 7 });
    await withSnapshot(ctx, { tabId: 3 }, { clicked: 'e1', tabId: 7 });
    await withSnapshot(ctx, {}, { clicked: 'e1', tabId: 7, openedTab: 9 });
    expect(sent.map((p) => p?.tabId)).toEqual([7, 3, undefined]);
  });
});
