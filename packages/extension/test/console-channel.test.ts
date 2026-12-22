import { describe, it, expect } from 'vitest';

import { MAX_LOG_TEXT, parsePageLogFrame, redactEntries } from '../src/content/console-channel.js';
import { compilePatterns, redactText } from '../src/content/redact.js';

describe('console channel (A5)', () => {
  it('trusts the frame for its shape only: ts stamped here, source page, text clipped', () => {
    const e = parsePageLogFrame(JSON.stringify({ ts: 1, level: 'warn', text: 'x'.repeat(2000) }), 42);
    // R55: a cut entry ends with … ; one of exactly the max length is kept whole
    expect(e).toEqual({ ts: 42, level: 'warn', text: 'x'.repeat(MAX_LOG_TEXT - 1) + '…', source: 'page' });
    const exact = parsePageLogFrame(JSON.stringify({ level: 'log', text: 'y'.repeat(MAX_LOG_TEXT) }), 1);
    expect(exact?.text).toBe('y'.repeat(MAX_LOG_TEXT));
  });

  it('drops malformed / forged-shape frames', () => {
    expect(parsePageLogFrame(undefined, 1)).toBeNull();
    expect(parsePageLogFrame('{not json', 1)).toBeNull();
    expect(parsePageLogFrame(JSON.stringify({ level: 'debug', text: 'a' }), 1)).toBeNull();
    expect(parsePageLogFrame(JSON.stringify({ level: 'log', text: { a: 1 } }), 1)).toBeNull();
  });

  it('console_logs entries go through sensitivePatterns', () => {
    const pats = compilePatterns({
      blockedDomains: [],
      blockedSelectors: [],
      sensitivePatterns: ['sk-[A-Za-z0-9]{20,}'],
    });
    const out = redactEntries(
      [{ ts: 1, level: 'log', text: 'token sk-abcdefghijklmnopqrstuvwxyz', source: 'page' }],
      (s) => redactText(s, pats),
    );
    expect(out[0]!.text).toBe('token [REDACTED]');
  });
});
