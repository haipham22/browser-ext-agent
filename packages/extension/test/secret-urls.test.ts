import { describe, expect, it } from 'vitest';

import { redactResult, redactSecretUrl } from '../src/background/secret-urls.js';

const hash = (s: string): Promise<string> => Promise.resolve(`h:${s}`);

describe('R33 secret values echoed in URLs', () => {
  it('masks only query values that were typed into a secret field', async () => {
    const u = 'http://x.test/done.html?email=a%40b.co&f1=Hunter2%21&c=vn';
    expect(await redactSecretUrl(u, ['h:Hunter2!'], hash)).toBe(
      'http://x.test/done.html?email=a%40b.co&f1=%E2%80%A2%E2%80%A2%E2%80%A2&c=vn',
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
    const nav = (await redactResult({ clicked: 'e6', navigation: { url: 'http://x.test/?pw=s3cret' } }, hs, hash)) as {
      navigation: { url: string };
    };
    expect(nav.navigation.url).not.toContain('s3cret');
    const tabs = (await redactResult(
      [
        { id: 1, url: 'http://x.test/?t=s3cret' },
        { id: 2, blocked: true },
      ],
      hs,
      hash,
    )) as Array<{ url?: string }>;
    expect(tabs[0]!.url).not.toContain('s3cret');
    // a GET form puts a password the browser filled in into the address: known by the field's name
    expect(await redactResult({ url: 'http://x.test/?user_pwd=s3cret&q=a' }, [], hash)).toEqual({
      url: 'http://x.test/?user_pwd=%E2%80%A2%E2%80%A2%E2%80%A2&q=a',
    });
  });

  it('dogfood r4: userinfo passwords, path / fragment secrets and sensitivePatterns are masked too', async () => {
    const hs = ['h:MyTypedPw-777'];
    expect(await redactSecretUrl('http://user:hunter2hunter2@x.test/a', [], hash)).not.toContain('hunter2');
    expect(await redactSecretUrl('http://x.test/reset/MyTypedPw-777/done', hs, hash)).not.toContain('MyTypedPw');
    expect(await redactSecretUrl('http://x.test/a#pw=MyTypedPw-777', hs, hash)).not.toContain('MyTypedPw');
    const redact = (u: string) => u.replace(/sk-[A-Za-z0-9]{20,}/g, '[REDACTED]');
    expect(await redactSecretUrl('http://x.test/?t=sk-QQQQQQQQQQQQQQQQQQQQQQQQ', [], hash, redact)).toBe(
      'http://x.test/?t=[REDACTED]',
    );
    expect(await redactSecretUrl('http://x.test/plain?q=1', hs, hash, redact)).toBe('http://x.test/plain?q=1');
  });

  it('a token hidden by URL encoding, and a secret-named fragment value, are masked', async () => {
    const redact = (u: string) => u.replaceAll(/sk-[A-Za-z0-9]{20,}/g, '[REDACTED]');
    const token = `%73k-${'Q'.repeat(24)}`;
    for (const u of [`http://x.test/?t=${token}`, `http://x.test/${token}/a`, `http://x.test/#t=${token}`])
      expect(await redactSecretUrl(u, [], hash, redact)).not.toContain('QQQ');
    expect(await redactSecretUrl('http://x.test/#access_token=abc123', [], hash)).not.toContain('abc123');
    expect(await redactSecretUrl('http://x.test/?pageToken=abc123', [], hash)).toContain('abc123');
  });

  it('sensitivePatterns reach every string of an answer: titles, dialogs, options, frame names', async () => {
    const redact = (u: string) => u.replaceAll(/sk-[A-Za-z0-9]{20,}/g, '[REDACTED]');
    const key = `sk-${'Q'.repeat(24)}`;
    const out = await redactResult(
      {
        title: `Key ${key}`,
        dialog: { message: key, accepted: true },
        options: [{ value: key, label: key }],
        navigation: { url: `http://x.test/${key}`, title: key },
        tabId: 4,
      },
      [],
      hash,
      redact,
    );
    expect(JSON.stringify(out)).not.toContain('QQQ');
    expect(out).toMatchObject({ tabId: 4, dialog: { accepted: true } });
  });
});
