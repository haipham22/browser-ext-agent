import { isBlockedUrl } from '@haipham22/browser-ext-agent-shared';
import { oneGap, setApart } from './a11y.js';
import { isFormField, isSensitiveInput, matchesBlockedSelector, redactText } from './redact.js';

/**
 * D8: mask sensitive fields, pattern text and blocked frames before captureVisibleTab, then unmask.
 * R38: every shadow root is masked too, and text split over several elements (`<b>4111</b> <b>1111</b>`)
 * is masked at the smallest element whose whole text matches.
 * Set on the element itself, not by a stylesheet: the page's own inline `!important` beats any stylesheet.
 * Hidden, not blurred: a 10 px blur left headings of a blocked frame readable (dogfood).
 */
const MASK_STYLE = { transition: 'none', animation: 'none', opacity: '0' };
const NO_BOX_STYLE = {
  transition: 'none',
  animation: 'none',
  color: 'transparent',
  '-webkit-text-fill-color': 'transparent',
  'text-shadow': 'none',
};
// a longer text is a container: whatever matches inside it is caught on a smaller element
const MAX_TEXT_PROBE = 5000;

type Root = Document | ShadowRoot;

/** HTML, SVG and MathML elements alike */
type Styled = Element & ElementCSSInlineStyle;
const isStyled = (el: Element): el is Styled => 'style' in el;
/** masked element -> the inline values to put back */
const masked = new Map<Styled, Array<[prop: string, value: string, priority: string]>>();

/** Closed shadow roots render too; only an extension can look inside them. */
function shadowOf(el: Element): ShadowRoot | null {
  if (el.shadowRoot || !(el instanceof HTMLElement)) return el.shadowRoot;
  return globalThis.chrome?.dom?.openOrClosedShadowRoot(el) ?? null;
}

function allRoots(): Root[] {
  const roots: Root[] = [document];
  // the array iterator sees roots pushed while it runs: nested shadow roots are visited too
  for (const root of roots) {
    for (const el of root.querySelectorAll('*')) {
      const shadow = shadowOf(el);
      if (shadow) roots.push(shadow);
    }
  }
  return roots;
}

// not rendered: their text (inline JSON config, __NEXT_DATA__) must not mask the element around them (dogfood r4)
const UNRENDERED = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT']);

