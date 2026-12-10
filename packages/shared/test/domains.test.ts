import { describe, it, expect } from 'vitest';

import { isBlockedUrl } from '../src/domains.js';

describe('isBlockedUrl', () => {
  it('matches the domain and its subdomains, case-insensitive', () => {
    const d = ['bank.example'];
    expect(isBlockedUrl('https://bank.example/login', d)).toBe(true);
    expect(isBlockedUrl('https://WWW.Bank.Example/x', d)).toBe(true);
    expect(isBlockedUrl('https://notbank.example/', d)).toBe(false);
    expect(isBlockedUrl('https://bank.example.evil.test/', d)).toBe(false);
  });

  it('no list / no url = not blocked; unparsable url = blocked', () => {
    expect(isBlockedUrl('https://bank.example', [])).toBe(false);
    expect(isBlockedUrl(undefined, ['bank.example'])).toBe(false);
    expect(isBlockedUrl('not a url', ['bank.example'])).toBe(true);
  });

  it('ignores a leading dot and blank entries', () => {
    expect(isBlockedUrl('https://a.bank.example', ['.bank.example'])).toBe(true);
    expect(isBlockedUrl('https://x.test', ['', '  '])).toBe(false);
  });
});
