/**
 * Role / name / visibility as the agent sees them in the snapshot outline.
 * The locator (R1) matches against exactly these functions, so a target copied
 * from a snapshot line always resolves to that element.
 */

const INTERACTIVE_TAGS = new Set(['a', 'button', 'input', 'select', 'textarea', 'summary']);

/** Collapse raw whitespace (minified HTML) into one line. */
export function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

export function isInteractive(el: Element): boolean {
  return (
    INTERACTIVE_TAGS.has(el.tagName.toLowerCase()) ||
    el.hasAttribute('role') ||
    el.hasAttribute('onclick') ||
    el.getAttribute('contenteditable') === 'true'
  );
}

export function isVisible(el: Element): boolean {
  const s = getComputedStyle(el);
  if (s.display === 'none') return false;
  if (s.visibility !== 'visible') return false;
  // display:contents elements have no box of their own (rect 0x0 by design)
  // but their children render — Facebook wraps posts in these
  if (s.display === 'contents') return true;
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return false;
  // content of a closed <details> / content-visibility:hidden keeps its box but is not rendered (dogfood: MDN sidebar)
  return (
    typeof el.checkVisibility !== 'function' ||
    el.checkVisibility({ contentVisibilityAuto: false, visibilityProperty: true })
  );
}

const ARIA_HIDDEN = '[aria-hidden="true"]';
const isAriaHidden = (n: Node): boolean => n instanceof Element && n.matches(ARIA_HIDDEN);

/** Text of a <label>, minus the control it wraps (a wrapped <select> would add all its options). */
function labelText(label: HTMLLabelElement): string {
  let out = '';
  const visit = (n: Node): void => {
    if (n.nodeType === Node.TEXT_NODE) out += ` ${n.textContent ?? ''}`;
    else if (
      n instanceof Element &&
      !isAriaHidden(n) &&
      !(n instanceof HTMLSelectElement) &&
      !(n instanceof HTMLTextAreaElement)
    ) {
      for (const child of n.childNodes) visit(child);
    }
  };
  for (const child of label.childNodes) visit(child);
  return oneLine(out);
}

/** Accessible name, simplified: aria-label > aria-labelledby > label > placeholder/value > text > title. */
export function accessibleName(el: Element): string {
  const aria = oneLine(el.getAttribute('aria-label') ?? '');
  if (aria) return aria;
  const labelledby = el.getAttribute('aria-labelledby');
  if (labelledby) {
    const root = el.getRootNode() as Document | ShadowRoot;
    const t = oneLine(
      labelledby
        .split(/\s+/)
        .map((id) => flatText(root.getElementById?.(id) ?? document.getElementById(id)))
        .join(' '),
    );
    if (t) return t;
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    if (el instanceof HTMLInputElement && ['button', 'submit', 'reset'].includes(el.type)) {
      return oneLine(el.value);
    }
    // el.labels covers both <label for=id> and a wrapping <label>
    const fromLabels = oneLine(
      Array.from(el.labels ?? [])
        .map(labelText)
        .join(' '),
    );
    if (fromLabels) return fromLabels;
    return oneLine(el.getAttribute('placeholder') ?? el.getAttribute('title') ?? '');
  }
  // a landmark/container named by its whole text reads as one run-together string ("Navigation MenuSign in…", R34)
  if (CONTAINER_ROLES.has(ariaRole(el))) return '';
  return oneLine(flatText(el)) || oneLine(el.getAttribute('title') ?? '') || iconName(el);
}

/**
 * textContent, but a <slot> reads as what the page put in it (MDN's buttons are labelled by a slotted span) and
 * aria-hidden parts are left out: an icon font's ligature is no part of the name ("shopping_cart Checkout").
 */
function flatText(n: Node | null): string {
  if (!n || n instanceof Comment || n instanceof HTMLTextAreaElement) return '';
  if (!(n instanceof Element) || !(n instanceof HTMLSlotElement || n.querySelector(`slot, textarea, ${ARIA_HIDDEN}`)))
    return n.textContent ?? '';
  const assigned = n instanceof HTMLSlotElement ? n.assignedNodes({ flatten: true }) : [];
  return Array.from(assigned.length ? assigned : n.childNodes)
    .filter((c) => !isAriaHidden(c))
    .map(flatText)
    .join('');
}

/** textContent without what stands in a <textarea>: its default text is the user's input, never page text. */
export function pageText(el: Element): string {
  if (el instanceof HTMLTextAreaElement) return '';
  if (!el.querySelector('textarea')) return el.textContent ?? '';
  return Array.from(el.childNodes)
    .map((n) => (n instanceof Element ? pageText(n) : n.nodeType === Node.TEXT_NODE ? (n.textContent ?? '') : ''))
    .join('');
}

const CONTAINER_ROLES: ReadonlySet<string> = new Set([
  'banner',
  'navigation',
  'main',
  'contentinfo',
  'complementary',
  'region',
  'search',
  'form',
  'dialog',
  'menu',
  'menubar',
  'toolbar',
  'tablist',
  'listbox',
  'list',
  'group',
  'header',
  'nav',
  'footer',
  'aside',
]);

/** Icon-only controls (HN upvote arrows, icon buttons, R34): a title / <svg><title> / img alt inside, else the link's last path part. */
function iconName(el: Element): string {
  const inner = el.querySelector('[title], svg title, img[alt]:not([alt=""]), [aria-label]');
  let t = '';
  if (inner instanceof SVGTitleElement) t = inner.textContent ?? '';
  else if (inner)
    t = inner.getAttribute('aria-label') ?? inner.getAttribute('title') ?? inner.getAttribute('alt') ?? '';
  if (oneLine(t)) return oneLine(t);
  if (el instanceof HTMLAnchorElement && el.href) {
    try {
      const u = new URL(el.href, location.href);
      const last = u.pathname.split('/').findLast(Boolean);
      return last ? `→ ${decodeURIComponent(last).slice(0, 40)}` : `→ ${u.host}`;
    } catch {
      return '';
    }
  }
  return '';
}

const INPUT_ROLES: Readonly<Record<string, string>> = {
  checkbox: 'checkbox',
  radio: 'radio',
  button: 'button',
  submit: 'button',
  reset: 'button',
  file: 'file',
};

/** ARIA-ish role — `textbox`/`link` reads better than a tag; falls back to the tag name. */
export function ariaRole(el: Element): string {
  const explicit = el.getAttribute('role');
  if (explicit) return explicit;
  const tag = el.tagName.toLowerCase();
  if (el instanceof HTMLInputElement) {
    return INPUT_ROLES[(el.getAttribute('type') ?? 'text').toLowerCase()] ?? 'textbox';
  }
  if (el instanceof HTMLTextAreaElement) return 'textbox';
  if (el instanceof HTMLSelectElement) return 'combobox';
  if (tag === 'a') return 'link';
  // web components (sl-button, md-filled-button, ion-checkbox…): their tag names the widget (R24)
  if (tag.includes('-')) {
    const role = CUSTOM_ROLE_SUFFIXES.find(([suffix]) => tag.endsWith(suffix))?.[1];
    if (role) return role;
  }
  return tag;
}

const CUSTOM_ROLE_SUFFIXES: ReadonlyArray<[string, string]> = [
  ['-icon-button', 'button'],
  ['-button', 'button'],
  ['-link', 'link'],
  ['-checkbox', 'checkbox'],
  ['-radio', 'radio'],
  ['-switch', 'switch'],
  ['-input', 'textbox'],
  ['-textarea', 'textbox'],
  ['-select', 'combobox'],
  ['-tab', 'tab'],
];
