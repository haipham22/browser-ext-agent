import type { SecretConfig } from '@haipham22/browser-ext-agent-shared';

/**
 * Secret protection (D8): all text/values leaving the page must pass through here.
 * Runs in the content script — the final layer before data leaves the browser.
 */

// email/tel are NOT secrets here: every input value is already masked in snapshots (maskInputValue)
// and screenshots mask by this predicate — widening it would hide ordinary login forms (D49)
const SENSITIVE_AUTOCOMPLETE = /^cc-|^one-time-code$/;

export function isSensitiveInput(el: HTMLInputElement): boolean {
  const t = (el.getAttribute('type') ?? 'text').toLowerCase();
  if (t === 'password') return true;
  const ac = el.getAttribute('autocomplete') ?? '';
  if (SENSITIVE_AUTOCOMPLETE.test(ac)) return true;
  return false;
}

/** Inputs never expose their value (even non-sensitive ones) — only metadata + •••. */
export function maskInputValue(v: string): string {
  return v ? '•••' : '';
}

/** ReDoS guards (D49): config patterns are user-supplied regexes run over page text. */
export const MAX_PATTERN_LENGTH = 200;
export const MAX_REDACT_INPUT = 100_000;
// a quantified group that itself contains a quantifier: (a+)+, (\w*)*, (x{2,})+ — catastrophic backtracking
const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*(?:[+*]|\{\d+,\d*\})(?:[^()\\]|\\.)*\)(?:[+*]|\{\d+,\d*\})/;

export function redactText(text: string, patterns: RegExp[]): string {
  // past the cap the tail is dropped, never returned unredacted
  let out = text.length > MAX_REDACT_INPUT ? `${text.slice(0, MAX_REDACT_INPUT)}… [truncated before redaction]` : text;
  for (const re of patterns) out = out.replace(re, '[REDACTED]');
  return out;
}

/** null = usable; else why the pattern is skipped. */
export function patternIssue(p: string): string | null {
  if (p.length > MAX_PATTERN_LENGTH) return `longer than ${MAX_PATTERN_LENGTH} chars`;
  if (NESTED_QUANTIFIER.test(p)) return 'nested quantifier (catastrophic backtracking)';
  try {
    new RegExp(p, 'g');
  } catch {
    return 'invalid regex';
  }
  return null;
}

export function compilePatterns(cfg: SecretConfig | null): RegExp[] {
  const userPatterns = cfg?.sensitivePatterns ?? [];
  return userPatterns.filter((p) => patternIssue(p) === null).map((p) => new RegExp(p, 'g'));
}

/** User-configured CSS selectors -> added to the mask set during snapshot/screenshot. */
export function matchesBlockedSelector(
  el: Element,
  selectors: string[] | undefined,
): boolean {
  if (!selectors?.length) return false;
  try {
    return selectors.some((s) => {
      try {
        return el.matches(s);
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}
