import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Command } from '@haipham22/browser-ext-agent-shared';

type Params = Record<string, unknown>;
type Tab = { status?: string; id: number; windowId: number; active: boolean; url: string };

const event = () => ({ addListener: () => {}, removeListener: () => {} });
const area = () => {
  const data: Params = {};
  return {
    setAccessLevel: async () => {},
    get: (key: string) => Promise.resolve(key in data ? { [key]: structuredClone(data[key]) } : {}),
    set: (values: Params) => Promise.resolve(void Object.assign(data, structuredClone(values))),
  };
};

type Updated = (id: number, change: { status: string }) => void;
const updated = new Set<Updated>();
let tabs: Tab[] = [];
let scroll = 0;
let nextId = 9;
/** the page's answer to a content-script message */
let answer: (msg: { action: string }) => unknown = () => ({ ok: true, result: {} });
const cdp: Array<{ method: string; params: Params }> = [];

const fakeChrome = {
  storage: { local: area(), session: area(), onChanged: event() },
  runtime: { id: 'ext', onMessage: event() },
  webNavigation: { onCommitted: event(), onCompleted: event(), getAllFrames: () => Promise.resolve([]) },
  tabs: {
    sendMessage: (_id: number, msg: { action: string }) => Promise.resolve(answer(msg)),
    onRemoved: event(),
    onUpdated: {
      addListener: (fn: Updated) => void updated.add(fn),
      removeListener: (fn: Updated) => void updated.delete(fn),
    },
    onCreated: event(),
    onActivated: event(),
    query: (q: { active?: boolean }) => Promise.resolve(q.active ? tabs.filter((t) => t.active) : tabs),
    get: (id: number) => {
      const tab = tabs.find((t) => t.id === id);
      if (!tab) return Promise.reject(new Error(`No tab with id: ${id}.`));
      return Promise.resolve(tab);
    },
    create: (o: { url?: string; active?: boolean }) => {
      const active = o.active !== false;
      const tab = { id: nextId++, windowId: 1, active, status: 'complete', url: o.url ?? 'chrome://newtab/' };
      tabs = [...tabs.map((t) => (active ? { ...t, active: false } : t)), tab];
      return Promise.resolve(tab);
    },
    update: (id: number) => {
      tabs = tabs.map((t) => ({ ...t, active: t.id === id }));
      return Promise.resolve(tabs.find((t) => t.id === id));
    },
    remove: (id: number) => {
      tabs = tabs.filter((t) => t.id !== id);
      return Promise.resolve();
    },
  },
  windows: { onFocusChanged: event() },
  scripting: {
    // only page-navigation's status probe uses it here
    executeScript: () => {
      if (loaded.error) return Promise.reject(new Error(loaded.error));
      return Promise.resolve([{ result: loaded.status }]);
    },
  },
  debugger: {
    onEvent: event(),
    onDetach: event(),
    attach: async () => {},
    detach: async () => {},
    sendCommand: (_tab: unknown, method: string, params: Params = {}) => {
      cdp.push({ method, params });
      if (params.type === 'mouseWheel') scroll += Number(params.deltaX) + Number(params.deltaY);
      if (params.type === 'rawKeyDown') scroll += params.key === 'PageUp' ? -600 : 600;
      if (method === 'Page.getFrameTree')
        return Promise.resolve({ frameTree: { frame: { securityOrigin: blankOrigin } } });
      if (method !== 'Runtime.evaluate') return Promise.resolve({});
      if (String(params.expression).startsWith('JSON.stringify'))
        return Promise.resolve({ result: { value: '{"w":1000,"h":500}' } });
      return Promise.resolve({
        result: { value: /^String\(scroll[XY]\)$/.test(String(params.expression)) ? String(scroll) : 'evaluated' },
      });
    },
  },
};

// what Chrome answers when the tab shows its own error page, or the HTTP status of a loaded one
let loaded: { error?: string; status?: number } = {};

/** the origin CDP reports for an about:blank tab */
let blankOrigin = '://';

let route: (action: string, params?: Params) => Promise<unknown>;

beforeAll(async () => {
  vi.stubGlobal('chrome', fakeChrome);
  const { routeCommand } = await import('../src/background/command-routes.js');
  const { swState } = await import('../src/background/sw-state.js');
  swState.secretConfig = { blockedDomains: ['bank.example'], blockedSelectors: [], sensitivePatterns: [] };
  route = (action, params = {}) => routeCommand({ id: 'c1', action, params }, new AbortController().signal);
});

