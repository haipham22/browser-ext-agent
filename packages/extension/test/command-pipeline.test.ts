import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Command } from '@haipham22/browser-ext-agent-shared';

import type { createCommandPipeline as Create } from '../src/background/command-pipeline.js';

type Params = Record<string, unknown>;

const event = () => ({ addListener: () => {}, removeListener: () => {} });
const session: Params = {};
const area = (data: Params) => ({
  setAccessLevel: async () => {},
  get: (key: string) => Promise.resolve(key in data ? { [key]: data[key] } : {}),
  set: (values: Params) => Promise.resolve(void Object.assign(data, values)),
});

let createCommandPipeline: typeof Create;
let createCommandQueue: typeof import('../src/background/command-queue.js').createCommandQueue;
let PageError: typeof import('../src/background/sw-state.js').PageError;

beforeAll(async () => {
  vi.stubGlobal('chrome', {
    storage: { local: area({}), session: area(session), onChanged: event() },
    runtime: { id: 'ext', onMessage: event() },
    tabs: {
      get: (id: number) => Promise.resolve({ id }),
      onRemoved: event(),
      onUpdated: event(),
      onCreated: event(),
      onActivated: event(),
    },
    windows: { onFocusChanged: event() },
    webNavigation: { onCommitted: event(), onCompleted: event() },
    debugger: { onEvent: event(), onDetach: event() },
  });
  ({ createCommandPipeline } = await import('../src/background/command-pipeline.js'));
  ({ createCommandQueue } = await import('../src/background/command-queue.js'));
  ({ PageError } = await import('../src/background/sw-state.js'));
});

function setup(route: (cmd: Command) => Promise<unknown> = () => Promise.resolve({ done: true })) {
  const sent: Array<{ id: string; ok: boolean; result?: unknown; error?: { code: string; message: string } }> = [];
  const log: Array<[string, unknown]> = [];
  const journal: unknown[][] = [];
  const routed: Command[] = [];
  let stopReason = '';
  let finishScript: ((v: unknown) => void) | null = null;
  const queue = createCommandQueue();
  const pipeline = createCommandPipeline({
    queue,
    activity: {
      start: (cmd) => (log.push(['start', cmd.action]), 'row1'),
      finish: (_id, outcome) => void log.push(['finish', outcome]),
      note: () => {},
      clear: () => {},
      flush: async () => {},
    },
    runs: {
      intent: (tag) => Promise.resolve(void journal.push(['intent', tag])),
      result: (...a) => Promise.resolve(void journal.push(['result', ...a])),
    },
    route: (cmd) => (routed.push(cmd), route(cmd)),
    runScript: () => new Promise((r) => (finishScript = r)),
    stopScripts: (reason) => {
      stopReason = reason;
      finishScript?.({ ok: false, error: reason });
    },
    send: (frame) => void sent.push(JSON.parse(frame) as (typeof sent)[number]),
  });
  return {
    pipeline,
    queue,
    sent,
    log,
    journal,
    routed,
    stop: () => stopReason,
    scriptStarted: () => finishScript !== null,
  };
}

const msg = (c: Partial<Command>) => JSON.stringify({ id: 'c1', params: { tabId: 3 }, ...c });

beforeEach(() => {
  for (const k of Object.keys(session)) delete session[k];
});

