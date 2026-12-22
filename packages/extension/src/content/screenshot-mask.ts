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

/** Elements whose text matches a pattern while none of their child elements' text does. */
function smallestMatching(root: Root, patterns: RegExp[]): Element[] {
  const els = Array.from(root.querySelectorAll('*')).filter((el) => el.tagName !== 'STYLE' && el.tagName !== 'SCRIPT');
  const matched = new Set<Element>();
  const out: Element[] = [];
  // children come after their parent in document order: walk backwards so they are decided first
  for (let i = els.length - 1; i >= 0; i--) {
    const el = els[i]!;
    const t = el.textContent ?? '';
    if (!t.trim() || t.length > MAX_TEXT_PROBE || redactText(t, patterns) === t) continue;
    matched.add(el);
    if (!Array.from(el.children).some((c) => matched.has(c))) out.push(el);
  }
  return out;
}

function maskIn(root: Root, blockedSelectors: string[], blockedDomains: string[], patterns: RegExp[]): void {
  for (const el of root.querySelectorAll('input, textarea')) {
    if ((el instanceof HTMLInputElement && isSensitiveInput(el)) || matchesBlockedSelector(el, blockedSelectors))
      el.classList.add(MASK_CLASS);
  }
  // text the snapshot redacts must not be readable in the picture either
  if (patterns.length) for (const el of smallestMatching(root, patterns)) el.classList.add(MASK_CLASS);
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
