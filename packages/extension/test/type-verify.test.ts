import { describe, it, expect } from 'vitest';

import { verifyTyped } from '../src/content/type-verify.js';

describe('verifyTyped (R2)', () => {
  it('field: exact match only', () => {
    expect(verifyTyped('hello', 'hello', 'field')).toBe('exact');
    expect(verifyTyped('hello', '', 'field')).toBe('mismatch'); // controlled input reverted
    expect(verifyTyped('hello world', 'hello', 'field')).toBe('mismatch'); // maxlength cut
  });

  it('field: input masks are "reformatted", not a failure', () => {
    expect(verifyTyped('0912345678', '0912 345 678', 'field')).toBe('reformatted');
    expect(verifyTyped('4111111111111111', '4111-1111-1111-1111', 'field')).toBe('reformatted');
  });

  it('editor: ignores the trailing newline, nbsp and paragraph breaks', () => {
    expect(verifyTyped('Xin chào', 'Xin chào\n', 'editor')).toBe('exact');
    expect(verifyTyped('a b', 'a\u00a0b', 'editor')).toBe('exact');
    expect(verifyTyped('line1\nline2', 'line1\n\nline2\n', 'editor')).toBe('exact');
    expect(verifyTyped('new text', 'old textnew text', 'editor')).toBe('mismatch'); // select-all failed
  });
});
