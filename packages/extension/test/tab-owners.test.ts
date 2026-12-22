import { describe, expect, it } from 'vitest';

import { createTabOwners } from '../src/background/tab-owners.js';

describe('R19 tab ownership', () => {
  it('assertFree refuses another live session without claiming; owns() is per session', () => {
    let t = 0;
    const o = createTabOwners(() => t, 1000);
    o.claim(1, 'A');
    expect(() => o.assertFree(1, 'B')).toThrow(expect.objectContaining({ code: 'TAB_OWNED' }));
    o.assertFree(1, 'A');
    o.assertFree(2, 'B');
    expect([o.owns(1, 'A'), o.owns(1, 'B'), o.owns(2, 'B')]).toEqual([true, false, false]);
    t = 1500;
    o.assertFree(1, 'B');
  });

  it('first session claims, another is refused (not performed), release and idle TTL free it', () => {
    let t = 0;
    const o = createTabOwners(() => t, 1000);
    o.claim(1, 'A');
    o.claim(1, 'A'); // own tab: fine, refreshes the claim
    expect(() => o.claim(1, 'B')).toThrow(expect.objectContaining({ code: 'TAB_OWNED' }));
    expect(() => o.claim(1, 'B')).toThrow(/not performed/);
    o.claim(2, 'B'); // other tabs are free
    t = 999;
    expect(() => o.claim(1, 'B')).toThrow(/TAB_OWNED|another agent/);
    t = 1500; // A idle > TTL
    o.claim(1, 'B');
    expect(() => o.claim(1, 'A')).toThrow();
    expect(o.release('B')).toBe(2);
    o.claim(1, 'A');
    o.forget(1);
    o.claim(1, 'C');
  });
});
