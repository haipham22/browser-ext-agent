import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type Params = Record<string, unknown>;
type Tab = { id: number; windowId: number; active: boolean; url: string };

const event = () => ({ addListener: () => {}, removeListener: () => {} });
const area = () => {
  const data: Params = {};
  return {
    setAccessLevel: async () => {},
    get: async (key: string) => (key in data ? { [key]: structuredClone(data[key]) } : {}),
    set: async (values: Params) => void Object.assign(data, structuredClone(values)),
  };
};

let tabs: Tab[] = [];
let scroll = 0;
const cdp: Array<{ method: string; params: Params }> = [];

const fakeChrome = {
  storage: { local: area(), session: area(), onChanged: event() },
  runtime: { id: 'ext', onMessage: event() },
  webNavigation: { onCommitted: event(), onCompleted: event(), getAllFrames: async () => [] },
  tabs: {
    onRemoved: event(),
    onUpdated: event(),
    onCreated: event(),
    query: async (q: { active?: boolean }) => (q.active ? tabs.filter((t) => t.active) : tabs),
    get: async (id: number) => {
      const tab = tabs.find((t) => t.id === id);
      if (!tab) throw new Error(`No tab with id: ${id}`);
      return tab;
    },
    create: async (o: { url?: string }) => {
      const tab = { id: 9, windowId: 1, active: true, url: o.url ?? 'chrome://newtab/' };
      tabs = [...tabs.map((t) => ({ ...t, active: false })), tab];
      return tab;
    },
    update: async (id: number) => {
      tabs = tabs.map((t) => ({ ...t, active: t.id === id }));
    },
    remove: async (id: number) => {
      tabs = tabs.filter((t) => t.id !== id);
    },
  },
  debugger: {
    onEvent: event(),
    onDetach: event(),
    attach: async () => {},
    detach: async () => {},
    sendCommand: async (_tab: unknown, method: string, params: Params = {}) => {
      cdp.push({ method, params });
      if (params.type === 'mouseWheel') scroll += Number(params.deltaX) + Number(params.deltaY);
      if (params.type === 'rawKeyDown') scroll += params.key === 'PageUp' ? -600 : 600;
      if (method !== 'Runtime.evaluate') return {};
      if (String(params.expression).startsWith('JSON.stringify')) return { result: { value: '{"w":1000,"h":500}' } };
      return { result: { value: /^String\(scroll[XY]\)$/.test(String(params.expression)) ? String(scroll) : 'evaluated' } };
    },
  },
};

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
  cdp.length = 0;
});

describe('command routes', () => {
  it('opens, selects, lists and closes tabs', async () => {
    expect(await route('tab_new', { url: 'https://c.example/' })).toMatchObject({ id: 9, url: 'https://c.example/' });
    expect(await route('tab_select', { tabId: 2 })).toEqual({ selected: 2 });
    expect(tabs.find((t) => t.active)?.id).toBe(2);
    expect(await route('tab_list')).toHaveLength(3);
    expect(await route('tab_close', { tabId: 9 })).toEqual({ closed: 9 });
    expect(await route('tab_close')).toEqual({ closed: 2 });
    expect(tabs.map((t) => t.id)).toEqual([1]);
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

  it('evaluates in the top frame only', async () => {
    expect(await route('eval_js', { expression: '1' })).toMatchObject({ value: 'evaluated' });
    await expect(route('eval_js', { expression: '1', frameId: 3 })).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  });

  it('refuses a wait without a condition before anything runs', async () => {
    await expect(route('wait_for', {})).rejects.toThrow(/INVALID_PARAMS|need/);
    expect(cdp).toEqual([]);
  });
});

describe('trusted scroll', () => {
  const wheel = () => cdp.find((c) => c.params.type === 'mouseWheel')?.params;

  it('turns the wheel at the viewport centre', async () => {
    expect(await route('scroll', { direction: 'up', amount: 250 })).toEqual({ scrollY: 750, before: 1000, method: 'wheel' });
    expect(wheel()).toMatchObject({ x: 500, y: 250, deltaX: 0, deltaY: -250 });
  });

  it('scrolls sideways along x', async () => {
    expect(await route('scroll', { direction: 'right' })).toEqual({ scrollX: 1600, before: 1000, method: 'wheel' });
    expect(wheel()).toMatchObject({ deltaX: 600, deltaY: 0 });
  });

  it('presses one page key per 600 px', async () => {
    expect(await route('scroll', { direction: 'down', amount: 1200, method: 'key' })).toEqual({ scrollY: 2200, before: 1000, method: 'key' });
    const keys = cdp.filter((c) => c.method === 'Input.dispatchKeyEvent').map((c) => [c.params.type, c.params.key, c.params.windowsVirtualKeyCode]);
    expect(keys).toEqual([['rawKeyDown', 'PageDown', 34], ['keyUp', 'PageDown', 34], ['rawKeyDown', 'PageDown', 34], ['keyUp', 'PageDown', 34]]);
  });
});
