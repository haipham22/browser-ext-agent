import { describe, expect, it, vi } from 'vitest';

import type { Command } from '@haipham22/browser-ext-agent-shared';
import { type LocalResponse, createScriptHost } from '../src/background/script-host.js';
import type { ToOffscreen } from '../sandbox/messages.js';
import { WORKER_SOURCE } from '../sandbox/worker-runtime.js';

// node:vm runs the Worker source in an isolated realm (tests only; the extension has no Node types)
type Vm = { createContext(o: object): object; runInContext(code: string, ctx: object): unknown };
const vm = (await import(/* @vite-ignore */ ['node', 'vm'].join(':'))) as Vm;

/** Host with fake offscreen: `worker` gets every start/reply the host sends; `emit` plays the Worker. */
function setup(
  exec: (cmd: Command) => Promise<LocalResponse> = (c) => Promise.resolve({ ok: true, result: { did: c.action } }),
) {
  const sent: ToOffscreen[] = [];
  const executed: Command[] = [];
  const cancelled: string[] = [];
  let docOpen = false;
  const host = createScriptHost({
    exec: async (c) => {
      executed.push(c);
      return exec(c);
    },
    cancel: (id) => cancelled.push(id),
    send: (m) => {
      sent.push(m);
      return Promise.resolve();
    },
    openDoc: () => {
      docOpen = true;
      return Promise.resolve();
    },
    closeDoc: () => {
      docOpen = false;
      return Promise.resolve();
    },
  });
  const started = () => sent.find((m) => m.type === 'start');
  const replies = () => sent.filter((m) => m.type === 'reply').map((m) => (m as { msg: Record<string, unknown> }).msg);
  return { host, sent, executed, cancelled, started, replies, isOpen: () => docOpen };
}

const cmd = (params: Record<string, unknown>, id = 'S1'): Command => ({ id, action: 'script_run', params });
const live = () => new AbortController().signal;
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('R14 browser_script host (D76)', () => {
  it('runs each call as one local command with the script session, tab and journal tag', async () => {
    const t = setup();
    const p = t.host.run(cmd({ code: 'x', tabId: 7, session: 'sess-a', journal: { runId: 'r1', step: 0 } }), live());
    await tick();
    expect(t.isOpen()).toBe(true);
    expect(t.started()).toMatchObject({ scriptId: 'S1', start: { code: 'x', sleepCap: 60_000 } });
    // a forged session in the params is replaced by the script's own
    t.host.onEvent('S1', {
      type: 'call',
      id: 1,
      name: 'click',
      params: JSON.stringify({ target: { text: 'Go' }, session: 'other' }),
    });
    await tick();
    expect(t.executed[0]).toMatchObject({
      id: 'S1#1',
      action: 'click',
      params: { target: { text: 'Go' }, tabId: 7, session: 'sess-a' },
      run: { runId: 'r1', step: 0 },
    });
    expect(t.replies()[0]).toMatchObject({ type: 'reply', id: 1, ok: true, value: JSON.stringify({ did: 'click' }) });
    t.host.onEvent('S1', { type: 'log', line: 'hello' });
    t.host.onEvent('S1', { type: 'done', ok: true, result: JSON.stringify({ n: 1 }) });
    const r = await p;
    expect(r).toMatchObject({ ok: true, result: { n: 1 }, calls: 1, logs: ['hello'] });
    expect(r.trace[0]).toMatch(/^click ok \d+ms$/);
    expect(t.sent.at(-1)).toMatchObject({ type: 'stop', scriptId: 'S1' });
    expect(t.isOpen()).toBe(false);
  });

  it('refuses names outside SCRIPT_METHODS and malformed params without running anything', async () => {
    const t = setup();
    const p = t.host.run(cmd({ code: 'x' }), live());
    await tick();
    t.host.onEvent('S1', { type: 'call', id: 1, name: 'scenario_delete', params: '{}' });
    t.host.onEvent('S1', { type: 'call', id: 2, name: 'click', params: 'not json' });
    t.host.onEvent('S1', { type: 'call', id: 3, name: 'click', params: '[1]' });
    t.host.onEvent('S1', { type: 'call', id: 4, name: 'constructor', params: '{}' });
    t.host.onEvent('S1', { type: 'call', id: 5, name: 'scroll', params: '{"direction":"down","amuont":3}' });
    await tick();
    expect(t.executed).toHaveLength(0);
    expect(t.replies().map((r) => r.ok)).toEqual([false, false, false, false, false]);
    // R47: a typo is named, not ignored
    expect(String(t.replies()[4]!.error)).toContain('browser.scroll: unknown param "amuont" for scroll');
    t.host.onEvent('S1', { type: 'done', ok: true, result: 'null' });
    await p;
  });

  it('a failed call is traced; an unknown-outcome code marks the run', async () => {
    const t = setup(() => Promise.resolve({ ok: false, error: { code: 'COMMAND_TIMEOUT', message: 'no answer' } }));
    const p = t.host.run(cmd({ code: 'x' }), live());
    await tick();
    t.host.onEvent('S1', { type: 'call', id: 1, name: 'click', params: '{}' });
    await tick();
    expect(t.replies()[0]).toMatchObject({ ok: false, error: 'COMMAND_TIMEOUT: no answer' });
    t.host.onEvent('S1', { type: 'done', ok: false, error: 'COMMAND_TIMEOUT: no answer' });
    const r = await p;
    expect(r).toMatchObject({ ok: false, unknownOutcome: 'browser.click outcome unknown: COMMAND_TIMEOUT' });
    expect(r.trace[0]).toMatch(/^click FAIL \d+ms: COMMAND_TIMEOUT/);
  });

  it('timeout stops the Worker, cancels calls in flight and refuses later ones', async () => {
    vi.useFakeTimers();
    try {
      let release: (r: LocalResponse) => void = () => {};
      const t = setup(() => new Promise((r) => (release = r)));
      const p = t.host.run(cmd({ code: 'x', timeoutMs: 1_000 }), live());
      await vi.advanceTimersByTimeAsync(0);
      t.host.onEvent('S1', { type: 'call', id: 1, name: 'waitFor', params: '{}' });
      await vi.advanceTimersByTimeAsync(1_000);
      const r = await p;
      expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/^COMMAND_TIMEOUT/) as unknown });
      expect(r.unknownOutcome).toBeTruthy();
      expect(t.cancelled).toEqual(['S1#1']);
      expect(r.trace.at(-1)).toMatch(/cancelled in the browser/);
      expect(t.sent.at(-1)).toMatchObject({ type: 'stop' });
      release({ ok: true });
      // a call arriving after the stop is refused (the run is gone)
      t.host.onEvent('S1', { type: 'call', id: 2, name: 'click', params: '{}' });
      await vi.advanceTimersByTimeAsync(0);
      expect(t.executed).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('abort stops the run as cancelled', async () => {
    const t = setup();
    const ac = new AbortController();
    const p = t.host.run(cmd({ code: 'x' }), ac.signal);
    await tick();
    ac.abort();
    expect(await p).toMatchObject({ ok: false, error: expect.stringMatching(/^COMMAND_CANCELLED/) as unknown });
  });

  it('R44: a switch-off ends every running script with the calls it finished', async () => {
    const t = setup();
    const p = t.host.run(cmd({ code: 'x' }), live());
    await tick();
    t.host.onEvent('S1', { type: 'call', id: 1, name: 'click', params: '{"target":{"text":"Go"}}' });
    await tick();
    await tick();
    t.host.stopAll('EXTENSION_NOT_ENABLED: switched off');
    expect(await p).toMatchObject({
      ok: false,
      error: 'EXTENSION_NOT_ENABLED: switched off',
      calls: 1,
      trace: [expect.stringMatching(/^click ok/) as unknown],
    });
  });

  it('rejects missing or oversized code before opening anything', async () => {
    const t = setup();
    await expect(t.host.run(cmd({}), live())).rejects.toThrow(/needs code/);
    await expect(t.host.run(cmd({ code: 'x'.repeat(50_001) }), live())).rejects.toThrow(/longer than/);
    expect(t.isOpen()).toBe(false);
  });
});

