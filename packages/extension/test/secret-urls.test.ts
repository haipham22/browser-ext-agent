import { describe, expect, it } from 'vitest';

import { redactResultUrls, redactSecretUrl } from '../src/background/secret-urls.js';

const hash = (s: string): Promise<string> => Promise.resolve(`h:${s}`);

describe('R33 secret values echoed in URLs', () => {
  it('masks only query values that were typed into a secret field', async () => {
    const u = 'http://x.test/done.html?email=a%40b.co&pw=Hunter2%21&c=vn';
    expect(await redactSecretUrl(u, ['h:Hunter2!'], hash)).toBe(
      'http://x.test/done.html?email=a%40b.co&pw=%E2%80%A2%E2%80%A2%E2%80%A2&c=vn',
    );
    expect(await redactSecretUrl(u, ['h:other'], hash)).toBe(u);
    expect(await redactSecretUrl('not a url', ['h:x'], hash)).toBe('not a url');
  });

  it('masks the parameter after a repeated one', async () => {
    const masked = await redactSecretUrl('http://x.test/?a=1&a=s3cret&b=s3cret', ['h:s3cret'], hash);
    expect(masked).not.toContain('s3cret');
  });

  it('covers navigate / expect results and tab lists', async () => {
    const hs = ['h:s3cret'];
    const nav = (await redactResultUrls(
      { clicked: 'e6', navigation: { url: 'http://x.test/?pw=s3cret' } },
      hs,
      hash,
    )) as { navigation: { url: string } };
    expect(nav.navigation.url).not.toContain('s3cret');
    const tabs = (await redactResultUrls(
      [
        { id: 1, url: 'http://x.test/?t=s3cret' },
        { id: 2, blocked: true },
      ],
      hs,
      hash,
    )) as Array<{ url?: string }>;
    expect(tabs[0]!.url).not.toContain('s3cret');
    expect(await redactResultUrls({ url: 'http://x.test/?pw=s3cret' }, [], hash)).toEqual({
      url: 'http://x.test/?pw=s3cret',
    });
  });

  it('dogfood r4: userinfo passwords, path / fragment secrets and sensitivePatterns are masked too', async () => {
    const hs = ['h:MyTypedPw-777'];
    expect(await redactSecretUrl('http://user:hunter2hunter2@x.test/a', [], hash)).not.toContain('hunter2');
    expect(await redactSecretUrl('http://x.test/reset/MyTypedPw-777/done', hs, hash)).not.toContain('MyTypedPw');
    expect(await redactSecretUrl('http://x.test/a#pw=MyTypedPw-777', hs, hash)).not.toContain('MyTypedPw');
    const redact = (u: string) => u.replace(/sk-[A-Za-z0-9]{20,}/g, '[REDACTED]');
    expect(await redactSecretUrl('http://x.test/?token=sk-QQQQQQQQQQQQQQQQQQQQQQQQ', [], hash, redact)).toBe(
      'http://x.test/?token=[REDACTED]',
    );
    expect(await redactSecretUrl('http://x.test/plain?q=1', hs, hash, redact)).toBe('http://x.test/plain?q=1');
  });
});
