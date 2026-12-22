import { composedContains, deepElementFromPoint, probePoint } from './hit-test.js';
import { registerRef } from './refs.js';

/**
 * Viewport scope + node budget for snapshots (ROADMAP R12, D61). Idea from
 * alibaba/qz-browser-agent (Apache-2.0), re-implemented: only what the user can
 * see is printed by default, and a too-big tree is cut breadth-first so the
 * agent keeps the page's shape and can expand one cut branch by ref.
 */

const MIN_PROBE_PX = 4;

/** where the element's box sits relative to the viewport; 'none' = no box (display:contents), 'covered' = on screen under an overlay, 'side' = scroll sideways to see it */
export type ViewPos = 'in' | 'above' | 'below' | 'none' | 'off' | 'covered' | 'side';

export interface SnapshotEntry {
  depth: number;
  line: string;
  el: Element;
  pos: ViewPos;
}

type ClipOf = (a: Element) => DOMRect | null;

/** Box of an ancestor that clips its content, null when it does not; cached for the life of the returned function. */
function clipCache(): ClipOf {
  const clips = new Map<Element, DOMRect | null>();
  return (a) => {
    if (!clips.has(a)) {
      const s = getComputedStyle(a);
      clips.set(a, /auto|scroll|hidden|clip/.test(`${s.overflowX} ${s.overflowY}`) ? a.getBoundingClientRect() : null);
    }
    return clips.get(a)!;
  };
}

interface VisibleBox {
  top: number;
  bottom: number;
  left: number;
  right: number;
  /** lowest top edge among the clipping ancestors, 0 without one */
  clipTop: number;
}

/** r intersected with the viewport and every clipping ancestor; empty (bottom <= top or right <= left) when nothing shows. */
function visibleBox(el: Element, r: DOMRect, clipOf: ClipOf): VisibleBox {
  const box: VisibleBox = {
    top: Math.max(r.top, 0),
    bottom: Math.min(r.bottom, window.innerHeight),
    left: Math.max(r.left, 0),
    right: Math.min(r.right, window.innerWidth),
    clipTop: 0,
  };
  for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
    const c = clipOf(a);
    if (!c) continue;
    box.clipTop = Math.max(box.clipTop, c.top);
    box.top = Math.max(box.top, c.top);
    box.bottom = Math.min(box.bottom, c.bottom);
    box.left = Math.max(box.left, c.left);
    box.right = Math.min(box.right, c.right);
  }
  return box;
}

/**
 * A sliver CUT by the viewport/clip edge overlaps its neighbour's inline box — not an overlay (D78);
 * a tiny box shown whole (sr-only 1x1 text) is still probed, or it keeps covered ancestors listed (dogfood).
 */
function isCutSliver(r: DOMRect, width: number, height: number): boolean {
  const cut = r.height - height > 0.5 || r.width - width > 0.5;
  return cut && (height < MIN_PROBE_PX || width < MIN_PROBE_PX);
}

function offscreenPos(r: DOMRect, clipTop: number): ViewPos {
  // nothing scrolls up to a box above the page top (off-screen ad slots at y=-10000): not "omitted above" (dogfood)
  if (r.bottom <= 0 && window.scrollY === 0 && clipTop === 0) return 'off';
  return r.bottom <= clipTop ? 'above' : 'below';
}

/**
 * Position test for one snapshot: the box is intersected with every clipping ancestor
 * (overflow auto/scroll/hidden/clip), so items scrolled out of a sidebar are not "on screen" (R23).
 * Clip boxes are cached per call of makeViewPos — one snapshot.
 * `occlusion`: an on-screen box whose visible centre is hit by an unrelated element (open drawer / modal)
 * is 'covered' — a click there would fail ELEMENT_OBSCURED (R26).
 */
export function makeViewPos(opts: { occlusion?: boolean } = {}): (el: Element) => ViewPos {
  const clipOf = clipCache();
  return (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return 'none';
    const { top, bottom, left, right, clipTop } = visibleBox(el, r, clipOf);
    const height = bottom - top;
    const width = right - left;
    // cut off left/right only: "scroll down" would never bring it back (wide tables lost columns silently)
    if (width < MIN_PROBE_PX && r.width >= MIN_PROBE_PX && (height >= MIN_PROBE_PX || !sideScroller(el))) return 'side';
    if (height <= 0 || width <= 0) return offscreenPos(r, clipTop);
    // a few px left on screen is not something to act on: count it with the off-screen side it belongs to
    if (isCutSliver(r, width, height)) return r.top < top ? 'above' : 'below';
    const p = probePoint(el, { left, right, top, bottom });
    if (!opts.occlusion || !isCovered(el, p.x, p.y)) return 'in';
    // a 1 px screen-reader label is clipped, not under an overlay the agent could close
    return r.width < MIN_PROBE_PX || r.height < MIN_PROBE_PX ? 'off' : 'covered';
  };
}

export interface SideScroll {
  /** null = the page itself scrolls sideways */
  box: Element | null;
  direction: 'left' | 'right';
}

