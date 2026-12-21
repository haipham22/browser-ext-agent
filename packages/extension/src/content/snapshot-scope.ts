import { registerRef } from './refs.js';

/**
 * Viewport scope + node budget for snapshots (ROADMAP R12, D61). Idea from
 * alibaba/qz-browser-agent (Apache-2.0), re-implemented: only what the user can
 * see is printed by default, and a too-big tree is cut breadth-first so the
 * agent keeps the page's shape and can expand one cut branch by ref.
 */

/** where the element's box sits relative to the viewport; 'none' = no box (display:contents) */
export type ViewPos = 'in' | 'above' | 'below' | 'none';

export interface SnapshotEntry {
  depth: number;
  line: string;
  el: Element;
  pos: ViewPos;
}

export function viewPos(el: Element): ViewPos {
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return 'none';
  if (r.bottom <= 0) return 'above';
  if (r.top >= window.innerHeight || r.right <= 0 || r.left >= window.innerWidth) return 'below';
  return 'in';
}

/** Keep entries in the viewport plus their ancestors; count what was left out. */
export function viewportFilter(entries: SnapshotEntry[]): { kept: SnapshotEntry[]; above: number; below: number } {
  const keep = new Array<boolean>(entries.length).fill(false);
  const stack: number[] = [];
  entries.forEach((e, i) => {
    while (stack.length && entries[stack.at(-1)!]!.depth >= e.depth) stack.pop();
    if (e.pos === 'in') {
      keep[i] = true;
      for (let s = stack.length - 1; s >= 0 && !keep[stack[s]!]; s--) keep[stack[s]!] = true;
    }
    stack.push(i);
  });
  let above = 0;
  let below = 0;
  const kept: SnapshotEntry[] = [];
  entries.forEach((e, i) => {
    if (keep[i]) kept.push(e);
    else if (e.pos === 'above') above++;
    else below++;
  });
  return { kept, above, below };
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
  entries.forEach((e, i) => {
    while (stack.length && entries[stack.at(-1)!]!.depth >= e.depth) stack.pop();
    if (keep.has(i)) {
      stack.push(i);
      return;
    }
    const parent = stack.at(-1);
    if (parent === undefined) orphans++;
    else cut.set(parent, (cut.get(parent) ?? 0) + 1);
  });
  const lines: string[] = [];
  entries.forEach((e, i) => {
    if (!keep.has(i)) return;
    const n = cut.get(i);
    lines.push(n ? `${withRef(e)} (truncated, ${n} more)` : e.line);
  });
  if (orphans) lines.push(`(truncated, ${orphans} more at top level)`);
  return { lines, truncated: entries.length - limit };
}
