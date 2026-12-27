import { targetSchema, type Target } from '@haipham22/browser-ext-agent-shared';

import { accessibleName, ariaRole, isInteractive, isVisible, oneLine } from './a11y.js';
import { redactClip, redactText } from './redact.js';
import { registerRef, resolveRef } from './refs.js';
import { SPLIT_PROBE_CHARS, splitSecret } from './snapshot-lines.js';
import { makeViewPos } from './snapshot-scope.js';

/**
 * Element lookup for page actions (ROADMAP R1): a snapshot ref, or a semantic
 * target that survives re-snapshots. Never guesses: 0 matches ->
 * ELEMENT_NOT_FOUND, >1 visible matches -> AMBIGUOUS_TARGET listing refs.
 */

const MAX_LISTED = 5;

/** exact: whole string, case-sensitive; otherwise case-insensitive substring. Whitespace collapsed. */
/** ARIA's "heading" is how agents name h1–h6 (snapshots print the tag, dogfood r2) */
function roleMatches(el: Element, role: string): boolean {
  const r = ariaRole(el);
  return r === role || (role === 'heading' && /^h[1-6]$/.test(r));
}

export function textMatches(actual: string, expected: string, exact: boolean): boolean {
  const a = oneLine(actual);
  const e = oneLine(expected);
  return exact ? a === e : a.toLowerCase().includes(e.toLowerCase());
}

/** Every element of the document, descending into open shadow roots. */
function allElements(root: Document | ShadowRoot = document): Element[] {
  const out: Element[] = [];
  for (const el of Array.from(root.querySelectorAll('*'))) {
    out.push(el);
    if (el.shadowRoot) out.push(...allElements(el.shadowRoot));
  }
  return out;
}

function querySelectorAllDeep(selector: string): Element[] {
  const roots: Array<Document | ShadowRoot> = [document];
  for (const el of allElements()) if (el.shadowRoot) roots.push(el.shadowRoot);
  try {
    return roots.flatMap((r) => Array.from(r.querySelectorAll(selector)));
  } catch {
    throw new Error(`INVALID_PARAMS: invalid CSS selector ${JSON.stringify(selector)}`);
  }
}

/** Text directly inside el (its own text nodes), not its descendants'. */
function ownText(el: Element): string {
  return Array.from(el.childNodes)
    .filter((n) => n.nodeType === Node.TEXT_NODE)
    .map((n) => n.textContent ?? '')
    .join(' ');
}

/** Drop matches that contain another match — keep the innermost element. */
function innermost(els: Element[]): Element[] {
  return els.filter((el) => !els.some((o) => o !== el && el.contains(o)));
}

function describeTarget(t: Target): string {
  return JSON.stringify(t);
}

/** A container is no control: its name is page text, read block by block. */
const shownName = (el: Element): string => accessibleName(el, !isInteractive(el));

/** Part of a secret split over elements: the snapshot prints only the redacted whole (R52). */
function isSecretPiece(el: Element, patterns: RegExp[]): boolean {
  if (isInteractive(el)) return false;
  for (let a = el.parentElement; a && (a.textContent ?? '').length <= SPLIT_PROBE_CHARS; a = a.parentElement)
    if (splitSecret(a, patterns)) return true;
  return false;
}

function candidateLine(el: Element): string {
  const name = redactClip(shownName(el), 40);
  const suffix = name ? ` "${name}"` : '';
  return `[ref=${registerRef(el)}] ${ariaRole(el)}${suffix}`;
}

export function findTarget(t: Target): Element[] {
  if (t.selector) return querySelectorAllDeep(t.selector);
  const exact = t.exact !== false;
  const all = allElements();
  const pool = t.role ? all.filter((el) => roleMatches(el, t.role!)) : all.filter(isInteractive);
  let found = pool.filter(
    (el) =>
      (t.name === undefined || textMatches(accessibleName(el), t.name, exact)) &&
      (t.text === undefined || textMatches(el.textContent ?? '', t.text, exact)),
  );
  // plain-text target with no interactive hit: elements whose OWN text matches
  // (SPA cards/rows clickable through JS listeners carry no role/onclick)
  if (found.length === 0 && !t.role && t.name === undefined && t.text !== undefined) {
    const text = t.text;
    found = all.filter((el) => textMatches(ownText(el), text, exact));
  }
  return dropHostsOfMatches(t.role ? found : innermost(found));
}