beforeEach(() => {
  tabs = [
    { id: 1, windowId: 1, active: true, url: 'https://a.example/' },
    { id: 2, windowId: 1, active: false, url: 'https://b.example/' },
  ];
  scroll = 1000;
  nextId = 9;
  loaded = {};
  cdp.length = 0;
});

describe('command routes', () => {
  it('a window without an address of its own is judged by the site that opened it', async () => {
    tabs = [{ id: 1, windowId: 1, active: true, url: 'about:blank' }];
    blankOrigin = 'https://bank.example';
    for (const action of ['eval_js', 'press', 'screenshot', 'snapshot'])
      await expect(route(action, { expression: '1', key: 'Enter' })).rejects.toMatchObject({ code: 'DOMAIN_BLOCKED' });
    blankOrigin = '://';
    expect(await route('eval_js', { expression: '1' })).toEqual({ value: 'evaluated' });
  });

  it('eval gives nothing back when the page moved onto a blocked site meanwhile', async () => {
    const send = vi.spyOn(fakeChrome.debugger, 'sendCommand').mockImplementationOnce(() => {
      tabs = [{ id: 1, windowId: 1, active: true, url: 'https://bank.example/' }];
      return Promise.resolve({ result: { value: 'balance' } } as never);
    });
    await expect(route('eval_js', { expression: 'x' })).rejects.toMatchObject({ code: 'DOMAIN_BLOCKED' });
    send.mockRestore();
  });

  it('wait_for url never names the address of a blocked page', async () => {
    const waiting = route('wait_for', { state: 'url', url: 'secret-path', timeoutMs: 1000 });
    tabs = [{ id: 1, windowId: 1, active: true, url: 'https://bank.example/secret-path' }];
    const err = (await waiting.catch((e: unknown) => e)) as Error;
    expect(err).toMatchObject({ code: 'DOMAIN_BLOCKED' });
    expect(err.message).not.toContain('secret-path');
  });

  it('a tab id Chrome cannot hold is "no such tab", not a timeout', async () => {
    const { routeWithFocus } = await import('../src/background/command-routes.js');
    for (const tabId of [2_147_483_648, -1, Number.MAX_SAFE_INTEGER])
      await expect(
        routeWithFocus({ id: 'c', action: 'tab_close', params: { tabId } }, new AbortController().signal),
      ).rejects.toMatchObject({ code: 'TAB_NOT_FOUND' });
  });

  it('only web pages are opened', async () => {
    for (const url of ['chrome://settings', 'view-source:chrome://extensions', 'blob:chrome-extension://x/y'])
      await expect(route('navigate', { url })).rejects.toMatchObject({ code: 'INVALID_URL' });
  });

  it('opens, selects, lists and closes tabs', async () => {
    expect(await route('tab_new', { url: 'https://c.example/' })).toMatchObject({ id: 9, url: 'https://c.example/' });
    expect(await route('tab_select', { tabId: 2 })).toEqual({ selected: 2 });
    expect(tabs.find((t) => t.active)?.id).toBe(2);
    expect(await route('tab_list')).toHaveLength(3);
    expect(await route('tab_close', { tabId: 9 })).toEqual({ closed: 9 });
    expect(await route('tab_close')).toEqual({ closed: 2 });
    expect(tabs.map((t) => t.id)).toEqual([1]);
  });

  it.each([
    'file:///etc/hosts',
    'view-source:file:///etc/hosts',
    'data:text/html,x',
    'JavaScript:1',
    'chrome-extension://ext/popup.html',
  ])('does not open %s', async (url) => {
    await expect(route('tab_new', { url })).rejects.toMatchObject({ code: 'INVALID_URL' });
    await expect(route('navigate', { url })).rejects.toMatchObject({ code: 'INVALID_URL' });
    expect(tabs).toHaveLength(2);
  });

  it("R50: a session does not push another live session's front tab into the background", async () => {
    await route('click', { ref: 'e1', session: 'aaa' }); // session aaa claims the front tab 1
    await expect(route('tab_new', { url: 'https://c.example/', session: 'bbb' })).rejects.toMatchObject({
      code: 'TAB_OWNED',
    });
    expect(tabs.find((t) => t.active)?.id).toBe(1);
    await chrome.storage.local.set({ backgroundTabs: true });
    const r = (await route('tab_new', { url: 'https://c.example/', session: 'bbb' })) as {
      active: boolean;
      note: string;
    };
    expect(r).toMatchObject({ id: 9, active: false });
    expect(r.note).toMatch(/opened in the background/);
    expect(tabs.find((t) => t.active)?.id).toBe(1);
    await chrome.storage.local.set({ backgroundTabs: false });
    // the owner itself may still open tabs in front
    expect(await route('tab_new', { session: 'aaa' })).toMatchObject({ active: true });
  });

  it("dogfood r4: a relative URL never opens the extension's own page", async () => {
    // refused before any tab opens (the blocked-domain check sees an unparseable URL first)
    await expect(route('navigate', { url: 'popup.html' })).rejects.toThrow();
    await expect(route('tab_new', { url: 'popup.html' })).rejects.toThrow();
    expect(tabs).toHaveLength(2);
  });

  it('refuses to open a blocked domain', async () => {
    await expect(route('tab_new', { url: 'https://bank.example/' })).rejects.toMatchObject({ code: 'DOMAIN_BLOCKED' });
    expect(tabs).toHaveLength(2);
  });

  it('keeps a run in the journal from begin to end', async () => {
    await route('run_begin', { runId: 'r1', name: 'demo', actions: ['click'] });
    await route('run_end', { runId: 'r1', state: 'stopped', reason: 'why' });
    expect(JSON.stringify(await route('run_list'))).toMatch(/r1.*stopped/);
    await expect(route('run_begin', {})).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    await expect(route('run_end', { runId: 'r1', state: 'done' })).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  });

  it('reaches the scenario store', async () => {
    expect(JSON.stringify(await route('scenario_list'))).not.toContain('demo');
    await expect(route('scenario_get', { name: 'missing' })).rejects.toThrow();
    await expect(route('scenario_delete', { name: 'missing' })).rejects.toThrow();
    await expect(route('scenario_save', { scenario: {} })).rejects.toThrow();
  });

  it.each(['eval_js', 'screenshot', 'scroll', 'press', 'click', 'console_logs'])(
    '%s never touches the popup or side panel',
    async (action) => {
      tabs = [{ id: 1, windowId: 1, active: true, url: 'chrome-extension://ext/sidepanel.html' }];
      await expect(route(action, { expression: '1', direction: 'down', key: 'a', ref: 'e1' })).rejects.toMatchObject({
        code: 'PAGE_NOT_ACCESSIBLE',
      });
      expect(cdp).toEqual([]);
    },
  );

  it('a run starts on the tab that is active', async () => {
    expect(await route('run_begin', { runId: 'r9', actions: ['click'] })).toMatchObject({ activeTabId: 1 });
  });

  it('evaluates in the top frame only', async () => {
    expect(await route('eval_js', { expression: '1' })).toMatchObject({ value: 'evaluated' });
    await expect(route('eval_js', { expression: '1', frameId: 3 })).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  });

  it('refuses a wait without a condition before anything runs', async () => {
    await expect(route('wait_for', {})).rejects.toThrow(/INVALID_PARAMS|need/);
    expect(cdp).toEqual([]);
  });
});

