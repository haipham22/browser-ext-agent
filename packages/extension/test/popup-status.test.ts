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
    for (const bad of ['ws://local host:1', 'ws://localhost:1/#a', 'ws://localhost:1/?a', `ws://${'a'.repeat(1995)}`])
      expect(validateWsUrl(bad)).toMatchObject({ ok: false });
    for (const good of ['ws://localhost:1/', 'ws://[::1]:1', 'ws://127.0.0.1:1', 'wss://máy-chủ.example'])
      expect(validateWsUrl(good)).toMatchObject({ ok: true });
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