/** A web-component host and the control inside its own shadow root are one widget: keep the inner one (R24). */
function dropHostsOfMatches(els: Element[]): Element[] {
  const inShadowOf = (el: Element): Element | null => {
    const root = el.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  };
  const hosts = new Set(els.map(inShadowOf).filter((h): h is Element => h !== null));
  return els.filter((el) => !hosts.has(el));
}

export type Picked = { kind: 'none' } | { kind: 'one'; el: Element } | { kind: 'ambiguous'; visible: Element[] };

/** Visible matches win; several visible = ambiguous; only hidden ones -> the first (pre-checks report it). */
export function pick(found: Element[]): Picked {
  const visible = found.filter(isVisible);
  if (visible.length > 1) return { kind: 'ambiguous', visible };
  if (visible.length === 1) return { kind: 'one', el: visible[0]! };
  return found.length > 0 ? { kind: 'one', el: found[0]! } : { kind: 'none' };
}

export function ambiguousError(t: Target, visible: Element[]): Error {
  const listed = visible.slice(0, MAX_LISTED).map(candidateLine).join(', ');
  const more = visible.length > MAX_LISTED ? ` (+${visible.length - MAX_LISTED} more)` : '';
  return new Error(`AMBIGUOUS_TARGET: ${visible.length} elements match ${describeTarget(t)}: ${listed}${more}`);
}

/** Current matches without throwing on absence — for waits. A stale/unknown ref = no match. */
export function matchesNow(ref: string | undefined, target: Target | undefined): Element[] {
  if (target) return findTarget(target);
  try {
    return [resolveRef(ref ?? '')];
  } catch {
    return [];
  }
}

/** Resolve the {ref} | {target} params of a page action to exactly one element. */
export function resolveElement(p: Record<string, unknown>): Element {
  if (p.target === undefined || p.target === null) {
    if (typeof p.ref !== 'string' || !p.ref) throw new Error('INVALID_PARAMS: pass ref or target');
    return resolveRef(p.ref);
  }
  const parsed = targetSchema.safeParse(p.target);
  if (!parsed.success) throw new Error(`INVALID_PARAMS: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  const t = parsed.data;
  const picked = pick(findTarget(t));
  if (picked.kind === 'none') throw new Error(`ELEMENT_NOT_FOUND: nothing matches ${describeTarget(t)}`);
  if (picked.kind === 'ambiguous') throw ambiguousError(t, picked.visible);
  // a hidden-only match is handed over so the pre-checks report ELEMENT_NOT_VISIBLE
  return picked.el;
}

export const MAX_FOUND = 50;

export interface FoundElement {
  ref: string;
  role: string;
  name: string;
  rect: { x: number; y: number; w: number; h: number };
  visible: boolean;
  inViewport: boolean;
  /** on screen, but another element (overlay, modal) is on top: a click fails ELEMENT_OBSCURED (R44) */
  covered: boolean;
}

/** Every match of a target (R15, D64) — `[]` when none; the agent picks, nothing is acted on. */
export function findAll(p: Record<string, unknown>, patterns: RegExp[]): { total: number; matches: FoundElement[] } {
  const parsed = targetSchema.safeParse(p.target);
  if (!parsed.success) throw new Error(`INVALID_PARAMS: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  // visible first, by the same test click's pre-check uses — a hidden-first list is useless on link-heavy pages (dogfood)
  const shown = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    return (
      r.width > 0 &&
      r.height > 0 &&
      (typeof el.checkVisibility !== 'function' || el.checkVisibility({ visibilityProperty: true }))
    );
  };
  const found = findTarget(parsed.data)
    .map((el) => ({ el, vis: shown(el) }))
    .sort((a, b) => Number(b.vis) - Number(a.vis));
  const posOf = makeViewPos({ occlusion: true });
  const matches = found.slice(0, MAX_FOUND).map(({ el, vis }) => {
    const r = el.getBoundingClientRect();
    const pos = posOf(el);
    return {
      ref: registerRef(el),
      role: ariaRole(el),
      name: isSecretPiece(el, patterns) ? '[REDACTED]' : redactText(shownName(el), patterns).slice(0, 80),
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      visible: vis,
      inViewport: pos === 'in' || pos === 'covered',
      covered: pos === 'covered',
    };
  });
  return { total: found.length, matches };
}