describe('input that changes the tab', () => {
  it('a click that closes the tab succeeded: TAB_NOT_FOUND would invite a second click', async () => {
    answer = () => {
      tabs = tabs.filter((t) => t.id !== 1).map((t) => ({ ...t, active: true }));
      return { ok: true, result: { clicked: 'e1' } };
    };
    expect(await route('click', { ref: 'e1' })).toMatchObject({
      clicked: 'e1',
      tabClosed: true,
      note: expect.stringContaining('DISPATCHED_UNCONFIRMED') as unknown,
    });
  });

  it('a trusted click is not dispatched on a page that replaced the measured one', async () => {
    answer = () => {
      tabs = tabs.map((t) => (t.id === 1 ? { ...t, url: 'https://a.example/other' } : t));
      return { ok: true, result: { x: 5, y: 5, ref: 'e1' } };
    };
    await expect(route('click', { ref: 'e1', trusted: true })).rejects.toThrow(
      /replaced before the click \(not performed\)/,
    );
    expect(cdp.filter((c) => c.method.startsWith('Input.'))).toEqual([]);
  });

  it('an input whose page vanished before answering is not sent again', async () => {
    let sent = 0;
    answer = () => {
      sent++;
      throw new Error('A listener indicated an asynchronous response, but the message channel closed');
    };
    await expect(route('click', { ref: 'e1' })).rejects.toMatchObject({ code: 'COMMAND_CANCELLED' });
    expect(sent).toBe(1);
  });
});

