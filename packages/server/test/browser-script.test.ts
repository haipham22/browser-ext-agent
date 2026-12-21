import { describe, expect, it } from 'vitest';

import { ExtAgentError } from '@haipham22/browser-ext-agent-shared';
import { runScript } from '../src/mcp/script-runner.js';
import type { ToolCtx } from '../src/mcp/tools.js';

function fakeCtx(fail?: (action: string, params?: Record<string, unknown>) => Error | null) {
  const sent: Array<{ action: string; params?: Record<string, unknown> }> = [];
  const ctx: ToolCtx = {
    send: async (action, params) => {
      sent.push({ action, params });
      const err = fail?.(action, params);
      if (err) throw err;
      if (action === 'eval_js') return { result: { value: `v:${String(params?.expression)}` } };
      if (action === 'snapshot') return { result: { outline: '- [ref=e1] button "Next"' } };
      return { result: { done: action } };
    },
    attachDirs: () => [],
    attachInbox: async () => '/tmp/bea-test-inbox',
  };
  return { ctx, sent };
}

const live = () => new AbortController().signal;
const run = async (ctx: ToolCtx, code: string, o: Partial<Parameters<typeof runScript>[2]> = {}) =>
  JSON.parse(await runScript(ctx, code, { signal: live(), ...o }));

describe('R14 browser_script', () => {
  it('loops with await, returns the value, traces calls and journals one run', async () => {
    const { ctx, sent } = fakeCtx();
    const out = await run(
      ctx,
      `const seen = [];
       for (let i = 0; i < 3; i++) {
         await browser.click({ target: { role: 'button', name: 'Next' } });
         seen.push(await browser.eval('page' + i));
       }
       log('done', seen.length);
       return { seen, outline: await browser.snapshot() };`,
      { tabId: 7 },
    );
    expect(out).toMatchObject({ ok: true, state: 'ok', result: { seen: ['v:page0', 'v:page1', 'v:page2'], outline: '- [ref=e1] button "Next"' }, logs: ['done 3'] });
    expect(out.trace.map((t: string) => t.split(' ')[0])).toEqual(['click', 'eval', 'click', 'eval', 'click', 'eval', 'snapshot']);
    expect(sent[0]).toMatchObject({ action: 'run_begin', params: { name: 'browser_script', actions: ['script'] } });
    expect(sent[1]!.params).toMatchObject({ tabId: 7 });
    expect(sent.at(-1)).toMatchObject({ action: 'run_end', params: { state: 'ok' } });
  });

  it('has no require / process / eval-from-string in the context', async () => {
    const { ctx } = fakeCtx();
    const out = await run(ctx, `return [typeof require, typeof process, typeof fetch, typeof globalThis.browser];`);
    expect(out.result).toEqual(['undefined', 'undefined', 'undefined', 'object']);
    const ev = await run(ctx, `return eval('1+1');`);
    expect(ev).toMatchObject({ ok: false, state: 'stopped' });
    expect(ev.error).toMatch(/Code generation from strings disallowed/);
  });

  it('a failed call throws inside the script (catchable); uncaught = stopped', async () => {
    const { ctx } = fakeCtx((a) => (a === 'click' ? new ExtAgentError('ELEMENT_NOT_FOUND', 'nope') : null));
    const caught = await run(ctx, `try { await browser.click({ ref: 'e9' }); } catch (e) { return 'branch: ' + e.message; }`);
    expect(caught.result).toMatch(/^branch: .*nope/);
    const uncaught = await run(ctx, `await browser.click({ ref: 'e9' });`);
    expect(uncaught).toMatchObject({ ok: false, state: 'stopped' });
    expect(uncaught.trace[0]).toMatch(/^click FAIL \d+ms: .*nope/);
  });

  it('timeout: state interrupted, later browser calls are refused', async () => {
    const { ctx, sent } = fakeCtx();
    const out = await run(ctx, `await browser.sleep(200); await browser.click({ ref: 'e1' });`, { timeoutMs: 50 });
    expect(out).toMatchObject({ ok: false, state: 'interrupted' });
    await new Promise((r) => setTimeout(r, 250));
    expect(sent.some((s) => s.action === 'click')).toBe(false);
  });

  it('abort stops the run; a busy loop is cut by the vm timeout', async () => {
    const { ctx } = fakeCtx();
    const ac = new AbortController();
    const p = run(ctx, `await browser.sleep(5000);`, { signal: ac.signal });
    ac.abort();
    expect(await p).toMatchObject({ ok: false, state: 'interrupted', error: expect.stringMatching(/aborted/) });
    // D74: the child process is killed at the run's timeout, a busy loop included
    const busy = await run(ctx, `while (true) {}`, { timeoutMs: 1000 });
    expect(busy).toMatchObject({ ok: false, state: 'interrupted', error: expect.stringMatching(/still running after 1000ms/) });
  });

  it('D73: no route back to the host realm (breaker escapes)', async () => {
    const { ctx } = fakeCtx((a) => (a === 'click' ? new ExtAgentError('ELEMENT_NOT_FOUND', 'nope') : null));
    for (const code of [
      "return this.constructor.constructor('return process')().pid",
      "return browser.click.constructor('return process')().pid",
      "return log.constructor('return process')().pid",
      "return Object.getPrototypeOf(browser.click).constructor('return process')().pid",
      "const p = browser.tabs(); return p.constructor.constructor('return process')().pid",
      "try { await browser.click({}); } catch (e) { return e.constructor.constructor('return process')().pid }",
    ]) {
      const out = await run(ctx, code);
      expect(out.ok, code).toBe(false);
      expect(out.error, code).toMatch(/Code generation from strings disallowed/);
    }
  });

  it('D73: an un-awaited call does not crash, value traps cannot hang the server', async () => {
    const { ctx } = fakeCtx();
    expect(await run(ctx, 'browser.tabs(); return 1')).toMatchObject({ ok: true, result: 1 });
    // a trap hangs only the child, which dies at the run's timeout — the server thread never runs it
    const t = Date.now();
    const j = await run(ctx, 'return { toJSON() { while (true) {} } }', { timeoutMs: 1000 });
    const s = await run(ctx, 'throw { toString() { while (true) {} }, get message() { while (true) {} } }', { timeoutMs: 1000 });
    expect(Date.now() - t).toBeLessThan(4000);
    expect(j.ok).toBe(false);
    expect(s.ok).toBe(false);
  });

  it('D74: the child process cannot read files, run commands, import modules or see the env', async () => {
    const { ctx } = fakeCtx();
    for (const code of [
      "return process.getBuiltinModule('fs').readFileSync('/etc/hosts', 'utf8')",
      "return require('child_process').execSync('id').toString()",
      "return (await import('node:fs')).readFileSync('/etc/hosts', 'utf8')",
      "return (await import('node:net')).connect(9, '127.0.0.1')",
      "return fetch('http://127.0.0.1:9/')",
      "return globalThis.constructor.constructor('return process')().env",
    ]) {
      const out = await run(ctx, code);
      expect(out.ok, code).toBe(false);
    }
    const env = await run(ctx, 'return typeof process === "undefined" ? "no process" : Object.keys(process.env)');
    expect(env.result).toBe('no process');
  });
});
