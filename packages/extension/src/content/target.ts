import { resolveElement } from './locate.js';

/**
 * Pre-action checks (ROADMAP R2). Every error thrown here means NOTHING was
 * dispatched to the page, so the agent may safely retry after fixing the cause.
 */

function describeEl(el: Element): string {
  const id = el.id ? `#${el.id}` : '';
  const cls =
    typeof el.className === 'string' && el.className.trim()
      ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.')
      : '';
  return `<${el.tagName.toLowerCase()}${id}${cls}>`;
}

/** elementFromPoint that descends into open shadow roots. */
function deepElementFromPoint(x: number, y: number): Element | null {
  let hit = document.elementFromPoint(x, y);
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  return hit;
}

/** contains() that crosses shadow boundaries (node inside root's shadow tree). */
function composedContains(root: Element, node: Node): boolean {
  for (let n: Node | null = node; n; n = n.parentNode ?? (n instanceof ShadowRoot ? n.host : null)) {
    if (n === root) return true;
  }
  return false;
}

function assertEnabled(el: Element, forTyping: boolean): void {
  if (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') {
    throw new Error(`ELEMENT_DISABLED: ${describeEl(el)} is disabled — not performed`);
  }
  if (forTyping && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.readOnly) {
    throw new Error(`ELEMENT_DISABLED: ${describeEl(el)} is read-only — not performed`);
  }
}

function assertNotObscured(el: Element, x: number, y: number): void {
  const hit = deepElementFromPoint(x, y);
  if (!hit) throw new Error(`ELEMENT_NOT_VISIBLE: ${describeEl(el)} is outside the viewport — not performed`);
  if (composedContains(el, hit)) return;
  // custom checkbox/radio: the visible label sits on top of its own control
  if (hit.closest('label')?.control === el) return;
  throw new Error(
    `ELEMENT_OBSCURED: ${describeEl(hit)} covers ${describeEl(el)} at (${x},${y}) — not performed, safe to retry after dismissing it`,
  );
}

export interface PreparedTarget {
  el: Element;
  /** viewport coords of the action point (centre of the visible part) */
  x: number;
  y: number;
}

/** Resolve {ref}|{target}, scroll into view, check visible/enabled (and unobscured for clicks). */
export function prepareTarget(
  p: Record<string, unknown>,
  opts: { forTyping?: boolean; checkOcclusion?: boolean } = {},
): PreparedTarget {
  const el = resolveElement(p);
  // 'instant': a page-level scroll-behavior:smooth would otherwise leave us measuring mid-animation
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const r = el.getBoundingClientRect();
  const cssHidden = typeof el.checkVisibility === 'function' && !el.checkVisibility({ visibilityProperty: true });
  if (r.width === 0 || r.height === 0 || cssHidden) {
    throw new Error(`ELEMENT_NOT_VISIBLE: ${describeEl(el)} has no visible box — not performed`);
  }
  const left = Math.max(r.left, 0);
  const right = Math.min(r.right, window.innerWidth);
  const top = Math.max(r.top, 0);
  const bottom = Math.min(r.bottom, window.innerHeight);
  if (right <= left || bottom <= top) {
    throw new Error(`ELEMENT_NOT_VISIBLE: ${describeEl(el)} is outside the viewport (clipped scroll container?) — not performed`);
  }
  const x = Math.round((left + right) / 2);
  const y = Math.round((top + bottom) / 2);
  assertEnabled(el, opts.forTyping === true);
  if (opts.checkOcclusion) assertNotObscured(el, x, y);
  return { el, x, y };
}
