import { describe, it, expect } from 'vitest';

import { choosePageTab, createFocusEmulation } from '../src/background/background-tabs.js';

describe('choosePageTab (R5)', () => {
  it('no tabId or the active one -> active tab, not background', () => {
    expect(choosePageTab(undefined, 5, false, false)).toEqual({ tabId: 5, background: false });
    expect(choosePageTab(5, 5, false, false)).toEqual({ tabId: 5, background: false });
  });

  it('background tab is refused while the popup toggle is off (D25 default)', () => {
    expect(choosePageTab(9, 5, false, true)).toMatchObject({ code: 'TAB_NOT_ACTIVE' });
    expect(choosePageTab(999999, 5, false, false)).toMatchObject({ code: 'TAB_NOT_FOUND' });
  });

  it('background tab allowed when the toggle is on and the tab exists', () => {
    expect(choosePageTab(9, 5, true, true)).toEqual({ tabId: 9, background: true });
    expect(choosePageTab(9, 5, true, false)).toMatchObject({ code: 'TAB_NOT_FOUND' });
    expect(choosePageTab('9', 5, true, true)).toMatchObject({ code: 'TAB_NOT_FOUND' });
  });
});

describe('focus emulation (R5)', () => {
  function setup(failEnable = false) {
    const calls: string[] = [];
    let holders = 0;
    const f = createFocusEmulation(
      {
        acquire: (tabId) => {
          holders++;
          calls.push(`acquire ${tabId}`);
          return Promise.resolve(() => {
            holders--;
            calls.push(`release ${tabId}`);
          });
        },
        send: (tabId, method, params) => {
          if (failEnable && params?.enabled === true) return Promise.reject(new Error('cannot attach'));
          calls.push(`${method} ${tabId} ${String(params?.enabled)}`);
          return Promise.resolve();
        },
      },
      () => {},
    );
    return { f, calls, holders: () => holders };
  }

  it('enables around the action, disables and releases after — also on failure', async () => {
    const { f, calls, holders } = setup();
    expect(await f.run(3, () => Promise.resolve(f.active(3) ? 'focused' : 'no'))).toBe('focused');
    await expect(f.run(3, async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(f.active(3)).toBe(false);
    expect(holders()).toBe(0);
    expect(calls.slice(0, 4)).toEqual([
      'acquire 3',
      'Emulation.setFocusEmulationEnabled 3 true',
      'Emulation.setFocusEmulationEnabled 3 false',
      'release 3',
    ]);
  });

  it('nested runs on one tab share one enable', async () => {
    const { f, calls } = setup();
    await f.run(3, () => f.run(3, () => Promise.resolve(1)));
    expect(calls.filter((c) => c.includes('true'))).toHaveLength(1);
    expect(calls.filter((c) => c.startsWith('acquire'))).toHaveLength(1);
  });

  it('a failed enable releases the debugger and surfaces the error', async () => {
    const { f, holders } = setup(true);
    await expect(f.run(3, () => Promise.resolve(1))).rejects.toThrow('cannot attach');
    expect(holders()).toBe(0);
    expect(f.active(3)).toBe(false);
  });
});