/** The container (or the page) that can be scrolled sideways to reveal el; null when nothing can (off-canvas menus). */
export function sideScroller(el: Element): SideScroll | null {
  const r = el.getBoundingClientRect();
  for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
    if (a.scrollWidth <= a.clientWidth || !/auto|scroll/.test(getComputedStyle(a).overflowX)) continue;
    const c = a.getBoundingClientRect();
    if (r.right > c.right && a.scrollLeft + a.clientWidth < a.scrollWidth - 1) return { box: a, direction: 'right' };
    if (r.left < c.left && a.scrollLeft > 0) return { box: a, direction: 'left' };
  }
  const page = document.documentElement;
  if (r.left >= window.innerWidth - MIN_PROBE_PX && window.scrollX + window.innerWidth < page.scrollWidth - 1)
    return { box: null, direction: 'right' };
  if (r.right <= MIN_PROBE_PX && window.scrollX > 0) return { box: null, direction: 'left' };
  return null;
}

const MAX_SIDE_LINES = 3;

/** One marker line per container and direction, each with the exact call that reveals the rest. */
export function sideLines(cut: Element[]): string[] {
  const groups: Array<SideScroll & { n: number }> = [];
  let unreachable = 0;
  for (const el of cut) {
    const s = sideScroller(el);
    if (!s) {
      unreachable++;
      continue;
    }
    const g = groups.find((x) => x.box === s.box && x.direction === s.direction);
    if (g) g.n++;
    else groups.push({ ...s, n: 1 });
  }
  groups.sort((a, b) => b.n - a.n);
  const lines = groups.slice(0, MAX_SIDE_LINES).map((g) => {
    const args = JSON.stringify({ ...(g.box ? { ref: registerRef(g.box) } : {}), direction: g.direction });
    return `${g.direction === 'right' ? '→' : '←'} ${g.n} cut off to the ${g.direction} (browser_scroll ${args}, or scope:"full")`;
  });
  const rest = groups.slice(MAX_SIDE_LINES).reduce((n, g) => n + g.n, 0);
  if (rest) lines.push(`→ ${rest} more cut off sideways in other containers (scope:"full")`);
  if (unreachable)
    lines.push(
      `⋯ ${unreachable} off-screen sideways, scrolling does not reach them (closed drawer, carousel) — scope:"full" lists them`,
    );
  return lines;
}

function isCovered(el: Element, x: number, y: number): boolean {
  const hit = deepElementFromPoint(x, y);
  if (!hit) return false;
  // a hit on an ancestor = el lets the pointer through (pointer-events:none), not an overlay
  if (composedContains(el, hit) || composedContains(hit, el)) return false;
  return hit.closest('label')?.control !== el;
}

export function viewPos(el: Element): ViewPos {
  return makeViewPos()(el);
}

/** Pop the outline-ancestor stack down to the parent of an entry at `depth`. */
function popTo(stack: number[], entries: SnapshotEntry[], depth: number): void {
  while (stack.length && entries[stack.at(-1)!]!.depth >= depth) stack.pop();
}

/** Keep entries in the viewport plus their ancestors; count what was left out. */
export function viewportFilter(entries: SnapshotEntry[]): {
  kept: SnapshotEntry[];
  above: Element[];
  below: Element[];
  covered: number;
  side: Element[];
} {
  const keep = Array.from({ length: entries.length }, () => false);
  const stack: number[] = [];
  for (const [i, e] of entries.entries()) {
    popTo(stack, entries, e.depth);
    if (e.pos === 'in') {
      keep[i] = true;
      for (let s = stack.length - 1; s >= 0 && !keep[stack[s]!]; s--) keep[stack[s]!] = true;
    }
    stack.push(i);
  }
  const above: Element[] = [];
  const below: Element[] = [];
  let covered = 0;
  const side: Element[] = [];
  const kept: SnapshotEntry[] = [];
  for (const [i, e] of entries.entries()) {
    if (keep[i]) kept.push(e);
    else if (e.pos === 'above') above.push(e.el);
    else if (e.pos === 'covered') covered++;
    else if (e.pos === 'side') side.push(e.el);
    else if (e.pos !== 'off') below.push(e.el);
  }
  return { kept, above, below, covered, side };
}

function withRef(e: SnapshotEntry): string {
  if (e.line.includes('[ref=')) return e.line;
  return e.line.replace('- ', `- [ref=${registerRef(e.el)}] `);
}

/**
 * Breadth-first budget: shallow entries win, so ancestors always survive their
 * descendants. A kept entry that lost descendants gets "(truncated, N more)" and a
 * ref, so the agent can pass it back as `ref` to expand only that branch.
 */
export function applyBudget(entries: SnapshotEntry[], limit: number): { lines: string[]; truncated: number } {
  if (entries.length <= limit) return { lines: entries.map((e) => e.line), truncated: 0 };
  const order = entries.map((_, i) => i).sort((a, b) => entries[a]!.depth - entries[b]!.depth || a - b);
  const keep = new Set(order.slice(0, limit));
  const cut = new Map<number, number>();
  const stack: number[] = [];
  let orphans = 0;
  for (const [i, e] of entries.entries()) {
    popTo(stack, entries, e.depth);
    if (keep.has(i)) {
      stack.push(i);
      continue;
    }
    const parent = stack.at(-1);
    if (parent === undefined) orphans++;
    else cut.set(parent, (cut.get(parent) ?? 0) + 1);
  }
  const lines: string[] = [];
  for (const [i, e] of entries.entries()) {
    if (!keep.has(i)) continue;
    const n = cut.get(i);
    lines.push(n ? `${withRef(e)} (truncated, ${n} more)` : e.line);
  }
  if (orphans) lines.push(`(truncated, ${orphans} more at top level)`);
  return { lines, truncated: entries.length - limit };
}
