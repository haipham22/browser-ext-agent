import { describe, it, expect } from 'vitest';

import { textMatches } from '../src/content/locate.js';

describe('textMatches (R1)', () => {
  it('exact: whole string, case-sensitive, whitespace collapsed', () => {
    expect(textMatches('  Save\n draft ', 'Save draft', true)).toBe(true);
    expect(textMatches('Save draft', 'Save', true)).toBe(false);
    expect(textMatches('save', 'Save', true)).toBe(false);
  });
  it('exact:false: case-insensitive substring', () => {
    expect(textMatches('Save draft', 'SAVE', false)).toBe(true);
    expect(textMatches('Đăng nhập ngay', 'đăng nhập', false)).toBe(true);
    expect(textMatches('Cancel', 'save', false)).toBe(false);
  });
});