describe('navigate', () => {
  it('fails when Chrome shows its own error page', async () => {
    loaded = { error: 'Frame with ID 0 is showing error page' };
    await expect(route('navigate', { url: 'https://down.example/' })).rejects.toMatchObject({
      code: 'NAVIGATION_FAILED',
    });
  });

  it('reports an HTTP error status', async () => {
    loaded = { status: 500 };
    expect(await route('navigate', { url: 'https://a.example/x' })).toMatchObject({ tabId: 9, httpStatus: 500 });
  });

  it('says so when the tab never left the old page (a dialog holds it)', async () => {
    vi.useFakeTimers();
    try {
      const stuck = expect(route('navigate', { url: 'https://a.example/next', tabId: 1 })).rejects.toThrow(
        /COMMAND_TIMEOUT.*still shows the previous page/,
      );
      await vi.advanceTimersByTimeAsync(15_000);
      await stuck;
    } finally {
      vi.useRealTimers();
    }
  });

  it('a redirect onto a blocked domain leaves no tab behind', async () => {
    const create = vi.spyOn(fakeChrome.tabs, 'create').mockImplementation(() => {
      const tab = { id: 9, windowId: 1, active: true, status: 'complete', url: 'https://bank.example/' };
      tabs = [...tabs, tab];
      setTimeout(() => updated.forEach((fn) => fn(9, { status: 'complete' })), 0);
      return Promise.resolve(tab);
    });
    await expect(route('navigate', { url: 'https://a.example/go' })).rejects.toThrow(
      /after redirects; the tab was closed/,
    );
    expect(tabs.map((t) => t.id)).toEqual([1, 2]);
    create.mockRestore();
  });

  it('says nothing about the status of a good page', async () => {
    loaded = { status: 200 };
    expect(await route('navigate', { url: 'https://a.example/y' })).not.toHaveProperty('httpStatus');
  });
});

describe('trusted scroll', () => {
  const wheel = () => cdp.find((c) => c.params.type === 'mouseWheel')?.params;

  it('turns the wheel at the viewport centre', async () => {
    expect(await route('scroll', { direction: 'up', amount: 250 })).toEqual({
      scrollY: 750,
      before: 1000,
      moved: true,
      method: 'wheel',
    });
    expect(wheel()).toMatchObject({ x: 500, y: 250, deltaX: 0, deltaY: -250 });
  });

  it('scrolls sideways along x', async () => {
    expect(await route('scroll', { direction: 'right' })).toEqual({
      scrollX: 1600,
      before: 1000,
      moved: true,
      method: 'wheel',
    });
    expect(wheel()).toMatchObject({ deltaX: 600, deltaY: 0 });
  });

  it('presses one page key per 600 px', async () => {
    expect(await route('scroll', { direction: 'down', amount: 1200, method: 'key' })).toEqual({
      scrollY: 2200,
      before: 1000,
      moved: true,
      method: 'key',
    });
    const keys = cdp
      .filter((c) => c.method === 'Input.dispatchKeyEvent')
      .map((c) => [c.params.type, c.params.key, c.params.windowsVirtualKeyCode]);
    expect(keys).toEqual([
      ['rawKeyDown', 'PageDown', 34],
      ['keyUp', 'PageDown', 34],
      ['rawKeyDown', 'PageDown', 34],
      ['keyUp', 'PageDown', 34],
    ]);
  });
});

