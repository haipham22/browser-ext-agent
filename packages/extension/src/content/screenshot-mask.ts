import { isBlockedUrl } from '@haipham22/browser-ext-agent-shared';
import { isSensitiveInput, matchesBlockedSelector, redactText } from './redact.js';

/**
 * D8: mask sensitive fields, pattern text and blocked frames before captureVisibleTab, then unmask.
 * R38: every open shadow root is masked too (with its own <style> — the document's does not reach
 * inside), and text split over several elements (`<b>4111</b> <b>1111</b>`) is masked at the
 * smallest element whose whole text matches.
 */
const MASK_CLASS = 'bea-blur-secret';
const STYLE_ID = 'bea-mask-style';
// hidden, not blurred: a 10 px blur left headings of a blocked frame readable (dogfood)
const MASK_STYLE = 'opacity:0 !important;transition:none !important;animation:none !important;';
// a longer text is a container: whatever matches inside it is caught on a smaller element
const MAX_TEXT_PROBE = 5000;

type Root = Document | ShadowRoot;

let maskedRoots: Root[] = [];

function openRoots(): Root[] {
  const roots: Root[] = [document];
  for (let i = 0; i < roots.length; i++) {
    for (const el of roots[i]!.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  }
  return roots;
}

// not rendered: their text (inline JSON config, __NEXT_DATA__) must not mask the element around them (dogfood r4)
const UNRENDERED = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT']);

/**
 * Elements whose rendered text matches a pattern while none of their child elements' does; any element
 * with a matching text node of its own is hidden too (a long paragraph is not probed as a whole).
 */
function smallestMatching(root: Root, patterns: RegExp[]): Element[] {
  const matches = (t: string): boolean => t.trim() !== '' && redactText(t, patterns) !== t;
  const els = Array.from(root.querySelectorAll('*')).filter((el) => !UNRENDERED.has(el.tagName));
  const text = new Map<Element, string>();
  const matched = new Set<Element>();
  const out = new Set<Element>();
  // children come after their parent in document order: walk backwards so they are decided first
  for (let i = els.length - 1; i >= 0; i--) {
    const el = els[i]!;
    let t = '';
    let ownMatch = false;
    for (const n of el.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) {
        t += n.textContent ?? '';
        ownMatch ||= matches(n.textContent ?? '');
      } else if (n instanceof Element && t.length <= MAX_TEXT_PROBE) t += text.get(n) ?? '';
    }
    text.set(el, t.length > MAX_TEXT_PROBE ? '' : t);
    if (ownMatch) out.add(el);
    if (t.length > MAX_TEXT_PROBE || !matches(t)) continue;
    matched.add(el);
    if (!Array.from(el.children).some((c) => matched.has(c))) out.add(el);
  }
  return [...out];
}

function maskIn(root: Root, blockedSelectors: string[], blockedDomains: string[], patterns: RegExp[]): void {
  for (const el of root.querySelectorAll('input, textarea')) {
    const value = (el as HTMLInputElement | HTMLTextAreaElement).value;
    if (
      (el instanceof HTMLInputElement && isSensitiveInput(el)) ||
      matchesBlockedSelector(el, blockedSelectors) ||
      (patterns.length > 0 && value !== '' && redactText(value, patterns) !== value)
    )
      el.classList.add(MASK_CLASS);
  }
  // text the snapshot redacts must not be readable in the picture either
  if (patterns.length) {
    for (const el of smallestMatching(root, patterns)) el.classList.add(MASK_CLASS);
    // R52: generated text (::before / ::after content, attr()) and placeholders render too
    const hits = (t: string | null): boolean => !!t && t !== 'none' && redactText(t, patterns) !== t;
    for (const el of root.querySelectorAll('*')) {
      if (
        hits(el.getAttribute('placeholder')) ||
        hits(getComputedStyle(el, '::before').content) ||
        hits(getComputedStyle(el, '::after').content)
      )
        el.classList.add(MASK_CLASS);
    }
  }
  // a frame on a blocked domain renders into this page's pixels: snapshots hide it, so must the capture (dogfood)
  for (const f of root.querySelectorAll('iframe, frame')) {
    const src = (f as HTMLIFrameElement).src;
    if (src && isBlockedUrl(src, blockedDomains)) f.classList.add(MASK_CLASS);
  }
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `.${MASK_CLASS} { ${MASK_STYLE} }`;
  (root === document ? document.head : root).appendChild(style);
}

export function prepareScreenshot(
  blockedSelectors: string[],
  blockedDomains: string[] = [],
  patterns: RegExp[] = [],
): number {
  maskedRoots = openRoots();
  for (const root of maskedRoots) maskIn(root, blockedSelectors, blockedDomains, patterns);
  return maskedRoots.reduce((n, r) => n + r.querySelectorAll(`.${MASK_CLASS}`).length, 0);
}

export function finishScreenshot(): void {
  for (const root of maskedRoots.length ? maskedRoots : [document]) {
    root.querySelector(`#${STYLE_ID}`)?.remove();
    for (const el of root.querySelectorAll(`.${MASK_CLASS}`)) el.classList.remove(MASK_CLASS);
  }
  maskedRoots = [];
}
