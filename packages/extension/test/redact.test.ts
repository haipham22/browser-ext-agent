import { describe, it, expect } from 'vitest';
import { maskInputValue, redactText, compilePatterns, MAX_REDACT_INPUT } from '../src/content/redact.js';
import { MAX_PATTERN_LENGTH, patternIssue } from '@haipham22/browser-ext-agent-shared';

describe('redact', () => {
  it('masks any non-empty input value', () => {
    expect(maskInputValue('hunter2')).toBe('•••');
    expect(maskInputValue('')).toBe('');
  });

  it('redacts token-like text', () => {
    const pats = compilePatterns({
      blockedDomains: [],
      blockedSelectors: [],
      sensitivePatterns: ['sk-[A-Za-z0-9_-]{20,}'],
    });
    expect(redactText('key is sk-abc123456789012345678', pats)).toContain('[REDACTED]');
    expect(redactText('harmless text', pats)).toBe('harmless text');
  });

  it('ignores invalid regex in config', () => {
    const pats = compilePatterns({
      blockedDomains: [],
      blockedSelectors: [],
      sensitivePatterns: ['([bad'],
    });
    expect(pats).toHaveLength(0);
  });

  it('skips ReDoS-prone and over-long patterns, keeps the defaults (D49)', () => {
    expect(patternIssue('(a+)+$')).toMatch(/nested/);
    expect(patternIssue('(\\w*)*')).toMatch(/nested/);
    expect(patternIssue('x'.repeat(MAX_PATTERN_LENGTH + 1))).toMatch(/longer/);
    expect(patternIssue('sk-[A-Za-z0-9_-]{20,}')).toBeNull();
    expect(patternIssue('eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}')).toBeNull();
    const pats = compilePatterns({
      blockedDomains: [],
      blockedSelectors: [],
      sensitivePatterns: ['(a+)+$', 'sk-[a-z]{5,}'],
    });
    expect(pats).toHaveLength(1);
  });

  it('caps the text a pattern runs over — the tail is dropped, never returned unredacted', () => {
    const pats = compilePatterns({ blockedDomains: [], blockedSelectors: [], sensitivePatterns: ['sk-[a-z]{5,}'] });
    const out = redactText('a'.repeat(MAX_REDACT_INPUT) + 'sk-secretvalue', pats);
    expect(out).not.toContain('sk-secretvalue');
    expect(out).toContain('truncated before redaction');
  });
});
