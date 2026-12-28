import { describe, expect, it } from 'vitest';

import { createTabOwners } from '../src/background/tab-owners.js';

describe('R19 tab ownership', () => {
  it('a claim lasts as long as its session, however long that session is quiet', () => {
    let t = 0;
    const o = createTabOwners(() => t);
    o.claim(1, 'A');
    o.claim(2, 'B'); // other tabs are free
    t = 24 * 3_600_000;
    expect(() => o.claim(1, 'B')).toThrow(expect.objectContaining({ code: 'TAB_OWNED' }));
    expect(() => o.claim(1, 'B')).toThrow(/not performed/);
    o.claim(1, 'A');
    expect([o.owns(1, 'A'), o.owns(1, 'B'), o.owns(2, 'B')]).toEqual([true, false, true]);
    expect(o.release('A')).toBe(1);
    o.claim(1, 'B');
    o.forget(1);
    o.claim(1, 'C');
  });

  it('a lost server connection frees every tab at once', () => {
    const o = createTabOwners(() => 0);
    o.claim(1, 'A');
    o.releaseAll();
    o.claim(1, 'B');
    expect(o.owns(1, 'B')).toBe(true);
  });

  it('a command that outlives its session holds nothing', () => {
    const o = createTabOwners(() => 0);
    o.claim(1, 'A');
    o.release('A');
    o.claim(1, 'A');
    o.claim(1, 'B');
    expect(o.owns(1, 'B')).toBe(true);
  });

  it('busyFor: only another session, only recently', () => {
    let t = 0;
    const o = createTabOwners(() => t);
    o.claim(1, 'A');
    t = 999;
    expect([o.busyFor(1, 'B', 1000), o.busyFor(1, 'A', 1000)]).toEqual([true, false]);
    t = 1000;
    expect(o.busyFor(1, 'B', 1000)).toBe(false);
  });
});
