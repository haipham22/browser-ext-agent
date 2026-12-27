import { isBlockedUrl } from '@haipham22/browser-ext-agent-shared';
import { accessibleName, ariaRole, oneLine, pageText, probeText } from './a11y.js';
import {
  isFormField,
  isSensitiveInput,
  maskInputValue,
  matchesBlockedSelector,
  redactClip,
  redactText,
} from './redact.js';
import { registerRef } from './refs.js';

/** One outline line per element kind: text, headings, controls with their state, frames, code blocks (D11, R29, R33). */

export const TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
export const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'template']);
// Intermediate containers are printed so the agent sees the TREE (which group holds which button)
export const STRUCTURAL_TAGS = new Set([
  'nav',
  'header',
  'footer',
  'main',
  'aside',
  'form',
  'table',
  'ul',
  'ol',
  'details',
  'section',
]);
/** containers worth expanding or scrolling to by ref */
export const REF_CONTAINER_TAGS = new Set(['form', 'table', 'details']);
export const MAX_TEXT = 80;
/** Page text cut at MAX_TEXT says so; names stay bare because agents copy them into targets. */
export const clip = (s: string): string => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}…` : s);
export const ARIA_LABEL = 'aria-label';
export const TEXT_LEAF_TAGS = new Set(['p', 'li', 'span']);
// No depth cap: modern sites nest 40+ levels (tinhte 16, Facebook 40) and a
// fixed cap silently drops content per-site. Guard total work instead —
// only interactive/text-bearing nodes print, so depth itself costs no noise.
export const MAX_NODES = 100_000;

export type SnapshotConfig = {
  blockedSelectors: string[];
  sensitivePatterns: RegExp[];
  blockedDomains?: string[];
};

export function formatFrameLine(f: HTMLIFrameElement, tag: string, depth: number, blockedDomains?: string[]): string {
  // its content lives in another document: point the agent at browser_frames (R6)
  const label = oneLine(f.title || f.name || '');
  let src = f.getAttribute('src') ?? (f.hasAttribute('srcdoc') ? 'srcdoc' : '');
  try {
    if (src && src !== 'srcdoc') src = new URL(src, location.href).href.split('?')[0]!;
  } catch {
    // relative junk -> keep as written
  }
  // a blocked frame's address is not shown either (A3)
  if (src && src !== 'srcdoc' && isBlockedUrl(src, blockedDomains)) src = '[blocked domain]';
  const labelPart = label ? ` "${redactClip(label, MAX_TEXT)}"` : '';
  const srcPart = src ? ` src=${redactClip(src, MAX_TEXT)}` : '';
  return `${'  '.repeat(depth)}- ${tag}${labelPart}${srcPart} (content: browser_frames -> frameId)`;
}

export function rendersShadowOutsideBox(el: Element): boolean {
  if (!el.shadowRoot) return false;
  const s = getComputedStyle(el);
  return s.display !== 'none' && s.visibility === 'visible';
}

export const BUTTON_INPUT_TYPES = new Set(['submit', 'button', 'reset', 'image']);

export function directTextOf(el: Element, patterns: RegExp[]): string {
  const raw = el.hasAttribute(ARIA_LABEL)
    ? el.getAttribute(ARIA_LABEL)!
    : oneLine(
        Array.from(el.childNodes)
          .filter((n) => n.nodeType === 3)
          .map((n) => n.textContent ?? '')
          .join(' '),
      );
  return redactText(raw, patterns);
}

export const SPLIT_PROBE_CHARS = 2000;

/**
 * R52: the smallest element whose text matches a sensitive pattern only as a whole — `<span>sk-</span><span>SSS…</span>`,
 * a card number in four <b>s — printed its pieces on child lines, the secret readable across them.
 */
export function splitSecret(el: Element, patterns: RegExp[]): boolean {
  // a container is caught on a smaller element: do not walk the whole page once per ancestor
  if ((el.textContent ?? '').length > SPLIT_PROBE_CHARS) return false;
  const t = probeText(el);
  const matches = (s: string): boolean => s.trim() !== '' && redactText(s, patterns) !== s;
  if (!matches(t)) return false;
  for (const n of el.childNodes) {
    if (n.nodeType === Node.TEXT_NODE && matches(n.textContent ?? '')) return false;
    if (n instanceof Element && matches(probeText(n))) return false;
  }
  return true;
}

export function shouldSkipEmptyLeaf(el: Element, tag: string, text: string, suppressText: boolean): boolean {
  // element already printed a name -> only drop truly empty leaf descendants
  if (!suppressText || el.children.length > 0 || text) return false;
  return !STRUCTURAL_TAGS.has(tag) && !TEXT_TAGS.has(tag) && !TEXT_LEAF_TAGS.has(tag);
}

export const inputHoldsText = (el: HTMLInputElement): boolean =>
  !BUTTON_INPUT_TYPES.has(el.type) && el.type !== 'checkbox' && el.type !== 'radio';

export function selectedState(el: HTMLSelectElement): string {
  // the chosen option is page text, not something the user typed — show it so a form can be verified (R33)
  const chosen = Array.from(el.selectedOptions)
    .map((o) => oneLine(o.label || o.text))
    .filter(Boolean);
  const quoted = chosen.map((c) => `"${redactClip(c, 40)}"`).join(', ');
  return quoted ? ` (selected: ${quoted})` : '';
}

export function inputState(el: HTMLInputElement): string {
  // a button input's value is its label (already the name), not user data
  if (BUTTON_INPUT_TYPES.has(el.type)) return '';
  // the value of a box is a constant ("on"), its state is what the agent verifies against
  if (el.type === 'checkbox' || el.type === 'radio') return el.checked ? ' (checked)' : '';
  const value = el.value ? ` value=${maskInputValue(el.value)}` : '';
  return el.required ? `${value} (required)` : value;
}

export function controlState(el: Element, blockedSelectors: string[]): string {
  if (el instanceof HTMLInputElement) return inputState(el);
  if (el instanceof HTMLTextAreaElement && el.value) return ` value=${maskInputValue(el.value)}`;
  if (el instanceof HTMLSelectElement && !matchesBlockedSelector(el, blockedSelectors)) return selectedState(el);
  return el.getAttribute('aria-checked') === 'true' ? ' (checked)' : '';
}

/** What a click or typing would refuse with ELEMENT_DISABLED. */
export function availability(el: Element): string {
  if (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') return ' (disabled)';
  const isText = el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && inputHoldsText(el));
  return isText && el.readOnly ? ' (read-only)' : '';
}

export function formatInteractiveLine(
  el: Element,
  depth: number,
  config: SnapshotConfig,
): { line: string; suppressChildren: boolean } {
  const ref = registerRef(el);
  const name = accessibleName(el);
  const label = name ? ` "${redactText(name, config.sensitivePatterns).slice(0, MAX_TEXT)}"` : '';
  const masked = isFormField(el) && (isSensitiveInput(el) || matchesBlockedSelector(el, config.blockedSelectors));
  // role + label are page text, not the secret — a masked field keeps them so the agent can target it
  const state = (masked ? ' [masked sensitive field]' : controlState(el, config.blockedSelectors)) + availability(el);
  return {
    line: `${'  '.repeat(depth)}- [ref=${ref}] ${ariaRole(el)}${label}${state}`,
    suppressChildren: !masked && !!name,
  };
}

export function formatStructuralLine(el: Element, tag: string, pad: string): string {
  const label = oneLine(el.getAttribute(ARIA_LABEL) ?? '');
  const suffix = label ? ` "${redactClip(label, MAX_TEXT)}"` : '';
  const ref = REF_CONTAINER_TAGS.has(tag) ? `[ref=${registerRef(el)}] ` : '';
  return `${pad}- ${ref}${tag}${suffix}`;
}

export function textLeafWords(el: Element, tag: string, text: string): string {
  // a paragraph keeps the words of its inline links/code ("methods (e.g., , , etc.)" lost them, R29)
  // ...but only when it has words of its own: a <p> that just wraps a link printed it twice (dogfood round 2)
  const isProse = tag === 'p' || (tag === 'li' && !el.querySelector('ul, ol, div, p, table, pre'));
  if (isProse && text.trim() !== '') return pageText(el);
  if (text) return text;
  return el.children.length === 0 ? pageText(el) : '';
}

export function formatNonInteractiveLine(
  el: Element,
  tag: string,
  depth: number,
  text: string,
  patterns: RegExp[],
): string | null {
  const pad = '  '.repeat(depth);
  if (STRUCTURAL_TAGS.has(tag)) return formatStructuralLine(el, tag, pad);
  if (TEXT_TAGS.has(tag)) {
    // a heading's words include its inline links/code (MDN "Relationship of <code>flexbox</code> to …", dogfood r2)
    const h = redactText(oneLine(pageText(el)), patterns);
    return h ? `${pad}- ${tag} "${clip(h)}"` : null;
  }
  if (TEXT_LEAF_TAGS.has(tag)) {
    const t = redactText(oneLine(textLeafWords(el, tag, text)), patterns);
    return hasWords(t) ? `${pad}- "${clip(t)}"` : null;
  }
  return hasWords(text) ? `${pad}- "${clip(oneLine(text))}"` : null;
}

/** "( )", "|", "·" separators are layout, not content (R34) */
export function hasWords(t: string): boolean {
  return /[\p{L}\p{N}]/u.test(t);
}

/** A code block is ONE line: MDN printed every token of a sample as its own entry (4904 entries, R29). */
export function formatCodeLine(el: Element, depth: number, patterns: RegExp[]): string | null {
  const raw = pageText(el);
  const lines = raw.split('\n').filter((l) => l.trim()).length;
  const t = redactText(oneLine(raw), patterns);
  if (!t) return null;
  const count = lines > 1 ? ` (${lines} lines)` : '';
  return `${'  '.repeat(depth)}- code "${clip(t)}"${count}`;
}

/** A frame or a code block is one line and is never walked into; null = leave it out, undefined = an ordinary element. */
export function formatClosedLine(
  el: Element,
  tag: string,
  depth: number,
  config: SnapshotConfig,
): string | null | undefined {
  if (tag === 'pre') return formatCodeLine(el, depth, config.sensitivePatterns);
  if (tag !== 'iframe' && tag !== 'frame') return undefined;
  // invisible ad/tracking frames (opacity 0, 1-2 px) filled 45% of a mobile viewport outline (dogfood)
  const r = el.getBoundingClientRect();
  if (r.width <= 2 || r.height <= 2 || el.checkVisibility?.({ opacityProperty: true }) === false) return null;
  return formatFrameLine(el as HTMLIFrameElement, tag, depth, config.blockedDomains);
}
