import { describe, expect, it } from 'vitest';

import { createOpenedTabs } from '../src/background/opened-tabs.js';

describe('opened tabs', () => {
  it('credits a page-opened tab to the watched tab, whatever tab was active', () => {
    const t = createOpenedTabs();
    const w = t.watch(5);
    t.onCreated({ id: 9, openerTabId: 1 });
    w.stop();
    t.onCreated({ id: 10, openerTabId: 1 });
    expect(w.opened).toEqual([9]);
  });

  it('ignores tabs the user or an extension opens', () => {
    const t = createOpenedTabs();
    const w = t.watch(5);
    t.onCreated({ id: 9, pendingUrl: 'chrome://newtab/' });
    t.onCreated({ id: 10, openerTabId: 5, pendingUrl: 'about:blank' });
    expect(w.opened).toEqual([]);
  });

  it('does not guess while two tabs are being driven', () => {
    const t = createOpenedTabs();
    const a = t.watch(5);
    const b = t.watch(6);
    t.onCreated({ id: 9, openerTabId: 5 });
    expect([a.opened, b.opened]).toEqual([[], []]);
    b.stop();
    t.onCreated({ id: 11, openerTabId: 5 });
    expect(a.opened).toEqual([11]);
  });
});
