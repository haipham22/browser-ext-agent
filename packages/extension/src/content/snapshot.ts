import { redactText } from './redact.js';
import { verticalLines } from './inner-scroll-lines.js';
import { applyBudget, makeViewPos, sideLines, viewportFilter, type SnapshotEntry } from './snapshot-scope.js';
import { isInteractive as isInteractiveEl, isVisible, oneLine, probeText } from './a11y.js';
import {
  SKIP_TAGS,
  MAX_NODES,
  clip,
  rendersShadowOutsideBox,
  directTextOf,
  splitSecret,
  shouldSkipEmptyLeaf,
  formatInteractiveLine,
  formatNonInteractiveLine,
  formatClosedLine,
  hasWords,
  type SnapshotConfig,
} from './snapshot-lines.js';

let visited = 0;

/** Max entries per snapshot page — agent paginates via offset. */
export const SNAPSHOT_PAGE_SIZE = 200;

export interface SnapshotLine {
  depth: number;
  line: string;
}

export type SnapshotScope = 'viewport' | 'full';

export interface SnapshotOptions {
  offset?: number;
  limit?: number;
  /** 'viewport' (default): on-screen nodes + ancestors, BFS budget; 'full': every node, line paging */
  scope?: SnapshotScope;
  /** expand only this subtree (every node under it, BFS budget) */
  root?: Element;
}

export interface Snapshot {
  outline: string;
  total: number;
  nextOffset: number | null;
  scope?: SnapshotScope | 'subtree';
  omittedAbove?: number;
  omittedBelow?: number;
  omittedCovered?: number;
  omittedSide?: number;
  truncated?: number;
}

function viewportSnapshot(entries: SnapshotEntry[], limit: number): Snapshot {
  const { kept, above, below, covered, side } = viewportFilter(entries);
  const { lines, truncated } = applyBudget(kept, limit);
  const vertical = verticalLines(above, below);
  if (vertical.pageAbove) lines.unshift(`↑ ${vertical.pageAbove} omitted above (scroll up, or scope:"full")`);
  if (vertical.pageBelow) lines.push(`↓ ${vertical.pageBelow} omitted below (scroll down, or scope:"full")`);
  lines.push(...vertical.lines, ...sideLines(side));
  if (covered)
    lines.push(`⊘ ${covered} covered by another element (overlay: close it; sticky header: scroll) — or scope:"full"`);
  return {
    outline: lines.join('\n'),
    total: entries.length,
    nextOffset: null,
    scope: 'viewport',
    omittedAbove: above.length,
    omittedBelow: below.length,
    omittedCovered: covered,
    omittedSide: side.length,
    truncated,
  };
}

/** Printed ancestors of entries[index], outermost first. */
function parentLines(entries: SnapshotEntry[], index: number): string[] {
  const parents: string[] = [];
  let depth = entries[index]?.depth ?? 0;
  for (let i = index - 1; i >= 0 && depth > 0; i--) {
    const e = entries[i]!;
    if (e.depth >= depth) continue;
    parents.unshift(e.line);
    depth = e.depth;
  }
  return parents;
}

function pagedSnapshot(entries: SnapshotEntry[], offset: number, limit: number): Snapshot {
  // offset pagination: the full DOM was walked before slicing so refs stay stable,
  // and the agent fetches the next page by offset (independent of scroll position)
  const total = entries.length;
  const page = entries.slice(offset, offset + limit).map((e) => e.line);
  const nextOffset = offset + limit < total ? offset + limit : null;
  // a later page starts mid-tree: print the parents of its first entry so it still reads as a tree (R29)
  const parents = parentLines(entries, offset);
  if (parents.length) page.unshift(`(context — parents of entry ${offset + 1}:)`, ...parents, '(page:)');
  return { outline: page.join('\n'), total, nextOffset, scope: 'full' };
}

