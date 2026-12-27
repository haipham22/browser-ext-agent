import { describe, it, expect } from 'vitest';

import { DOMAIN_GUARDED_ACTIONS, assertTabAllowed, tabListView } from '../src/background/domain-guard.js';

const BLOCKED = ['bank.example'];

describe('domain guard (A3)', () => {
  it('every page-touching and tab-targeting action is guarded', () => {
    for (const a of [
      'snapshot',
      'click',
      'type',
      'press',
      'select_option',
      'set_checked',
      'scroll',
      'wait_for',
      'console_logs',
      'screenshot',
      'eval_js',
      'handle_dialog',
      'frame_list',
      'tab_select',
      'tab_close',
      'navigate',
    ]) {
      expect(DOMAIN_GUARDED_ACTIONS.has(a)).toBe(true);
    }
    // navigate is guarded on the tab it LEAVES only when it names a tabId (guardTab skips a new-tab navigate)
    for (const a of ['tab_list', 'tab_new']) expect(DOMAIN_GUARDED_ACTIONS.has(a)).toBe(false);
  });

  it('refuses a tab whose CURRENT url is blocked (tab_new / redirect bypass) — without naming it', () => {
    let err: unknown;
    try {
      assertTabAllowed({ id: 4, url: 'https://login.bank.example/secret-path', title: 'My account' }, BLOCKED);
    } catch (e) {
      err = e;
    }
    expect(err).toMatchObject({ code: 'DOMAIN_BLOCKED' });
    expect(String((err as Error).message)).not.toContain('secret-path');
  });

  it('refuses a tab that is navigating to a blocked url (pendingUrl)', () => {
    expect(() =>
      assertTabAllowed({ id: 1, url: 'https://ok.example', pendingUrl: 'https://bank.example/' }, BLOCKED),
    ).toThrow();
  });

  it('allows other tabs, and everything when no domain is blocked', () => {
    expect(() => assertTabAllowed({ id: 1, url: 'https://ok.example' }, BLOCKED)).not.toThrow();
    expect(() => assertTabAllowed({ id: 1, url: 'https://bank.example' }, [])).not.toThrow();
  });

  it('tab_list hides url/title of a blocked tab', () => {
    const view = tabListView(
      [
        { id: 1, url: 'https://ok.example', title: 'OK', active: true },
        { id: 2, url: 'https://bank.example/acct', title: 'Balance 1,000', active: false },
      ],
      BLOCKED,
    );
    expect(view[0]).toEqual({ id: 1, url: 'https://ok.example', title: 'OK', active: true });
    expect(view[1]).toEqual({ id: 2, active: false, blocked: true });
  });

  it('tab_list: a blank window opened by a blocked page is blocked; any other shows no page-written title', () => {
    const view = tabListView(
      [
        { id: 2, url: 'https://bank.example/acct', active: true },
        { id: 3, url: 'about:blank', title: 'Receipt', active: false, openerTabId: 2 },
        { id: 4, url: 'about:blank', title: 'Receipt', active: false },
        // window.open of an address that never answered, then written into
        { id: 5, url: '', title: 'Receipt', active: false },
      ],
      BLOCKED,
    );
    expect(view[1]).toEqual({ id: 3, active: false, blocked: true });
    expect(view[2]).toEqual({ id: 4, active: false, url: 'about:blank' });
    expect(view[3]).toEqual({ id: 5, active: false, url: '' });
  });
});
