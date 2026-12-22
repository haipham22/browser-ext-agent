import { describe, it, expect } from 'vitest';

import {
  ACTION_PARAM_KEYS,
  ExtAgentError,
  SCENARIO_STEP_ACTIONS,
  SCRIPT_METHODS,
} from '@haipham22/browser-ext-agent-shared';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerTools } from '../src/mcp/tools.js';
import { runSteps } from '../src/mcp/scenario-tools.js';
import type { ToolCtx } from '../src/mcp/tools.js';

interface Sent {
  action: string;
  params?: Record<string, unknown>;
  run?: { runId: string; step: number };
}

function fakeCtx(opts: { failOn?: string; err?: Error; noJournal?: boolean } = {}): { ctx: ToolCtx; sent: Sent[] } {
  const sent: Sent[] = [];
  const ctx: ToolCtx = {
    send: (action, params, o) => {
      sent.push({ action, params, run: o?.run });
      if (opts.noJournal && action === 'run_begin')
        return Promise.reject(new ExtAgentError('EXTENSION_OUTDATED', 'no run_begin'));
      if (action === opts.failOn) return Promise.reject(opts.err ?? new Error('ELEMENT_NOT_FOUND: nope'));
      return Promise.resolve({ result: action === 'eval_js' ? { value: '42' } : { done: action } });
    },
    attachDirs: () => [],
    attachInbox: () => '/tmp/bea-test-inbox',
  };
  return { ctx, sent };
}

const steps = [
  { action: 'navigate' as const, params: { url: 'https://a.example' } },
  { action: 'click' as const, params: { target: { name: 'Go' } } },
];
const live = () => new AbortController().signal;
const run = async (...args: Parameters<typeof runSteps>) =>
  JSON.parse(await runSteps(...args)) as { status: string; state: string; runId: string };

describe('runSteps (browser_scenario + saved scenarios)', () => {
  it('journals the run: begin, each step tagged, end ok, then the extract', async () => {
    const { ctx, sent } = fakeCtx();
    const out = await run(ctx, steps, { name: 'go', extract: '1', signal: live() });
    expect(sent.map((s) => s.action)).toEqual(['run_begin', 'navigate', 'click', 'eval_js', 'run_end']);
    const runId = sent[0]!.params!.runId as string;
    expect(sent[0]!.params).toMatchObject({ name: 'go', actions: ['navigate', 'click'] });
    expect(sent[1]!.run).toEqual({ runId, step: 0 });
    expect(sent[2]!.run).toEqual({ runId, step: 1 });
    expect(sent[3]!.run).toBeUndefined(); // extract is not a step
    expect(sent[4]!.params).toMatchObject({ runId, state: 'ok' });
    expect(out).toMatchObject({ status: 'ok', state: 'ok', lastConfirmedStep: 2, runId, extracted: '42' });
  });

  it('later steps and the extract stay on the tab the run opened', async () => {
    const { ctx, sent } = fakeCtx();
    const send = ctx.send;
    ctx.send = async (action, params, o) => {
      const r = await send(action, params, o);
      return action === 'navigate' ? { result: { tabId: 7 } } : r;
    };
    await runSteps(ctx, [...steps, steps[0]!], { extract: '1', signal: live() });
    expect(sent.map((s) => [s.action, s.params?.tabId])).toEqual([
      ['run_begin', undefined],
      ['navigate', undefined],
      ['click', 7],
      ['navigate', undefined],
      ['eval_js', 7],
      ['run_end', undefined],
    ]);
  });

  it('with stopOnError:false says that the other steps ran', async () => {
    const { ctx } = fakeCtx({ failOn: 'navigate' });
    const out = await run(ctx, steps, { stopOnError: false, signal: live() });
    expect(out.status).toMatch(/^ran all 2 steps, failed: step 1 — the other steps DID run/);
  });

  it('stops at the failed step, skips the extract and says so', async () => {
    const { ctx, sent } = fakeCtx({ failOn: 'navigate' });
    const out = await run(ctx, steps, { extract: '1', signal: live() });
    expect(sent.map((s) => s.action)).toEqual(['run_begin', 'navigate', 'run_end']);
    expect(out.status).toMatch(/^stopped at step 1\/2/);
    expect(out).toMatchObject({ state: 'stopped', lastConfirmedStep: 0, extracted: null });
  });

  it('an unknown-outcome error (connection lost) = interrupted, last confirmed step reported, nothing replayed', async () => {
    const { ctx, sent } = fakeCtx({ failOn: 'click', err: new ExtAgentError('EXTENSION_NOT_CONNECTED') });
    const out = await run(ctx, steps, { extract: '1', stopOnError: false, signal: live() });
    expect(sent.map((s) => s.action)).toEqual(['run_begin', 'navigate', 'click', 'run_end']);
    expect(out).toMatchObject({ state: 'interrupted', lastConfirmedStep: 1, extracted: null });
    expect(out.status).toMatch(
      /^interrupted — last confirmed step 1\/2; step 2 outcome unknown: EXTENSION_NOT_CONNECTED/,
    );
    expect(sent[3]!.params).toMatchObject({ state: 'interrupted' });
  });

  it('reads the code of a proxied "CODE: detail" error (timeout = interrupted)', async () => {
    const { ctx } = fakeCtx({ failOn: 'navigate', err: new Error('COMMAND_TIMEOUT: peer request timed out') });
    const out = await run(ctx, steps, { signal: live() });
    expect(out).toMatchObject({ state: 'interrupted', lastConfirmedStep: 0 });
  });

  it('runs without checkpoints on an extension that predates the journal', async () => {
    const { ctx, sent } = fakeCtx({ noJournal: true });
    const out = await run(ctx, steps, { signal: live() });
    expect(sent.map((s) => s.action)).toEqual(['run_begin', 'navigate', 'click']);
    expect(sent[1]!.run).toBeUndefined();
    expect(out).toMatchObject({ state: 'ok', runId: expect.stringMatching(/not journaled/) as unknown });
  });

  it('does not start steps after an abort and marks the run interrupted', async () => {
    const { ctx, sent } = fakeCtx();
    const ac = new AbortController();
    ac.abort();
    const out = await run(ctx, steps, { signal: ac.signal });
    expect(sent.map((s) => s.action)).toEqual(['run_begin', 'run_end']);
    expect(out).toMatchObject({ state: 'interrupted', lastConfirmedStep: 0 });
  });
});