describe('command pipeline', () => {
  it('a value typed into a secret field stays out of the log when a later answer or error repeats it', async () => {
    const t = setup((cmd) => {
      if (cmd.action === 'type') return Promise.resolve({ typed: 'e1', sensitive: true });
      return cmd.params?.fail ? Promise.reject(new Error('got Hunter2!')) : Promise.resolve({ value: 'Hunter2!' });
    });
    const send = (action: Command['action'], params: Params) =>
      t.pipeline.handleServerMessage(msg({ action, params: { tabId: 3, ...params } }));
    await send('type', { ref: 'e1', text: 'Hunter2!' });
    await send('eval_js', { expression: 'p.value' });
    await send('eval_js', { expression: 'p.value', fail: true });
    expect(JSON.stringify(t.log)).not.toContain('Hunter2');
    // the agent itself still gets the answer (README: browser_eval is unmasked)
    expect(t.sent[1]).toMatchObject({ result: { value: 'Hunter2!' } });
  });

  it('a tab closed mid-command is named, not shown as an internal error; a chrome:// page as not accessible', async () => {
    const closed = setup(() => Promise.reject(new Error('Detached while handling command.')));
    Object.assign(chrome.tabs, { get: () => Promise.reject(new Error('No tab with id: 3.')) });
    await closed.pipeline.handleServerMessage(msg({ action: 'press' }));
    expect(closed.sent[0]!.error).toMatchObject({ code: 'COMMAND_CANCELLED' });
    expect(closed.sent[0]!.error!.message).toMatch(/tab 3 was closed while "press"/);
    Object.assign(chrome.tabs, { get: (id: number) => Promise.resolve({ id }) });
    const t = setup(() => Promise.reject(new Error('Cannot access a chrome:// URL')));
    await t.pipeline.handleServerMessage(msg({ action: 'press' }));
    expect(t.sent[0]!.error).toMatchObject({ code: 'PAGE_NOT_ACCESSIBLE' });
    expect(t.sent[0]!.error!.message).toMatch(/not performed/);
  });

  it('an input without a tabId is refused when the user switched tabs that very moment', async () => {
    const { front } = await import('../src/background/sw-state.js');
    Object.assign(chrome.tabs, { query: () => Promise.resolve([{ id: 3 }]) });
    const t = setup();
    front.switchedAt = Date.now();
    await t.pipeline.handleServerMessage(msg({ action: 'click', params: { ref: 'e1' } }));
    expect(t.sent[0]!.error).toMatchObject({ code: 'TAB_NOT_ACTIVE' });
    await t.pipeline.handleServerMessage(msg({ action: 'click', params: { tabId: 3, ref: 'e1' } }));
    front.switchedAt = Date.now() - 1000;
    await t.pipeline.handleServerMessage(msg({ action: 'click', params: { ref: 'e1' } }));
    expect(t.sent.slice(1).map((r) => r.ok)).toEqual([true, true]);
    front.switchedAt = 0;
  });

  it('routes a command on its tab and answers it, logged in the side panel', async () => {
    const t = setup();
    await t.pipeline.handleServerMessage(msg({ action: 'click', params: { tabId: 3, ref: 'e1' } }));
    expect(t.routed[0]).toMatchObject({ action: 'click', params: { tabId: 3, ref: 'e1' } });
    expect(t.sent).toEqual([{ id: 'c1', ok: true, result: { done: true } }]);
    expect(t.log).toEqual([
      ['start', 'click'],
      ['finish', { ok: true, result: { done: true } }],
    ]);
  });

  it('answers a failing command with its error code, never throws', async () => {
    const t = setup(() => Promise.reject(new PageError('ELEMENT_NOT_FOUND', 'ref e9')));
    await t.pipeline.handleServerMessage(msg({ action: 'click' }));
    expect(t.sent[0]).toMatchObject({ id: 'c1', ok: false, error: { code: 'ELEMENT_NOT_FOUND' } });
    expect(t.log[1]).toEqual(['finish', { ok: false, error: expect.stringContaining('ref e9') as unknown }]);
  });

  it('journals a scenario step: intent before it runs, result after — a failure records its code', async () => {
    const run = { runId: 'r1', step: 0 };
    const ok = setup();
    await ok.pipeline.handleServerMessage(msg({ action: 'snapshot', run }));
    expect(ok.journal).toEqual([
      ['intent', run],
      ['result', run, true],
    ]);
    const bad = setup(() => Promise.reject(new PageError('WAIT_TIMEOUT', 'x')));
    await bad.pipeline.handleServerMessage(msg({ action: 'snapshot', run }));
    expect(bad.journal).toEqual([
      ['intent', run],
      ['result', run, false, 'WAIT_TIMEOUT'],
    ]);
  });

  it('does not answer internal frames and never routes them', async () => {
    const t = setup();
    await t.pipeline.handleServerMessage(msg({ id: 'cancel-x', action: 'cancel', params: { id: 'x' } }));
    await t.pipeline.handleServerMessage(msg({ id: 'session-end-s', action: 'session_end', params: { session: 's' } }));
    await t.pipeline.handleServerMessage('not json');
    expect(t.sent).toEqual([]);
    expect(t.routed).toEqual([]);
  });

  it('stores a compat_status issue for the popup', async () => {
    const t = setup();
    await t.pipeline.handleServerMessage(
      msg({ id: 'compat-1', action: 'compat_status', params: { issue: 'reload the extension' } }),
    );
    expect(session).toMatchObject({ connStatus: 'outdated' });
    expect(Object.values(session)).toContain('reload the extension');
    expect(t.sent).toEqual([]);
  });

  it('a cancel frame stops the running command, which answers COMMAND_CANCELLED', async () => {
    const t = setup(() => new Promise(() => {}));
    const running = t.pipeline.handleServerMessage(msg({ id: 'slow', action: 'wait_for' }));
    await vi.waitFor(() => expect(t.routed).toHaveLength(1));
    await t.pipeline.handleServerMessage(msg({ id: 'cancel-slow', action: 'cancel', params: { id: 'slow' } }));
    await running;
    expect(t.sent[0]).toMatchObject({ id: 'slow', ok: false, error: { code: 'COMMAND_CANCELLED' } });
  });

  it('a switch-off lets a running script answer before the socket closes (R44)', async () => {
    const t = setup();
    await t.pipeline.answerScriptsBeforeClose(); // nothing running: returns at once
    expect(t.stop()).toBe('');
    const answered = t.pipeline.handleServerMessage(msg({ id: 's1', action: 'script_run', params: {} }));
    await vi.waitFor(() => expect(t.scriptStarted()).toBe(true));
    await t.pipeline.answerScriptsBeforeClose();
    await answered;
    expect(t.stop()).toMatch(/^EXTENSION_NOT_ENABLED/);
    expect(t.sent[0]).toMatchObject({ id: 's1', ok: true, result: { ok: false } });
    expect(t.log[1]).toEqual([
      'finish',
      { ok: false, error: expect.stringMatching(/^EXTENSION_NOT_ENABLED/) as unknown },
    ]);
  });
});