/** WORKER_SOURCE in a vm with a fake Worker global scope: what it posts and how it answers. */
function fakeWorker() {
  const posted: Array<Record<string, unknown>> = [];
  const listeners: Record<string, Array<(e: unknown) => void>> = {};
  const self: Record<string, unknown> = {
    postMessage: (m: Record<string, unknown>) => posted.push(m),
    addEventListener: (t: string, f: (e: unknown) => void) => (listeners[t] ??= []).push(f),
    fetch: () => 'net',
  };
  const context = vm.createContext({ self, setTimeout, JSON, Object, Promise, Map, Set, String, Number, Math, Error });
  vm.runInContext(WORKER_SOURCE, context);
  const deliver = (data: unknown) => listeners.message?.forEach((f) => f({ data }));
  return { posted, deliver, self };
}

describe('R14 worker runtime (D76)', () => {
  it('runs the code, proxies browser calls and packs the result', async () => {
    const w = fakeWorker();
    w.deliver({
      type: 'start',
      code: 'const n = await browser.click({ ref: "e1" }); log("got", n); return { n, f: typeof fetch };',
      methods: ['click'],
      sleepCap: 1000,
      max: 20000,
    });
    await tick();
    const call = w.posted.find((m) => m.type === 'call')!;
    expect(call).toMatchObject({ name: 'click', params: JSON.stringify({ ref: 'e1' }) });
    w.deliver({ type: 'reply', id: call.id, ok: true, value: JSON.stringify(5) });
    await tick();
    await tick();
    expect(w.posted.find((m) => m.type === 'log')).toMatchObject({ line: 'got 5' });
    const done = w.posted.find((m) => m.type === 'done')!;
    expect(done.ok).toBe(true);
    // network globals are removed before the code runs (the sandbox CSP blocks them anyway)
    expect(JSON.parse(String(done.result))).toEqual({ n: 5, f: 'undefined' });
  });

  it('a syntax error or a throw ends the run with ok:false; only the first start counts', async () => {
    const w = fakeWorker();
    w.deliver({ type: 'start', code: 'return (', methods: [], sleepCap: 0, max: 100 });
    w.deliver({ type: 'start', code: 'return 1', methods: [], sleepCap: 0, max: 100 });
    await tick();
    const done = w.posted.filter((m) => m.type === 'done');
    expect(done).toHaveLength(1);
    expect(done[0]!.ok).toBe(false);
  });

  it('cuts a large result', async () => {
    const w = fakeWorker();
    w.deliver({ type: 'start', code: 'return "x".repeat(500)', methods: [], sleepCap: 0, max: 100 });
    await tick();
    await tick();
    expect(JSON.parse(String(w.posted.find((m) => m.type === 'done')!.result))).toMatch(/cut at 100 chars/);
  });
});