describe('R47 unknown step / script params', () => {
  it('refuses a typo in any step before anything runs', async () => {
    const { ctx, sent } = fakeCtx();
    const bad = [...steps, { action: 'scroll' as const, params: { direction: 'down', amuont: 3 } }];
    await expect(runSteps(ctx, bad, { signal: live() })).rejects.toThrow('step 3: unknown param "amuont" for scroll');
    expect(sent).toHaveLength(0);
  });

  it('dogfood r4: a step missing a required param is refused before anything runs', async () => {
    const { ctx, sent } = fakeCtx();
    const bad = [...steps, { action: 'type' as const, params: { target: { role: 'textbox', name: 'Name' } } }];
    await expect(runSteps(ctx, bad, { signal: live() })).rejects.toThrow('step 3: type needs "text"');
    expect(sent).toHaveLength(0);
  });

  it('ACTION_PARAM_KEYS match the browser_* tool schemas', () => {
    const shapes: Record<string, string[]> = {};
    const fake = {
      registerTool: (n: string, c: { inputSchema?: { shape?: object } }) =>
        (shapes[n] = Object.keys(c.inputSchema?.shape ?? {})),
    } as unknown as McpServer;
    registerTools(fake, { send: () => Promise.resolve({}), attachDirs: () => [], attachInbox: () => '/x' });
    const tool: Record<string, string> = { eval_js: 'browser_eval', frame_list: 'browser_frames' };
    const actions = new Set<string>([...SCENARIO_STEP_ACTIONS, ...Object.values(SCRIPT_METHODS)]);
    for (const a of actions) {
      const keys = shapes[tool[a] ?? `browser_${a}`];
      expect(keys, a).toBeDefined();
      // urlPart = CDP fallback only; frameId on eval_js is accepted so R35 can refuse it with its own message
      const want = keys!.filter((k) => k !== 'urlPart');
      if (a === 'eval_js') want.push('frameId');
      expect([...ACTION_PARAM_KEYS[a]!].sort(), a).toEqual(want.sort());
    }
  });
});