describe('sw-routing: per-command plumbing of the service worker', () => {
  it('lanes, pins, tab tags, outcomes and error shapes', async () => {
    const r = await import('../src/background/sw-routing.js');
    const { PageError } = await import('../src/background/sw-state.js');
    const cmd = (action: string, params: Record<string, unknown> = {}) => ({ id: 'c', action, params }) as Command;
    // lanes: laneless actions, a new-tab navigate, an explicit tab, the active tab
    expect(await r.laneFor(cmd('tab_list'))).toBeNull();
    expect(await r.laneFor(cmd('navigate', { url: 'https://x.example/' }))).toBeNull();
    expect(await r.laneFor(cmd('click', { tabId: 2 }))).toBe('tab:2');
    expect(await r.laneFor(cmd('click'))).toBe('tab:1');
    // R37: only untargeted input actions are pinned to their lane's tab
    expect(r.pinnedTab(cmd('click'), 'tab:1')).toBe(1);
    expect(r.pinnedTab(cmd('click', { tabId: 2 }), 'tab:2')).toBeUndefined();
    expect(r.pinnedTab(cmd('snapshot'), 'tab:1')).toBeUndefined();
    expect(r.withTabId({ clicked: 'e1' }, 1)).toEqual({ clicked: 'e1', tabId: 1 });
    expect(r.withTabId({ tabId: 5 }, 1)).toEqual({ tabId: 5 });
    expect(r.withTabId([1], 1)).toEqual([1]);
    // a failed SCRIPT inside an ok script_run is an error row
    expect(r.outcomeOf(cmd('script_run'), { ok: false, error: 'boom' })).toEqual({ ok: false, error: 'boom' });
    expect(r.outcomeOf(cmd('click'), { clicked: 'e1' })).toEqual({ ok: true, result: { clicked: 'e1' } });
    expect(r.toCommandError(new PageError('ELEMENT_NOT_FOUND', 'nope'))).toMatchObject({ code: 'ELEMENT_NOT_FOUND' });
    expect(r.toCommandError(new Error('No tab with id: 9.'))).toMatchObject({ code: 'TAB_NOT_FOUND' });
    expect(r.toCommandError(new Error("Invalid parameter 'tabId'"))).toMatchObject({ code: 'TAB_NOT_FOUND' });
    expect(r.toCommandError('weird')).toEqual({ code: 'COMMAND_TIMEOUT', message: 'weird' });
    expect(await r.getEnabled()).toBe(false);
  });

  it('follow-up snapshot (R60), activity-log URL masking (R52), apply_config fence', async () => {
    const r = await import('../src/background/sw-routing.js');
    const { swState } = await import('../src/background/sw-state.js');
    answer = (msg) =>
      msg.action === 'snapshot' ? { ok: true, result: { outline: '- x', total: 1 } } : { ok: true, result: {} };
    const withSnap = (await r.withFollowUpSnapshot(
      { id: 'c', action: 'click', params: {} },
      { clicked: 'e1', tabId: 1 },
      {},
      1,
      new AbortController().signal,
    )) as { followUpSnapshot?: { outline?: string } };
    expect(withSnap.followUpSnapshot?.outline).toBe('- x');
    // a snapshot that fails rides along as an error, the action result stays
    const broken = (await r.withFollowUpSnapshot(
      { id: 'c', action: 'click', params: {} },
      { clicked: 'e1', tabId: 99 },
      {},
      undefined,
      new AbortController().signal,
    )) as { clicked: string; followUpSnapshot?: { error?: string } };
    expect(broken.clicked).toBe('e1');
    expect(broken.followUpSnapshot?.error).toBeTruthy();
    // the tab it acted on is gone: the click counts as sent, its outcome is unknown
    const gone = await r.withFollowUpSnapshot(
      { id: 'c', action: 'click', params: {} },
      { clicked: 'e1', tabId: 99 },
      {},
      99,
      new AbortController().signal,
    );
    expect(gone).toMatchObject({
      clicked: 'e1',
      tabClosed: true,
      note: expect.stringContaining('UNCONFIRMED') as string,
    });
    expect(
      await r.withFollowUpSnapshot(
        { id: 'c', action: 'click', params: {} },
        'plain',
        {},
        1,
        new AbortController().signal,
      ),
    ).toBe('plain');
    const logged = await r.forActivityLog({ id: 'c', action: 'navigate', params: { url: 'http://u:pw@a.example/' } });
    expect(String(logged.params?.url)).not.toContain(':pw@');
    expect(await r.forActivityLog({ id: 'c', action: 'click', params: {} })).toEqual({
      id: 'c',
      action: 'click',
      params: {},
    });
    await r.rememberIfSecretTyped({ id: 'c', action: 'type', params: { text: 'hunter2' } }, { sensitive: true });
    const before = swState.secretConfig;
    await r.handleApplyConfig({ id: 'foreign', action: 'apply_config', params: { config: {} } });
    expect(swState.secretConfig).toBe(before);
    await r.handleApplyConfig({
      id: 'cfg-1',
      action: 'apply_config',
      params: { config: { blockedDomains: ['bank.example'], blockedSelectors: [], sensitivePatterns: [] } },
    });
    expect(swState.secretConfig?.blockedDomains).toEqual(['bank.example']);
  });
});
