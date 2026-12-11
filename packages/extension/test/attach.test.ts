import { describe, it, expect } from 'vitest';

import { bytesOf, decodeFiles, parseMode } from '../src/content/attach.js';
import { summarizeParams, targetOf } from '../src/background/activity-log.js';
import { DOMAIN_GUARDED_ACTIONS } from '../src/background/domain-guard.js';

describe('attach_files (R10, D52)', () => {
  it('decodes base64 and validates entries / mode', () => {
    expect(Array.from(bytesOf('AQID'))).toEqual([1, 2, 3]);
    expect(() => bytesOf('!!!')).toThrow(/INVALID_PARAMS/);
    expect(decodeFiles([{ name: 'a.png', mime: 'image/png', b64: 'AQID' }])).toHaveLength(1);
    expect(() => decodeFiles([])).toThrow(/INVALID_PARAMS/);
    expect(() => decodeFiles([{ name: '', mime: 'x', b64: '' }])).toThrow(/INVALID_PARAMS/);
    expect(() => decodeFiles([{ name: 'a.png', mime: 'image/png', b64: '!!!' }])).toThrow(/INVALID_PARAMS/);
    expect(parseMode(undefined)).toBe('auto');
    expect(parseMode('drop')).toBe('drop');
    expect(() => parseMode('clipboard')).toThrow(/INVALID_PARAMS/);
  });

  it('the activity log keeps names and sizes, never the bytes', () => {
    const b64 = 'A'.repeat(4000);
    const p = { target: { selector: 'input' }, files: [{ name: 'a.png', mime: 'image/png', b64 }] };
    const s = JSON.stringify(summarizeParams(p));
    expect(s).not.toContain('AAAA');
    expect(s).toContain('"bytes":3000');
    expect(targetOf(p)).toContain('files a.png');
  });

  it('is checked against blockedDomains', () => {
    expect(DOMAIN_GUARDED_ACTIONS.has('attach_files')).toBe(true);
  });
});