export function buildSnapshot(config: SnapshotConfig, opts: SnapshotOptions = {}): Snapshot {
  const { offset = 0, limit = SNAPSHOT_PAGE_SIZE, root } = opts;
  // only the full scope has pages
  const scope = opts.scope ?? (offset > 0 ? 'full' : 'viewport');
  const entries: SnapshotEntry[] = [];
  const viewPos = makeViewPos({ occlusion: true });
  const push = (el: Element, depth: number, line: string): void => {
    entries.push({ depth, line, el, pos: scope === 'viewport' && !root ? viewPos(el) : 'in' });
  };
  visited = 0;

  // depth = OUTLINE depth (printed ancestors), not DOM depth: an unprinted wrapper adds no indent,
  // so indentation stays cheap and scope/budget parentage is exact (D61 dogfood fix)
  // inside a split secret already printed as one redacted line: its text pieces are not printed again (R52)
  let hideText = 0;
  const walkChildren = (el: Element, depth: number, suppress: boolean): void => {
    // open shadow roots render the component (R1: same scope the locator searches);
    // slotted light children are still reached via el.children
    if (el.shadowRoot) for (const child of el.shadowRoot.children) walk(child, depth, suppress);
    for (const child of el.children) walk(child, depth, suppress);
  };

  const redactedText = (el: Element): string => redactText(oneLine(probeText(el)), config.sensitivePatterns);

  // a role=status live region is ONE line with its text: it carries the toast that confirms an action
  // ("Order placed"); an empty one (idle spinner slot) prints nothing (dogfood r4, was dropped whole)
  const pushStatus = (el: Element, depth: number): void => {
    const t = isVisible(el) ? redactedText(el) : '';
    if (hasWords(t)) push(el, depth, `${'  '.repeat(depth)}- status "${clip(t)}"`);
  };

  /** children walked with the split-secret pieces hidden (R52) when `hide` */
  const walkHiding = (el: Element, depth: number, suppress: boolean, hide: boolean): void => {
    if (hide) hideText++;
    walkChildren(el, depth, suppress);
    if (hide) hideText--;
  };

  const walkInteractive = (el: Element, depth: number): void => {
    const { line, suppressChildren } = formatInteractiveLine(el, depth, config);
    push(el, depth, line);
    // an editor / button whose text holds a split secret: its name is redacted, its text pieces must not print
    walkHiding(el, depth + 1, suppressChildren, hideText === 0 && splitSecret(el, config.sensitivePatterns));
  };

  const walkText = (el: Element, tag: string, depth: number, suppressText: boolean): void => {
    if (hideText > 0) return walkChildren(el, depth, suppressText);
    if (splitSecret(el, config.sensitivePatterns)) {
      push(el, depth, `${'  '.repeat(depth)}- "${clip(redactedText(el))}"`);
      return walkHiding(el, depth + 1, true, true);
    }
    const text = directTextOf(el, config.sensitivePatterns);
    if (shouldSkipEmptyLeaf(el, tag, text, suppressText)) return;
    const line = formatNonInteractiveLine(el, tag, depth, text, config.sensitivePatterns);
    if (line) push(el, depth, line);
    walkChildren(el, line ? depth + 1 : depth, suppressText);
  };

  const walk = (el: Element, depth: number, suppressText = false): void => {
    if (++visited > MAX_NODES) return;
    if (el.getAttribute('role') === 'status') return pushStatus(el, depth);
    const tag = el.tagName.toLowerCase();
    if (SKIP_TAGS.has(tag)) return;
    if (!isVisible(el)) {
      // a 0x0 custom-element host still renders its shadow tree (MDN's search <dialog> in the top layer, dogfood)
      if (rendersShadowOutsideBox(el)) walkChildren(el, depth, suppressText);
      return;
    }

    const closed = formatClosedLine(el, tag, depth, config);
    if (closed !== undefined) {
      if (closed) push(el, depth, closed);
      return;
    }

    if (isInteractiveEl(el)) return walkInteractive(el, depth);
    walkText(el, tag, depth, suppressText);
  };

  walk(root ?? document.body, 0);
  if (root) {
    const { lines, truncated } = applyBudget(entries, limit);
    return { outline: lines.join('\n'), total: entries.length, nextOffset: null, scope: 'subtree', truncated };
  }
  return scope === 'viewport' ? viewportSnapshot(entries, limit) : pagedSnapshot(entries, offset, limit);
}
