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
  return r.width > 0 || r.height > 0;
}

/** Text of a <label>, minus the control it wraps (a wrapped <select> would add all its options). */
function labelText(label: HTMLLabelElement): string {
  let out = '';
  const visit = (n: Node): void => {
    if (n.nodeType === Node.TEXT_NODE) out += ` ${n.textContent ?? ''}`;
    else if (n instanceof Element && !(n instanceof HTMLSelectElement) && !(n instanceof HTMLTextAreaElement)) {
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
        .map((id) => root.getElementById?.(id)?.textContent ?? document.getElementById(id)?.textContent ?? '')
        .join(' '),
    );
    if (t) return t;
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    if (el instanceof HTMLInputElement && ['button', 'submit', 'reset'].includes(el.type)) {
      return oneLine(el.value);
    }
    // el.labels covers both <label for=id> and a wrapping <label>
    const fromLabels = oneLine(Array.from(el.labels ?? []).map(labelText).join(' '));
    if (fromLabels) return fromLabels;
    return oneLine(el.getAttribute('placeholder') ?? el.getAttribute('title') ?? '');
  }
  return oneLine(el.textContent ?? '') || oneLine(el.getAttribute('title') ?? '');
}

/** ARIA-ish role — `textbox`/`link` reads better than a tag; falls back to the tag name. */
export function ariaRole(el: Element): string {
  const explicit = el.getAttribute('role');
  if (explicit) return explicit;
  const tag = el.tagName.toLowerCase();
  if (el instanceof HTMLInputElement) {
    const t = (el.getAttribute('type') ?? 'text').toLowerCase();
    if (t === 'checkbox') return 'checkbox';
    if (t === 'radio') return 'radio';
    if (t === 'button' || t === 'submit' || t === 'reset') return 'button';
    return 'textbox';
  }
  if (el instanceof HTMLTextAreaElement) return 'textbox';
  if (el instanceof HTMLSelectElement) return 'combobox';
  if (tag === 'a') return 'link';
  return tag;
}
