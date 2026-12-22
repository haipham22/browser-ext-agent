import { describe, it, expect } from 'vitest';

import { ExtAgentError, lastConfirmedStep, type RunRecord } from '@haipham22/browser-ext-agent-shared';
import { createRunJournal, MAX_RUNS } from '../src/background/run-journal.js';

function setup() {
  let data: RunRecord[] = [];
  const j = createRunJournal({
    load: () => Promise.resolve(structuredClone(data)),
    save: (all) => {
      data = structuredClone(all);
      return Promise.resolve();
    },
    now: () => 7,
  });
  return { j, data: () => data };
}

const codeOf = async (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => 'OK',
    (e) => (e instanceof ExtAgentError ? e.code : 'OTHER'),
  );

describe('run journal (R9)', () => {
  it('records intent before and result after each step', async () => {
    const { j, data } = setup();
    await j.begin('r1', 'search', ['navigate', 'click', 'type']);
    await j.intent({ runId: 'r1', step: 0 });
    expect(data()[0]!.steps[0]!.state).toBe('intent');
    await j.result({ runId: 'r1', step: 0 }, true);
    await j.intent({ runId: 'r1', step: 1 });
    await j.result({ runId: 'r1', step: 1 }, false, 'ELEMENT_NOT_FOUND');
    const r = await j.end('r1', 'stopped', 'step 2 failed');
    expect(r).toMatchObject({ state: 'stopped', reason: 'step 2 failed', endedAt: 7 });
    expect(r.steps.map((s) => s.state)).toEqual(['ok', 'failed', 'pending']);
    expect(r.steps[1]!.error).toBe('ELEMENT_NOT_FOUND');
    expect(lastConfirmedStep(r.steps)).toBe(1);
  });

  it('R36: a step cut off mid-flight stays "intent" (outcome unknown), not "failed"', async () => {
    const { j } = setup();
    await j.begin('r2', 'x', ['navigate', 'type']);
    await j.intent({ runId: 'r2', step: 1 });
    await j.result({ runId: 'r2', step: 1 }, false, 'COMMAND_CANCELLED: the agent aborted');
    const r = await j.end('r2', 'interrupted', 'step 2 outcome unknown');
    expect(r.steps[1]).toMatchObject({ state: 'intent', error: 'COMMAND_CANCELLED: the agent aborted' });
  });

  it('a dead worker / socket mid-step leaves the step at intent and the run interrupted', async () => {
    const { j } = setup();
    await j.begin('r1', null, ['navigate', 'click']);
    await j.intent({ runId: 'r1', step: 0 });
    await j.result({ runId: 'r1', step: 0 }, true);
    await j.intent({ runId: 'r1', step: 1 });
    expect(await j.interruptOpen('extension service worker restarted mid-run')).toBe(1);
    const [r] = await j.list();
    expect(r).toMatchObject({ state: 'interrupted', reason: 'extension service worker restarted mid-run' });
    expect(r!.steps.map((s) => s.state)).toEqual(['ok', 'intent']);
    expect(lastConfirmedStep(r!.steps)).toBe(1);
  });

  it('never runs a step of a run that is no longer running', async () => {
    const { j } = setup();
    await j.begin('r1', null, ['navigate', 'click']);
    await j.interruptOpen('connection to the server lost (disconnected)');
    expect(await codeOf(j.intent({ runId: 'r1', step: 1 }))).toBe('RUN_INTERRUPTED');
  });

  it('keeps an interruption when the runner later ends the run', async () => {
    const { j } = setup();
    await j.begin('r1', null, ['click']);
    await j.interruptOpen('lost');
    const r = await j.end('r1', 'ok');
    expect(r).toMatchObject({ state: 'interrupted', reason: 'lost' });
  });

  it('rejects unknown runs/steps and keeps only the newest runs', async () => {
    const { j } = setup();
    expect(await codeOf(j.intent({ runId: 'nope', step: 0 }))).toBe('INVALID_PARAMS');
    await j.begin('r0', null, ['click']);
    expect(await codeOf(j.intent({ runId: 'r0', step: 3 }))).toBe('INVALID_PARAMS');
    for (let i = 1; i <= MAX_RUNS + 2; i++) await j.begin(`r${i}`, null, ['click']);
    const all = await j.list();
    expect(all).toHaveLength(MAX_RUNS);
    expect(all[0]!.runId).toBe(`r${MAX_RUNS + 2}`);
    // a result for a run rotated out is dropped, not an error
    await j.result({ runId: 'r0', step: 0 }, true);
  });

  it('interleaved writes are serialized (no lost update)', async () => {
    const { j } = setup();
    await j.begin('a', null, ['click']);
    await Promise.all([j.begin('b', null, ['click']), j.intent({ runId: 'a', step: 0 })]);
    const all = await j.list();
    expect(all.map((r) => r.runId)).toEqual(['b', 'a']);
    expect(all[1]!.steps[0]!.state).toBe('intent');
  });
});
