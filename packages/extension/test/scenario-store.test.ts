import { describe, it, expect } from 'vitest';

import { ExtAgentError, type SavedScenario } from '@haipham22/browser-ext-agent-shared';
import { createScenarioStore, sha256Hex } from '../src/background/scenario-store.js';

function setup(opts: { secrets?: string[]; patterns?: RegExp[] } = {}) {
  let data: Record<string, SavedScenario> = {};
  const store = createScenarioStore({
    load: () => Promise.resolve(data),
    save: (all) => {
      data = all;
      return Promise.resolve();
    },
    holdsTypedSecret: (t) => Promise.resolve((opts.secrets ?? []).some((s) => t.includes(s))),
    sensitivePatterns: () => opts.patterns ?? [],
    now: () => 42,
  });
  return { store, data: () => data };
}

const flow = (name: string, text = '{{q}}') => ({
  name,
  steps: [
    { action: 'navigate', params: { url: 'https://a.example' } },
    { action: 'type', params: { target: { role: 'textbox', name: 'Search' }, text } },
  ],
});

const codeOf = async (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => 'OK',
    (e) => (e instanceof ExtAgentError ? e.code : 'OTHER'),
  );

describe('scenario store (R8)', () => {
  it('save -> list -> get -> remove', async () => {
    const { store } = setup();
    const r = await store.save(flow('b'), false);
    expect(r).toMatchObject({ name: 'b', steps: 2, params: { q: '' }, savedAt: 42, replaced: false });
    await store.save(flow('a'), false);
    expect((await store.list()).map((s) => s.name)).toEqual(['a', 'b']);
    expect((await store.get('a')).steps).toHaveLength(2);
    expect(await store.remove('a')).toEqual({ deleted: 'a' });
    expect(await codeOf(store.get('a'))).toBe('SCENARIO_NOT_FOUND');
    expect(await codeOf(store.remove('a'))).toBe('SCENARIO_NOT_FOUND');
  });

  it('refuses to overwrite unless asked', async () => {
    const { store } = setup();
    await store.save(flow('a'), false);
    expect(await codeOf(store.save(flow('a'), false))).toBe('SCENARIO_EXISTS');
    expect((await store.save(flow('a', 'fixed'), true)).replaced).toBe(true);
  });

  it('never stores a value seen typed into a secret field, or matching a sensitive pattern (D8)', async () => {
    const { store, data } = setup({ secrets: ['s3cret!'], patterns: [/\d{4}-\d{4}/g] });
    expect(await codeOf(store.save(flow('a', 's3cret!'), false))).toBe('SCENARIO_SECRET_VALUE');
    expect(await codeOf(store.save(flow('b', 'card 1234-5678'), false))).toBe('SCENARIO_SECRET_VALUE');
    // a g-flag regex keeps lastIndex — a second check must still match
    expect(await codeOf(store.save(flow('c', 'card 1234-5678'), false))).toBe('SCENARIO_SECRET_VALUE');
    expect(data()).toEqual({});
  });

  it('concurrent saves do not drop each other', async () => {
    const { store } = setup();
    await Promise.all([store.save(flow('a'), false), store.save(flow('b'), false), store.save(flow('c'), false)]);
    expect((await store.list()).map((s) => s.name)).toEqual(['a', 'b', 'c']);
  });

  it('sha256Hex is a stable hex digest', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('R52: a typed secret in a URL, an extract, an eval step or a param description is refused too', async () => {
    const { store } = setup({ secrets: ['MyTypedPw-777', 'hunter2hunter2'] });
    const base = { name: 'x', steps: [{ action: 'navigate', params: { url: 'https://a.example' } }] };
    const cases = [
      { ...base, steps: [{ action: 'navigate', params: { url: 'https://a.example/?password=MyTypedPw-777' } }] },
      { ...base, extract: "document.title + 'MyTypedPw-777'" },
      {
        ...base,
        steps: [
          { action: 'eval_js', params: { expression: "document.querySelector('#pw').value = 'hunter2hunter2'" } },
        ],
      },
      {
        ...base,
        steps: [...base.steps, { action: 'type', params: { target: { role: 'textbox' }, text: '{{pw}}' } }],
        params: { pw: 'hunter2hunter2' },
      },
    ];
    cases.push(
      { ...base, name: 'MyTypedPw-777' },
      {
        ...base,
        steps: [{ action: 'navigate', params: { url: 'https://a.example/?q=MyTypedPw%2D777' } }],
      },
    );
    for (const c of cases) expect(await codeOf(store.save(c, false))).toBe('SCENARIO_SECRET_VALUE');
    expect(await store.save({ ...base, extract: 'document.title' }, false)).toMatchObject({ name: 'x' });
  });
});
