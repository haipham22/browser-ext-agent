import { describe, expect, it } from 'vitest';

import { createTabOwners } from '../src/background/tab-owners.js';

describe('R19 tab ownership', () => {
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
