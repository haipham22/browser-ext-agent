import { describe, expect, it } from 'vitest';

import { withExpect, type ExpectDeps } from '../src/background/expect-outcome.js';

type Tab = { id?: number; url?: string; title?: string; status?: string; openerTabId?: number };

function fakeTabs() {
  const tabs = new Map<number, Tab>();
  const updated = new Set<(id: number, c: { status?: string; url?: string }, t: Tab) => void>();
  const created = new Set<(t: Tab) => void>();
  const removed = new Set<(id: number) => void>();
  const deps: ExpectDeps = {
    get: (id) => {
      const t = tabs.get(id);
      if (!t) return Promise.reject(new Error('No tab'));
      return Promise.resolve(t);
    },
    onUpdated: { addListener: (f) => updated.add(f), removeListener: (f) => updated.delete(f) },
    onCreated: { addListener: (f) => created.add(f), removeListener: (f) => created.delete(f) },
    onRemoved: { addListener: (f) => removed.add(f), removeListener: (f) => removed.delete(f) },
    isBlocked: (u) => u.includes('bank.example'),
    openedBy: (tab, tabId) => tab.openerTabId === tabId,
    fail: (code, msg) => new Error(`${code}: ${msg}`),
  };
  const update = (id: number, change: { status?: string; url?: string }): void => {
    const t = { ...tabs.get(id), ...change, id };
    tabs.set(id, t);
    for (const f of [...updated]) f(id, change, t);
  };
  const create = (t: Tab): void => {
    tabs.set(t.id!, t);
    for (const f of [...created]) f(t);
  };
  const remove = (id: number): void => {
    tabs.delete(id);
    for (const f of [...removed]) f(id);
  };
  return { deps, tabs, update, create, remove, listeners: () => updated.size + created.size + removed.size };
}

const signal = () => new AbortController().signal;

describe('R13 expect navigation/popup', () => {
  it('navigation: armed before dispatch, returns the loaded url', async () => {
    const f = fakeTabs();
    f.tabs.set(1, { id: 1, url: 'https://a.test/', status: 'complete' });
    const r = await withExpect(f.deps, { kind: 'navigation', tabId: 1, timeoutMs: 1000 }, signal(), () => {
      // a fast navigation that finishes before dispatch returns is still caught
      f.update(1, { status: 'loading', url: 'https://a.test/next' });
      f.update(1, { status: 'complete' });
      f.tabs.get(1)!.title = 'Next';
      return Promise.resolve({ clicked: 'e1' });
    });
    expect(r).toEqual({ clicked: 'e1', navigation: { tabId: 1, url: 'https://a.test/next', title: 'Next' } });
    expect(f.listeners()).toBe(0);
  });

  it('popup: new tab with openerTabId, blocked domain reported by id only', async () => {
    const f = fakeTabs();
    const p = withExpect(f.deps, { kind: 'popup', tabId: 1, timeoutMs: 1000 }, signal(), () =>
      Promise.resolve({
        clicked: 'e2',
      }),
    );
    f.create({ id: 9, openerTabId: 2, status: 'loading' }); // someone else's tab: ignored
    f.create({ id: 7, openerTabId: 1, status: 'loading' });
    f.update(7, { url: 'https://new.test/', title: 'New' } as { url: string });
    f.update(7, { status: 'complete' });
    expect(await p).toMatchObject({ popup: { tabId: 7, url: 'https://new.test/' } });

    const g = fakeTabs();
    const q = withExpect(g.deps, { kind: 'popup', tabId: 1, timeoutMs: 1000 }, signal(), () => Promise.resolve({}));
    g.create({ id: 8, openerTabId: 1, status: 'complete', url: 'https://bank.example/x' });
    expect(await q).toEqual({ popup: { tabId: 8, blocked: true } });
  });

  it('timeout says the action was dispatched; a failed dispatch passes through and disarms', async () => {
    const f = fakeTabs();
    let calls = 0;
    await expect(
      withExpect(f.deps, { kind: 'popup', tabId: 1, timeoutMs: 50 }, signal(), () => {
        calls++;
        return Promise.resolve({});
      }),
    ).rejects.toThrow(/WAIT_TIMEOUT: .*WAS dispatched/);
    expect(calls).toBe(1); // never re-dispatched
    await expect(
      withExpect(f.deps, { kind: 'navigation', tabId: 1, timeoutMs: 1000 }, signal(), () => {
        return Promise.reject(new Error('ELEMENT_OBSCURED: covered'));
      }),
    ).rejects.toThrow('ELEMENT_OBSCURED');
    expect(f.listeners()).toBe(0);
  });
});

describe('R13 popup via window.open', () => {
  it('skips the initial about:blank commit, reports the opened tab on timeout', async () => {
    const f = fakeTabs();
    const p = withExpect(f.deps, { kind: 'popup', tabId: 1, timeoutMs: 1000 }, signal(), () => Promise.resolve({}));
    f.create({ id: 5, openerTabId: 1, status: 'complete', url: 'about:blank' });
    f.update(5, { status: 'loading', url: 'https://real.test/' });
    f.update(5, { status: 'complete' });
    expect(await p).toMatchObject({ popup: { tabId: 5, url: 'https://real.test/' } });

    const g = fakeTabs();
    const q = withExpect(g.deps, { kind: 'popup', tabId: 1, timeoutMs: 60 }, signal(), () => Promise.resolve({}));
    g.create({ id: 6, openerTabId: 1, status: 'complete', url: 'about:blank' });
    expect(await q).toMatchObject({ popup: { tabId: 6, url: 'about:blank' } });
  });

  it('R56: the acting tab closing ends a navigation or popup wait at once with tabClosed', async () => {
    for (const kind of ['navigation', 'popup'] as const) {
      const f = fakeTabs();
      f.tabs.set(1, { id: 1, url: 'https://a.test/', status: 'complete' });
      const t0 = Date.now();
      const r = await withExpect(f.deps, { kind, tabId: 1, timeoutMs: 5000 }, signal(), () => {
        setTimeout(() => f.remove(1), 10);
        return Promise.resolve({ clicked: 'e1' });
      });
      expect(r).toMatchObject({ clicked: 'e1', tabClosed: true });
      expect(Date.now() - t0).toBeLessThan(1000);
      expect(f.listeners()).toBe(0);
    }
  });
});
