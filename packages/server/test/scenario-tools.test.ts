import { describe, it, expect } from 'vitest';

import { runSteps } from '../src/mcp/scenario-tools.js';
import type { ToolCtx } from '../src/mcp/tools.js';

function fakeCtx(failOn?: string): { ctx: ToolCtx; sent: string[] } {
  const sent: string[] = [];
  const ctx: ToolCtx = {
    send: async (action) => {
      sent.push(action);
      if (action === failOn) throw new Error('ELEMENT_NOT_FOUND: nope');
      return { result: action === 'eval_js' ? { value: '42' } : { done: action } };
    },
  };
  return { ctx, sent };
}

const steps = [
  { action: 'navigate' as const, params: { url: 'https://a.example' } },
  { action: 'click' as const, params: { target: { name: 'Go' } } },
];

describe('runSteps (browser_scenario + saved scenarios)', () => {
  it('runs every step then the extract', async () => {
    const { ctx, sent } = fakeCtx();
    const out = JSON.parse(await runSteps(ctx, steps, { extract: '1', signal: new AbortController().signal }));
    expect(sent).toEqual(['navigate', 'click', 'eval_js']);
    expect(out).toMatchObject({ status: 'ok', extracted: '42' });
  });

  it('stops at the failed step, skips the extract and says so', async () => {
    const { ctx, sent } = fakeCtx('navigate');
    const out = JSON.parse(await runSteps(ctx, steps, { extract: '1', signal: new AbortController().signal }));
    expect(sent).toEqual(['navigate']);
    expect(out.status).toMatch(/^stopped at step 1\/2/);
    expect(out.extracted).toBeNull();
  });

  it('does not start steps after an abort', async () => {
    const { ctx, sent } = fakeCtx();
    const ac = new AbortController();
    ac.abort();
    await runSteps(ctx, steps, { signal: ac.signal });
    expect(sent).toEqual([]);
  });
});