/** Text the CSS adds: ::before / ::after / ::marker content (attr() resolved) and a list-style-type string. */
function generated(el: Element, pseudo: '::before' | '::after' | '::marker'): string {
  const s = getComputedStyle(el, pseudo);
  const raw = pseudo === '::marker' ? `${s.content} ${s.listStyleType}` : s.content;
  if (!raw || !/["']|attr\(/.test(raw)) return '';
  return Array.from(raw.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|attr\(\s*([\w-]+)/g))
    .map(([, dq, sq, attr]) => (attr ? (el.getAttribute(attr) ?? '') : (dq ?? sq ?? '')))
    .join('');
}

/** The element's own rendered text (children's from `text`, already computed) and whether one of its text nodes matches. */
function ownText(
  el: Element,
  text: Map<Element, string>,
  matches: (t: string) => boolean,
): { t: string; own: boolean } {
  let t = generated(el, '::before');
  let own = matches(t);
  for (const n of el.childNodes) {
    if (n.nodeType === Node.TEXT_NODE) {
      t += n.textContent ?? '';
      own ||= matches(n.textContent ?? '');
    } else if (n instanceof Element && t.length <= MAX_TEXT_PROBE) t += setApart(n, text.get(n) ?? '');
  }
  const after = generated(el, '::after');
  own ||= matches(after);
  return { t: oneGap(t + after), own };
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

function fieldIsSecret(el: Element, patterns: RegExp[]): boolean {
  if (isSensitiveInput(el)) return true;
  const value = isFormField(el) ? el.value : '';
  return value !== '' && patterns.length > 0 && redactText(value, patterns) !== value;
}

/** R52: placeholders, a broken image's alt text and list markers render too. */
function rendersSecretExtra(el: Element, patterns: RegExp[]): boolean {
  const hits = (t: string | null): boolean => !!t && redactText(t, patterns) !== t;
  return (
    hits(el.getAttribute('placeholder')) ||
    hits(el.getAttribute('alt')) ||
    // an <option> / <optgroup> shows its label instead of its text
    hits(el.getAttribute('label')) ||
    (getComputedStyle(el).display === 'list-item' && hits(generated(el, '::marker')))
  );
}

function setInline(el: Element, styles: Record<string, string>): void {
  if (!isStyled(el) || masked.has(el)) return;
  // setting `transition` drops the page's own `transition-*` values, and the shorthand alone may read back empty
  const longhands = Array.from(el.style).filter((p) => Object.keys(styles).some((m) => p.startsWith(`${m}-`)));
  masked.set(
    el,
    [...Object.keys(styles), ...longhands].map((p) => [
      p,
      el.style.getPropertyValue(p),
      el.style.getPropertyPriority(p),
    ]),
  );
  for (const [p, v] of Object.entries(styles)) el.style.setProperty(p, v, 'important');
}

function hide(el: Element): void {
  // a closed <select> paints its chosen option
  const box = el.closest('select') ?? el;
  if (getComputedStyle(box).display !== 'contents') {
    setInline(box, MASK_STYLE);
    return hideTopLayer(box);
  }
  // no box of its own: opacity does nothing there, and the nearest box may be the whole page
  setInline(box, NO_BOX_STYLE);
  for (const child of box.children) hide(child);
}

/** Popovers, dialogs and full-screen elements are painted outside their parents, whose opacity does not reach them. */
function hideTopLayer(el: Element): void {
  for (const root of [el, shadowOf(el)]) {
    for (const inner of root?.querySelectorAll('*') ?? []) {
      if (inner.matches('dialog, [popover], :fullscreen')) setInline(inner, MASK_STYLE);
      if (shadowOf(inner)) hideTopLayer(inner);
    }
  }
}

export interface MaskOptions {
  /** hide every frame: the SW could not mask the inside of one of them */
  hideFrames?: boolean;
}

const FRAMES = 'iframe, frame, object, embed';
const frameUrl = (f: Element): string =>
  (f instanceof HTMLObjectElement ? f.data : (f as HTMLIFrameElement | HTMLEmbedElement).src) ?? '';

function secretsIn(
  root: Root,
  blockedSelectors: string[],
  blockedDomains: string[],
  patterns: RegExp[],
  opts: MaskOptions,
): Element[] {
  const els = Array.from(root.querySelectorAll('*'));
  return [
    ...els.filter((el) => fieldIsSecret(el, patterns) || matchesBlockedSelector(el, blockedSelectors)),
    // text the snapshot redacts must not be readable in the picture either
    ...(patterns.length ? smallestMatching(root, patterns) : []),
    ...(patterns.length ? els.filter((el) => rendersSecretExtra(el, patterns)) : []),
    // a frame on a blocked domain renders into this page's pixels: snapshots hide it, so must the capture (dogfood)
    ...Array.from(root.querySelectorAll(FRAMES)).filter((f) => {
      const url = frameUrl(f);
      return opts.hideFrames || (url !== '' && isBlockedUrl(url, blockedDomains));
    }),
  ];
}

export function prepareScreenshot(
  blockedSelectors: string[],
  blockedDomains: string[] = [],
  patterns: RegExp[] = [],
  opts: MaskOptions = {},
): number {
  // collected before anything is hidden: masking changes the styles the search reads
  const found = allRoots().flatMap((root) => secretsIn(root, blockedSelectors, blockedDomains, patterns, opts));
  for (const el of found) hide(el);
  return masked.size;
}

export function finishScreenshot(): void {
  for (const [el, before] of masked) {
    for (const [prop, value, priority] of before) {
      if (value) el.style.setProperty(prop, value, priority);
      else el.style.removeProperty(prop);
    }
    if (el.getAttribute('style') === '') el.removeAttribute('style');
  }
  masked.clear();
}
