import { ariaRole, oneLine } from './a11y.js';
import { registerRef } from './refs.js';

/**
 * R48: entries above/below the viewport that sit in a vertical inner scroller (sidebar, chat list, modal
 * body) come back by scrolling THAT box, not the page — they get a marker with its ref, like sideways ones.
 */
const MAX_BOX_LINES = 3;

type Dir = 'up' | 'down';

function scrollsVertically(a: Element, cache: Map<Element, boolean>): boolean {
  let v = cache.get(a);
  if (v === undefined) {
    v = a.scrollHeight > a.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(a).overflowY);
    cache.set(a, v);
  }
  return v;
}

/** The nearest inner box that scrolls `dir` towards el; null = only the page scroll reaches it. */
function innerScroller(el: Element, dir: Dir, cache: Map<Element, boolean>): Element | null {
  const r = el.getBoundingClientRect();
  for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
    if (!scrollsVertically(a, cache)) continue;
    const c = a.getBoundingClientRect();
    // past the box edge, wholly or partly (a sliver cut by the edge belongs to the box, not the page — R57)
    if (dir === 'down' && r.bottom > c.bottom + 1 && a.scrollTop + a.clientHeight < a.scrollHeight - 1) return a;
    if (dir === 'up' && r.top < c.top - 1 && a.scrollTop > 0) return a;
  }
  return null;
}

/** `nav "Orders"`: the box line's own words, since its ref is not printed on it (dogfood r4) */
export function boxLabel(box: Element): string {
  // a box's text is its whole list: only an explicit label names it
  const name = oneLine(box.getAttribute('aria-label') ?? box.getAttribute('title') ?? '').slice(0, 40);
  return name ? `${ariaRole(box)} "${name}"` : ariaRole(box);
}

/** Page-level counts plus one line per inner box and direction, each with the call that reveals it. */
export function verticalLines(
  above: Element[],
  below: Element[],
): { pageAbove: number; pageBelow: number; lines: string[] } {
  const cache = new Map<Element, boolean>();
  const groups: Array<{ box: Element; dir: Dir; n: number }> = [];
  let pageAbove = 0;
  let pageBelow = 0;
  // R57: "scroll down" on a page that cannot scroll further was a dead end (overflow:hidden text, a closed sheet)
  const pageHeight = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);
  const pageCan = { up: window.scrollY > 0, down: window.scrollY + window.innerHeight < pageHeight - 1 };
  let unreachable = 0;
  for (const [dir, els] of [
    ['up', above],
    ['down', below],
  ] as const) {
    for (const el of els) {
      const box = innerScroller(el, dir, cache);
      if (!box) {
        if (!pageCan[dir]) unreachable++;
        else if (dir === 'up') pageAbove++;
        else pageBelow++;
        continue;
      }
      const g = groups.find((x) => x.box === box && x.dir === dir);
      if (g) g.n++;
      else groups.push({ box, dir, n: 1 });
    }
  }
  groups.sort((a, b) => b.n - a.n);
  const lines = groups.slice(0, MAX_BOX_LINES).map((g) => {
    const args = JSON.stringify({ ref: registerRef(g.box), direction: g.dir });
    return `${g.dir === 'down' ? '↓' : '↑'} ${g.n} ${g.dir === 'down' ? 'below' : 'above'} inside ${boxLabel(g.box)} (browser_scroll ${args}, or scope:"full")`;
  });
  for (const g of groups.slice(MAX_BOX_LINES)) {
    if (g.dir === 'up') pageAbove += g.n;
    else pageBelow += g.n;
  }
  if (unreachable)
    lines.push(
      `⋯ ${unreachable} clipped or hidden off-screen, scrolling does not reach them — scope:"full" lists them`,
    );
  return { pageAbove, pageBelow, lines };
}
