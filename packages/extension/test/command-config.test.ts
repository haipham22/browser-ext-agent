import { describe, it, expect } from 'vitest';

import { commandConfig } from '../src/shared/types.js';

describe('commandConfig (A5.4, D49)', () => {
  it('a command carries its own config — no window where the page runs unconfigured', () => {
    const config = { blockedDomains: ['bank.example'], blockedSelectors: ['#pin'], sensitivePatterns: ['sk-[a-z]+'] };
    expect(commandConfig({ config })).toEqual(config);
  });

  it('no config pushed yet = empty lists (same as before any apply_config)', () => {
    expect(commandConfig({})).toEqual({ blockedDomains: [], blockedSelectors: [], sensitivePatterns: [] });
  });
});
