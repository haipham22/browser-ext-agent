import { SENSITIVE_FIELD, patternIssue, type SecretConfig } from '@haipham22/browser-ext-agent-shared';
import { accessibleName } from './a11y.js';
import { seenAsPassword } from './password-watch.js';

/**
 * Secret protection (D8): all text/values leaving the page must pass through here.
 * Runs in the content script — the final layer before data leaves the browser.
 */

// email/tel are NOT secrets here: every input value is already masked in snapshots (maskInputValue)
// and screenshots mask by this predicate — widening it would hide ordinary login forms (D49)
const SENSITIVE_AUTOCOMPLETE = /(^|\s)(cc-\S+|one-time-code|(current|new)-password)(\s|$)/i;
/** name / id written in code style, split into words first: cardnumber, cc_num, userPwd, otpCode */
const SENSITIVE_FIELD_ID =
  /\b([a-z]*(password|passwd|pwd)\d*|pass ?(word|code|phrase|wd)?\d*|pw\d*|mat ?khau|otp|pin|cvv2?|cvc2?|csc|ccv|cvn|security ?code|(access|auth|refresh|id) ?token|card ?(number|num|no)|cc ?(number|num|no|exp|cvc|cvv|csc)|one ?time ?(code|password)|2fa|mfa|ssn|api ?key)\b|^token *$/;
const words = (id: string): string =>
  id
    .replaceAll(/([a-z])([A-Z])/g, '$1 $2')
    .replaceAll(/[^A-Za-z0-9]+/g, ' ')
    .toLowerCase();
/** an identifier (field name, id, query key) that names a secret */
export const namesSecret = (id: string): boolean => SENSITIVE_FIELD_ID.test(words(id));

const NOT_TYPED = new Set(['checkbox', 'radio', 'submit', 'button', 'reset', 'image', 'file', 'range', 'color']);

export type FormField = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
export const isFormField = (el: Element): el is FormField =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;

export function isSensitiveInput(el: Element): boolean {
  if (!isFormField(el)) return false;
  const type = el instanceof HTMLInputElement ? (el.getAttribute('type') ?? 'text').toLowerCase() : '';
  if (NOT_TYPED.has(type)) return false;
  if (type === 'password') seenAsPassword.add(el);
  return (
    seenAsPassword.has(el) ||
    SENSITIVE_AUTOCOMPLETE.test(el.getAttribute('autocomplete') ?? '') ||
    namesSecret(el.name) ||
    namesSecret(el.id) ||
    (el instanceof HTMLInputElement && SENSITIVE_FIELD.test(accessibleName(el)))
  );
}

/** Inputs never expose their value (even non-sensitive ones) — only metadata + •••. */
export function maskInputValue(v: string): string {
  return v ? '•••' : '';
}

/** ReDoS guards (D49): config patterns are user-supplied regexes run over page text. */
export const MAX_PATTERN_LENGTH = 200;
export const MAX_REDACT_INPUT = 100_000;

export function redactText(text: string, patterns: RegExp[]): string {
  // past the cap the tail is dropped, never returned unredacted
  let out = text.length > MAX_REDACT_INPUT ? `${text.slice(0, MAX_REDACT_INPUT)}… [truncated before redaction]` : text;
  for (const re of patterns) out = out.replace(re, '[REDACTED]');
  return out;
}

// the config of the command being run (one per page, D49): errors and names are built deep inside the locator
let pagePatterns: RegExp[] = [];
export function setPagePatterns(patterns: RegExp[]): void {
  pagePatterns = patterns;
}
/** Redact, THEN cut: a token cut first no longer matches its pattern. */
export const redactClip = (text: string, max: number): string => redactText(text, pagePatterns).slice(0, max);

export function compilePatterns(cfg: SecretConfig | null): RegExp[] {
  const userPatterns = cfg?.sensitivePatterns ?? [];
  return userPatterns.filter((p) => patternIssue(p) === null).map((p) => new RegExp(p, 'g'));
}

/** User-configured CSS selectors -> added to the mask set during snapshot/screenshot. */
export function matchesBlockedSelector(el: Element, selectors: string[] | undefined): boolean {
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
