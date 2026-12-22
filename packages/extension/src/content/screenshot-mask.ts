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
  // the array iterator sees roots pushed while it runs: nested shadow roots are visited too
  for (const root of roots) {
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  }
  return roots;
}

// not rendered: their text (inline JSON config, __NEXT_DATA__) must not mask the element around them (dogfood r4)
const UNRENDERED = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT']);

/** The element's own rendered text (children's from `text`, already computed) and whether one of its text nodes matches. */
function ownText(
  el: Element,
  text: Map<Element, string>,
  matches: (t: string) => boolean,
): { t: string; own: boolean } {
  let t = '';
  let own = false;
  for (const n of el.childNodes) {
    if (n.nodeType === Node.TEXT_NODE) {
      t += n.textContent ?? '';
      own ||= matches(n.textContent ?? '');
    } else if (n instanceof Element && t.length <= MAX_TEXT_PROBE) t += text.get(n) ?? '';
  }
  return { t, own };
}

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
  for (const el of els.toReversed()) {
    const { t, own } = ownText(el, text, matches);
    const probed = t.length <= MAX_TEXT_PROBE;
    text.set(el, probed ? t : '');
    if (own) out.add(el);
    if (!probed || !matches(t)) continue;
    matched.add(el);
    if (!Array.from(el.children).some((c) => matched.has(c))) out.add(el);
  }
  return [...out];
}

function fieldIsSecret(el: Element, blockedSelectors: string[], patterns: RegExp[]): boolean {
  if (el instanceof HTMLInputElement && isSensitiveInput(el)) return true;
  if (matchesBlockedSelector(el, blockedSelectors)) return true;
  const value = (el as HTMLInputElement | HTMLTextAreaElement).value;
  return value !== '' && patterns.length > 0 && redactText(value, patterns) !== value;
}

/** R52: generated text (::before / ::after content, attr()) and placeholders render too. */
function rendersSecretExtra(el: Element, patterns: RegExp[]): boolean {
  const hits = (t: string | null): boolean => !!t && t !== 'none' && redactText(t, patterns) !== t;
  return (
    hits(el.getAttribute('placeholder')) ||
    hits(getComputedStyle(el, '::before').content) ||
    hits(getComputedStyle(el, '::after').content)
  );
}

const mask = (els: Iterable<Element>, when: (el: Element) => boolean = () => true): void => {
  for (const el of els) if (when(el)) el.classList.add(MASK_CLASS);
};

function maskIn(root: Root, blockedSelectors: string[], blockedDomains: string[], patterns: RegExp[]): void {
  mask(root.querySelectorAll('input, textarea'), (el) => fieldIsSecret(el, blockedSelectors, patterns));
  // text the snapshot redacts must not be readable in the picture either
  if (patterns.length) {
    mask(smallestMatching(root, patterns));
    mask(root.querySelectorAll('*'), (el) => rendersSecretExtra(el, patterns));
  }
  // a frame on a blocked domain renders into this page's pixels: snapshots hide it, so must the capture (dogfood)
  mask(root.querySelectorAll('iframe, frame'), (f) => {
    const src = (f as HTMLIFrameElement).src;
    return !!src && isBlockedUrl(src, blockedDomains);
  });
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
