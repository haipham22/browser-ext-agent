import { describe, expect, it } from 'vitest';

import { DEFAULT_URL, statusView, validateWsUrl } from '../popup/popup-status.js';

describe('popup status', () => {
  it('accepts ws / wss URLs, defaults an empty field, refuses the rest', () => {
    expect(validateWsUrl('  ')).toEqual({ ok: true, url: DEFAULT_URL });
    expect(validateWsUrl(' wss://box:9000 ')).toEqual({ ok: true, url: 'wss://box:9000' });
    expect(validateWsUrl('http://localhost:8765')).toMatchObject({
      ok: false,
      error: expect.stringContaining('ws://') as unknown,
    });
    expect(validateWsUrl('not a url')).toMatchObject({
      ok: false,
      error: expect.stringContaining('Invalid URL') as unknown,
    });
  });

  it('says what each connection state means', () => {
    expect(statusView(false, 'connected')).toEqual({ dot: 'off', text: 'disabled, browser is yours' });
    expect(statusView(true, 'connected').dot).toBe('on');
    expect(statusView(true, 'replaced').text).toMatch(/Toggle off\/on to take over/);
    expect(statusView(true, 'unauthorized').text).toMatch(/rejected the token/);
    expect(statusView(true, 'outdated', 'reload the extension').text).toMatch(/fail: reload the extension$/);
    expect(statusView(true, 'outdated').text).toMatch(/versions differ$/);
    expect(statusView(true, undefined)).toEqual({ dot: 'wait', text: 'enabled, waiting for server' });
  });
});
