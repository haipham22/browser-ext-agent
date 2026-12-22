// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from 'vitest';

import html from '../sidepanel/sidepanel.html?raw';

type Values = Record<string, unknown>;
type Listener = (changes: Record<string, { newValue?: unknown }>) => void;

function area(data: Values) {
  const listeners: Listener[] = [];
  return {
    get: (keys: string | string[]) =>
      Promise.resolve(
        Object.fromEntries(
          [keys]
            .flat()
            .filter((k) => k in data)
            .map((k) => [k, data[k]]),
        ),
      ),
    set: (values: Values) => {
      Object.assign(data, values);
      for (const fn of listeners)
        fn(Object.fromEntries(Object.entries(values).map(([k, newValue]) => [k, { newValue }])));
      return Promise.resolve();
    },
    onChanged: { addListener: (fn: Listener) => void listeners.push(fn) },
  };
}

const row = (id: string, action: string, target: string) => ({
  id,
  ts: 1,
  kind: 'command',
  action,
  target,
  status: 'ok',
  ms: 3,
  params: { a: 1 },
});
const rows = [row('r1', 'click', 'Save (button)'), row('r2', 'navigate', 'a.example/')];
const local = area({ enabled: true, scenarios: { one: { name: 'one', description: 'd', params: {}, steps: [{}] } } });
const session = area({ connStatus: 'connected', activityLog: rows });
const sent: unknown[] = [];

const el = (id: string): HTMLElement => document.getElementById(id)!;
const settled = () => new Promise((r) => setTimeout(r, 0));

beforeAll(async () => {
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1]!.replace(/<script[\s\S]*?<\/script>/, '');
  vi.stubGlobal('chrome', {
    storage: { local, session },
    runtime: { sendMessage: (m: unknown) => Promise.resolve(sent.push(m)) },
  });
  await import('../sidepanel/sidepanel.js');
});

describe('side panel', () => {
  it('lists commands newest first, and one-step scenarios in the singular', () => {
    expect([...document.querySelectorAll('#list .action')].map((x) => x.textContent)).toEqual([
      'browser_navigate',
      'browser_click',
    ]);
    expect(el('count').textContent).toBe('(2)');
    expect(document.querySelector('.scen .meta')!.textContent).toBe('1 step');
    expect(el('conn').hidden).toBe(true);
  });

  it('says in words why the agent cannot act', async () => {
    for (const [status, state, text] of [
      ['unauthorized', 'err', /token/],
      ['replaced', 'err', /another client/],
      ['outdated', 'err', /calls fail/],
      ['disconnected', 'wait', /Waiting for the server/],
    ] as const) {
      await session.set({ connStatus: status });
      await settled();
      expect([el('conn').dataset.state, el('conn').hidden]).toEqual([state, false]);
      expect(el('conn').textContent).toMatch(text);
    }
    await local.set({ enabled: false });
    await settled();
    expect(el('conn').textContent).toMatch(/Switched off/);
    await local.set({ enabled: true });
    await session.set({ connStatus: 'connected' });
    await settled();
    expect(el('conn').hidden).toBe(true);
  });

  it('keeps keyboard focus and the open row when the agent adds rows', async () => {
    const li = document.querySelector<HTMLElement>('li[data-id="r1"]')!;
    li.focus();
    li.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await session.set({ activityLog: [...rows, row('r3', 'snapshot', '')] });
    const active = document.activeElement as HTMLElement;
    expect(active.dataset.id).toBe('r1');
    expect(active.getAttribute('aria-expanded')).toBe('true');
  });

  it('does not rebuild the rows while text in them is selected', async () => {
    const selection = vi.spyOn(document, 'getSelection').mockReturnValue({
      isCollapsed: false,
      anchorNode: el('list').querySelector('.action')!.firstChild,
    } as unknown as Selection);
    await session.set({ activityLog: [...rows, row('r3', 'snapshot', ''), row('r4', 'scroll', 'down')] });
    expect(document.querySelector('li[data-id="r4"]')).toBeNull();
    selection.mockReturnValue({ isCollapsed: true, anchorNode: null } as unknown as Selection);
    document.dispatchEvent(new Event('selectionchange'));
    expect(document.querySelector('li[data-id="r4"]')).not.toBeNull();
    selection.mockRestore();
  });

  it('counts what the filter shows', () => {
    const filter = el('filter') as HTMLInputElement;
    filter.value = 'save';
    filter.dispatchEvent(new Event('input'));
    expect(el('count').textContent).toBe('(1 of 4)');
  });

  it('clearing moves focus off the button that gets disabled', () => {
    el('clear').click();
    expect(sent).toContainEqual({ type: 'activity_clear' });
    expect(document.activeElement).toBe(el('filter'));
  });
});
