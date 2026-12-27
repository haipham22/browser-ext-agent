import { describe, it, expect } from 'vitest';

import { isBlockedOrigin, isBlockedUrl, parseDomainRule } from '../src/domains.js';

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

  it('matches host:port rules without blocking other ports on the same host', () => {
    const d = ['127.0.0.1:18767', 'bank.example:443'];
    expect(isBlockedUrl('http://127.0.0.1:18767/secret', d)).toBe(true);
    expect(isBlockedUrl('http://127.0.0.1:18766/ok', d)).toBe(false);
    expect(isBlockedUrl('https://bank.example/login', d)).toBe(true);
    expect(isBlockedUrl('https://sub.bank.example/login', d)).toBe(true);
    expect(isBlockedUrl('http://bank.example/public', d)).toBe(false);
  });

  it('strips every trailing dot and leaves inner ones', () => {
    expect(isBlockedUrl('https://example.org/', ['example.org...'])).toBe(true);
    expect(isBlockedUrl('https://a..example.org/', ['example.org'])).toBe(true);
    expect(isBlockedUrl('https://x.test/', ['...'])).toBe(false);
  });

  it('a trailing dot and loopback aliases do not get around a rule (dogfood)', () => {
    expect(isBlockedUrl('https://example.org./', ['example.org'])).toBe(true);
    expect(isBlockedUrl('HTTP://EXAMPLE.ORG./x', ['example.org'])).toBe(true);
    expect(isBlockedUrl('https://www.example.org./', ['example.org.'])).toBe(true);
    const lb = ['127.0.0.1:4401'];
    expect(isBlockedUrl('http://localhost:4401/form.html', lb)).toBe(true);
    expect(isBlockedUrl('http://[::ffff:127.0.0.1]:4401/', lb)).toBe(true);
    expect(isBlockedUrl('http://[::1]:4401/', lb)).toBe(true);
    expect(isBlockedUrl('http://127.0.0.2:4401/', lb)).toBe(true);
    expect(isBlockedUrl('http://0.0.0.0:4401/', lb)).toBe(true);
    expect(isBlockedUrl('http://[::]:4401/', lb)).toBe(true);
    expect(isBlockedUrl('view-source:http://127.0.0.1:4401/form.html', lb)).toBe(true);
    expect(isBlockedUrl('view-source:https://example.com/', lb)).toBe(false);
    expect(isBlockedUrl('http://localhost:4400/', lb)).toBe(false);
    expect(isBlockedUrl('http://127.0.0.1:9/', ['localhost'])).toBe(true);
  });

  it('understands an entry the way people write it: accents, *., a full URL, bare IPv6', () => {
    const blocked = (rule: string, url: string) => isBlockedUrl(url, [rule]);
    expect(blocked('chặn.vt.test', 'http://a.chặn.vt.test/x')).toBe(true);
    expect(blocked('*.site.test', 'https://a.site.test/')).toBe(true);
    expect(blocked('https://site.test/login?x=1', 'http://site.test:8080/')).toBe(true);
    expect(blocked('https://site.test:444/', 'https://site.test/')).toBe(false);
    expect(blocked('::1', 'http://[::1]:3000/')).toBe(true);
    expect(blocked('2001:db8::7', 'http://[2001:db8::7]/')).toBe(true);
    expect(blocked('site.test', 'https://othersite.test/')).toBe(false);
    for (const bad of ['*', 'a.*.test', 'two words', 'https://']) expect(parseDomainRule(bad)).toBeNull();
  });

  it('judges the origin CDP reports for a window without an address of its own', () => {
    expect(isBlockedOrigin('http://bank.example:8080', ['bank.example'])).toBe(true);
    for (const o of ['://', 'null', '', 'https://ok.example']) expect(isBlockedOrigin(o, ['bank.example'])).toBe(false);
  });
});
