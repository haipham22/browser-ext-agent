import { describe, expect, it } from 'vitest';

import { ExtAgentError, SCRIPT_LIMITS, type ScriptRunResult } from '@haipham22/browser-ext-agent-shared';
import { runScript } from '../src/mcp/script-runner.js';
import type { ToolCtx } from '../src/mcp/tools.js';

type Sent = { action: string; params?: Record<string, unknown>; opts?: { timeoutMs?: number } };

/** fake extension: answers script_run with `answer` (or throws it) */
function fakeCtx(answer: ScriptRunResult | Error, runJournal = true) {
  const sent: Sent[] = [];
  const ctx: ToolCtx = {
    send: (action, params, opts) => {
      sent.push({ action, params, opts });
      if (action === 'run_begin' && !runJournal)
        return Promise.reject(new ExtAgentError('EXTENSION_OUTDATED', 'no journal'));
      if (action === 'script_run') {
        if (answer instanceof Error) return Promise.reject(answer);
        return Promise.resolve({ result: answer });
      }
      return Promise.resolve({ result: {} });
    },
    attachDirs: () => [],
    attachInbox: () => '/tmp/bea-test-inbox',
  };
  return { ctx, sent };
}

const live = () => new AbortController().signal;
const run = async (ctx: ToolCtx, code: string, o: Partial<Parameters<typeof runScript>[2]> = {}) =>
  JSON.parse(await runScript(ctx, code, { signal: live(), ...o })) as {
    ok: boolean;
    runId: string;
    note?: string;
    error?: string;
  };

describe('R14 browser_script (D76: runs in the extension sandbox)', () => {
  it('sends ONE script_run with the code, tab, timeout and journal tag; formats the result', async () => {
    const { ctx, sent } = fakeCtx({ ok: true, result: { n: 3 }, calls: 3, trace: ['click ok 5ms'], logs: ['hi'] });
    const out = await run(ctx, 'return 1', { tabId: 7, timeoutMs: 5_000 });
    expect(out).toMatchObject({ ok: true, state: 'ok', result: { n: 3 }, trace: ['click ok 5ms'], logs: ['hi'] });
    const s = sent.find((x) => x.action === 'script_run')!;
    expect(s.params).toMatchObject({
      code: 'return 1',
      tabId: 7,
      timeoutMs: 5_000,
      journal: { runId: out.runId, step: 0 },
    });
    // the server waits a bit longer than the extension's own timeout, so the extension's answer (with its trace) arrives first
    expect(s.opts?.timeoutMs).toBeGreaterThan(5_000);
    expect(sent.map((x) => x.action)).toEqual(['run_begin', 'script_run', 'run_end']);
    expect(sent.at(-1)!.params).toMatchObject({ state: 'ok', reason: '3 browser calls' });
  });

  it('caps timeoutMs at the max', async () => {
    const { ctx, sent } = fakeCtx({ ok: true, calls: 0, trace: [] });
    await run(ctx, 'return 1', { timeoutMs: 10_000_000 });
    expect(sent.find((x) => x.action === 'script_run')!.params!.timeoutMs).toBe(SCRIPT_LIMITS.maxTimeoutMs);
  });

  it('a script error is "stopped"; an unknown call outcome is "interrupted" with a note', async () => {
    const stopped = await run(
      fakeCtx({ ok: false, error: 'boom', calls: 1, trace: ['click FAIL 2ms: x'] }).ctx,
      'throw 1',
    );
    expect(stopped).toMatchObject({ ok: false, state: 'stopped', error: 'boom' });
    expect(stopped.note).toBeUndefined();
    const cut = await run(
      fakeCtx({ ok: false, error: 'timeout', unknownOutcome: 'browser.click outcome unknown', calls: 1, trace: [] })
        .ctx,
      'x',
    );
    expect(cut).toMatchObject({ state: 'interrupted' });
    expect(cut.note).toMatch(/inspect/);
  });

  it('a lost answer (timeout / disconnect) is "interrupted"; an outdated extension is "stopped"', async () => {
    const f = fakeCtx(new ExtAgentError('COMMAND_TIMEOUT', 'no answer'));
    const lost = await run(f.ctx, 'x');
    expect(lost).toMatchObject({ ok: false, state: 'interrupted' });
    // the journal must not claim "0 browser calls" for a script whose answer never came (dogfood r4)
    const end = f.sent.find((s) => s.action === 'run_end')!;
    expect(String(end.params?.reason)).toMatch(/^browser calls unknown/);
    const old = await run(fakeCtx(new ExtAgentError('EXTENSION_OUTDATED', 'script_run unknown')).ctx, 'x');
    expect(old).toMatchObject({ ok: false, state: 'stopped' });
    expect(old.error).toMatch(/EXTENSION_OUTDATED|script_run/);
  });

  it('an aborted call never sends the script', async () => {
    const { ctx, sent } = fakeCtx({ ok: true, calls: 0, trace: [] });
    const ac = new AbortController();
    ac.abort();
    const out = await run(ctx, 'return 1', { signal: ac.signal });
    expect(out.ok).toBe(false);
    expect(sent.some((x) => x.action === 'script_run')).toBe(false);
  });

  it('without a journal (pre-R9 extension) the script still runs', async () => {
    const out = await run(fakeCtx({ ok: true, result: 1, calls: 0, trace: [] }, false).ctx, 'return 1');
    expect(out).toMatchObject({ ok: true, runId: 'not journaled (the extension has no run journal for this call)' });
  });
});
