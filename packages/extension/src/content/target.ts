import { composedContains, deepElementFromPoint, probePoint } from './hit-test.js';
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
  throw new Error(`ELEMENT_OBSCURED: ${describeEl(hit)} covers ${describeEl(el)} at (${x},${y}) — not performed`);
}

/** On screen (or filling it, for a box larger than the viewport) along one axis. */
const shows = (start: number, end: number, size: number): boolean =>
  (start >= 0 && end <= size) || (start <= 0 && end >= size);

/** Nothing covers its middle: a click works here. Scrolling a sticky header's button "into view" moves the page under it. */
function isReachable(el: Element): boolean {
  const r = el.getBoundingClientRect();
  const { innerWidth: w, innerHeight: h } = window;
  if (r.width === 0 || r.height === 0 || !shows(r.left, r.right, w) || !shows(r.top, r.bottom, h)) return false;
  const p = probePoint(el, {
    left: Math.max(r.left, 0),
    right: Math.min(r.right, w),
    top: Math.max(r.top, 0),
    bottom: Math.min(r.bottom, h),
  });
  const hit = deepElementFromPoint(p.x, p.y);
  return !!hit && composedContains(el, hit);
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
  if (!isReachable(el)) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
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
    throw new Error(
      `ELEMENT_NOT_VISIBLE: ${describeEl(el)} is outside the viewport (clipped scroll container?) — not performed`,
    );
  }
  const point = probePoint(el, { left, right, top, bottom });
  const x = Math.round(point.x);
  const y = Math.round(point.y);
  assertEnabled(el, opts.forTyping === true);
  if (opts.checkOcclusion) assertNotObscured(el, x, y);
  return { el, x, y };
}
