import { describe, expect, it } from 'vitest';

import type { SavedScenario } from '@haipham22/browser-ext-agent-shared';

import {
  SYNC_ITEM_MAX,
  SYNC_PREFIX,
  createScenarioSync,
  fitsSync,
  reconcile,
} from '../src/background/scenario-sync.js';
import { syncNote } from '../sidepanel/sidepanel-format.js';

const sc = (name: string, savedAt = 1, extra = ''): SavedScenario => ({
  name,
  description: extra,
  steps: [{ action: 'navigate', params: { url: 'https://a.example/' } }],
  params: {},
  savedAt,
});
const big = (name: string) => sc(name, 1, 'x'.repeat(SYNC_ITEM_MAX));

function area(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = structuredClone(initial);
  let failWith: string | null = null;
  return {
    data,
    fail: (m: string | null) => (failWith = m),
    get: (keys?: string | string[] | null) => {
      if (keys == null) return Promise.resolve(structuredClone(data));
      const list = typeof keys === 'string' ? [keys] : keys;
      return Promise.resolve(
        Object.fromEntries(list.filter((k) => k in data).map((k) => [k, structuredClone(data[k])])),
      );
    },
    set: (items: Record<string, unknown>) =>
      failWith
        ? Promise.reject(new Error(failWith))
        : Promise.resolve(void Object.assign(data, structuredClone(items))),
    remove: (keys: string | string[]) => {
      for (const k of typeof keys === 'string' ? [keys] : keys) delete data[k];
      return Promise.resolve();
    },
  };
}

describe('reconcile (D116)', () => {
  it('takes new scenarios from sync, pushes ones new here, keeps the newer copy of both', () => {
    const r = reconcile(
      { mine: sc('mine'), both: sc('both', 5, 'local edit') },
      { theirs: sc('theirs'), both: sc('both', 2) },
      new Set(),
    );
    expect(Object.keys(r.local).sort()).toEqual(['both', 'mine', 'theirs']);
    expect(r.local.both?.description).toBe('local edit');
    expect(r.push.map((s) => s.name).sort()).toEqual(['both', 'mine']);
  });

  it('drops a scenario deleted on another device, keeps one too big to sync', () => {
    const r = reconcile({ gone: sc('gone'), huge: big('huge') }, {}, new Set(['gone', 'huge']));
    expect(Object.keys(r.local)).toEqual(['huge']);
    expect(r.push).toEqual([]);
    expect(r.localOnly).toEqual(['huge']);
  });

  it('measures the key and the JSON against the per-item quota', () => {
    expect(fitsSync(sc('a'))).toBe(true);
    expect(fitsSync(big('a'))).toBe(false);
  });
});

describe('scenario sync over storage areas', () => {
  const setup = (localInit: Record<string, unknown>, syncInit: Record<string, unknown> = {}) => {
    const local = area({ scenarioSync: true, ...localInit });
    const sync = area(syncInit);
    return { local, sync, s: createScenarioSync({ local, sync }) };
  };

  it('does nothing while switched off', async () => {
    const { local, sync, s } = setup({ scenarioSync: false, scenarios: { a: sc('a') } });
    await s.afterLocalSave({}, { a: sc('a') });
    await s.reconcileNow();
    expect(sync.data).toEqual({});
    expect(local.data.scenarioSyncSeen).toBeUndefined();
  });

  it('switch-on merges both sides and remembers what sync holds', async () => {
    const { local, sync, s } = setup({ scenarios: { a: sc('a') } }, { [`${SYNC_PREFIX}b`]: sc('b') });
    await s.reconcileNow();
    expect(Object.keys(local.data.scenarios as object).sort()).toEqual(['a', 'b']);
    expect(Object.keys(sync.data).sort()).toEqual([`${SYNC_PREFIX}a`, `${SYNC_PREFIX}b`]);
    expect((local.data.scenarioSyncSeen as string[]).sort()).toEqual(['a', 'b']);
    expect(local.data.scenarioSyncState).toEqual({ localOnly: [] });
  });

  it('mirrors a save and a delete, leaves an oversized scenario on this device', async () => {
    const { local, sync, s } = setup({});
    await s.afterLocalSave({}, { a: sc('a'), huge: big('huge') });
    expect(Object.keys(sync.data)).toEqual([`${SYNC_PREFIX}a`]);
    expect(local.data.scenarioSyncState).toEqual({ localOnly: ['huge'] });
    await s.afterLocalSave({ a: sc('a'), huge: big('huge') }, { huge: big('huge') });
    expect(sync.data).toEqual({});
  });

  it('a delete on another device reaches this one', async () => {
    const { local, sync, s } = setup({ scenarios: { a: sc('a'), b: sc('b') } });
    await s.reconcileNow(); // both pushed and seen
    delete sync.data[`${SYNC_PREFIX}a`]; // the other device deleted it
    await s.reconcileNow();
    expect(Object.keys(local.data.scenarios as object)).toEqual(['b']);
  });

  it('a sync failure never fails the save and is shown, then switch-off forgets the sync state', async () => {
    const { local, sync, s } = setup({});
    sync.fail('QUOTA_BYTES quota exceeded');
    await s.afterLocalSave({}, { a: sc('a') });
    expect(local.data.scenarioSyncState).toEqual({ localOnly: [], error: 'QUOTA_BYTES quota exceeded' });
    await s.forget();
    expect(local.data.scenarioSyncState).toBeUndefined();
  });
});

describe('side panel sync note', () => {
  it('says where the scenarios live', () => {
    expect(syncNote(false, undefined)).toBe('Kept in this browser only.');
    expect(syncNote(true, { localOnly: [] })).toMatch(/^Shared with every Chrome/);
    expect(syncNote(true, { localOnly: ['huge'] })).toMatch(/1 too big to sync/);
    expect(syncNote(true, { localOnly: [], error: 'quota' })).toMatch(/^Sync failed \(quota\)/);
  });
});
