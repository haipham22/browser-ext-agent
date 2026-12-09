import { describe, it, expect } from 'vitest';

import { normalizeWaitParams, MAX_WAIT_MS, ExtAgentError } from '../src/index.js';

const bad = (p: Record<string, unknown>) => {
  try {
    normalizeWaitParams(p);
  } catch (e) {
    return e instanceof ExtAgentError ? e.code : 'OTHER';
  }
  return 'OK';
};

describe('normalizeWaitParams (R3)', () => {
  it('picks the default state from what was given', () => {
    expect(normalizeWaitParams({ target: { role: 'button', name: 'Save' } }).state).toBe('visible');
    expect(normalizeWaitParams({ ref: 'e1', text: 'Done' }).state).toBe('text');
    expect(normalizeWaitParams({ ref: 'e1', value: '42' }).state).toBe('value');
    expect(normalizeWaitParams({ text: 'Saved' }).state).toBe('text');
    expect(normalizeWaitParams({ url: '/orders' }).state).toBe('url');
  });

  it('keeps the legacy selector param working (= attached)', () => {
    const s = normalizeWaitParams({ selector: '.toast' });
    expect(s).toMatchObject({ state: 'attached', target: { selector: '.toast' }, timeoutMs: 10_000 });
  });

  it('rejects specs that could never be met or exceed the server deadline', () => {
    expect(bad({})).toBe('INVALID_PARAMS');
    expect(bad({ state: 'visible' })).toBe('INVALID_PARAMS'); // no element
    expect(bad({ state: 'value', ref: 'e1' })).toBe('INVALID_PARAMS'); // no value
    expect(bad({ state: 'url', url: '/x', ref: 'e1' })).toBe('INVALID_PARAMS');
    expect(bad({ state: 'blinking', ref: 'e1' })).toBe('INVALID_PARAMS');
    expect(bad({ ref: 'e1', target: { name: 'x' } })).toBe('INVALID_PARAMS');
    expect(bad({ text: 'x', timeoutMs: MAX_WAIT_MS + 1 })).toBe('INVALID_PARAMS');
    expect(bad({ text: 'x', timeoutMs: 1.5 })).toBe('INVALID_PARAMS');
    expect(bad({ state: 'absent', target: { text: 'Loading' }, timeoutMs: MAX_WAIT_MS })).toBe('OK');
  });
});
