import { describe, expect, it } from 'vitest';

import { RunTabs } from '../src/run-tab.js';

describe('RunTabs', () => {
  it('starts on the tab that was active and stays there', () => {
    const t = new RunTabs(undefined, 3);
    expect(t.tabFor('click')).toBe(3);
    t.after('click', 3, { clicked: 'e1' });
    expect(t.tabFor('eval_js')).toBe(3);
    expect(t.tabFor('navigate')).toBeUndefined();
  });

  it('follows tabs the run opens, selects or gets from a click', () => {
    const t = new RunTabs(undefined, 3);
    t.after('navigate', undefined, { tabId: 5 });
    expect(t.tabFor('type')).toBe(5);
    t.after('click', 5, { popup: { tabId: 6 } });
    expect(t.tabFor('type')).toBe(6);
    t.after('click', 6, { openedTab: 7 });
    expect(t.tabFor('type')).toBe(7);
    t.after('tab_select', undefined, { selected: 5 });
    expect(t.tabFor('type')).toBe(5);
    t.after('tab_new', undefined, { id: 8 });
    expect(t.tabFor('type')).toBe(8);
  });

  it('falls back only to its own tabs, then stops', () => {
    const t = new RunTabs(undefined, 3);
    t.after('navigate', undefined, { tabId: 5 });
    t.after('tab_close', 5, { closed: 5 });
    expect(t.tabFor('click')).toBe(3);
    t.after('click', 3, { clicked: 'e1', tabClosed: true });
    expect(() => t.tabFor('click')).toThrow(/TAB_NOT_FOUND.*not performed/);
    expect(t.tabFor('navigate')).toBeUndefined();
    t.after('navigate', undefined, { tabId: 9 });
    expect(t.tabFor('click')).toBe(9);
  });

  it('a login popup that closes itself hands the run back', () => {
    const t = new RunTabs(undefined, 3);
    t.after('click', 3, { openedTab: 4 });
    t.after('click', 4, { tabClosed: true });
    expect(t.tabFor('click')).toBe(3);
  });

  it('a run given a tabId navigates inside its current tab', () => {
    const t = new RunTabs(2);
    expect(t.tabFor('navigate')).toBe(2);
    t.after('click', 2, { openedTab: 4 });
    expect(t.tabFor('navigate')).toBe(4);
  });

  it('closing a tab of somebody else changes nothing', () => {
    const t = new RunTabs(undefined, 3);
    t.after('tab_close', 9, { closed: 9 });
    expect(t.tabFor('click')).toBe(3);
  });
});
