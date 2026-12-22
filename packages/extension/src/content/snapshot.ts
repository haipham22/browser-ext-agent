import { isSensitiveInput, maskInputValue, redactText, matchesBlockedSelector } from './redact.js';
import { isBlockedUrl } from '@haipham22/browser-ext-agent-shared';
import { registerRef } from './refs.js';
import { verticalLines } from './inner-scroll-lines.js';
import { applyBudget, makeViewPos, sideLines, viewportFilter, type SnapshotEntry } from './snapshot-scope.js';
import { accessibleName, ariaRole, isInteractive as isInteractiveEl, isVisible, oneLine } from './a11y.js';

const TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'template']);
// Intermediate containers are printed so the agent sees the TREE (which group holds which button)
const STRUCTURAL_TAGS = new Set([
  'nav',
  'header',
  'footer',
  'main',
  'aside',
  'form',
  'table',
  'ul',
  'ol',
  'details',
  'section',
]);
/** containers worth expanding or scrolling to by ref */
const REF_CONTAINER_TAGS = new Set(['form', 'table', 'details']);
const MAX_TEXT = 80;
/** Page text cut at MAX_TEXT says so; names stay bare because agents copy them into targets. */
const clip = (s: string): string => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}…` : s);
const ARIA_LABEL = 'aria-label';
const TEXT_LEAF_TAGS = new Set(['p', 'li', 'span']);
// No depth cap: modern sites nest 40+ levels (tinhte 16, Facebook 40) and a
// fixed cap silently drops content per-site. Guard total work instead —
// only interactive/text-bearing nodes print, so depth itself costs no noise.
const MAX_NODES = 100_000;
let visited = 0;
/** Max entries per snapshot page — agent paginates via offset. */
export const SNAPSHOT_PAGE_SIZE = 200;

export interface SnapshotLine {
  depth: number;
  line: string;
}

type SnapshotConfig = {
  blockedSelectors: string[];
  sensitivePatterns: RegExp[];
  blockedDomains?: string[];
};

function formatFrameLine(f: HTMLIFrameElement, tag: string, depth: number, blockedDomains?: string[]): string {
  // its content lives in another document: point the agent at browser_frames (R6)
  const label = oneLine(f.title || f.name || '');
  let src = f.getAttribute('src') ?? (f.hasAttribute('srcdoc') ? 'srcdoc' : '');
  try {
    if (src && src !== 'srcdoc') src = new URL(src, location.href).href.split('?')[0]!;
  } catch {
    // relative junk -> keep as written
  }
  // a blocked frame's address is not shown either (A3)
  if (src && src !== 'srcdoc' && isBlockedUrl(src, blockedDomains)) src = '[blocked domain]';
  const labelPart = label ? ` "${label.slice(0, MAX_TEXT)}"` : '';
  const srcPart = src ? ` src=${src.slice(0, MAX_TEXT)}` : '';
  return `${'  '.repeat(depth)}- ${tag}${labelPart}${srcPart} (content: browser_frames -> frameId)`;
}

function rendersShadowOutsideBox(el: Element): boolean {
  if (!el.shadowRoot) return false;
  const s = getComputedStyle(el);
  return s.display !== 'none' && s.visibility === 'visible';
}

const BUTTON_INPUT_TYPES = new Set(['submit', 'button', 'reset', 'image']);

function directTextOf(el: Element, patterns: RegExp[]): string {
  const raw = el.hasAttribute(ARIA_LABEL)
    ? el.getAttribute(ARIA_LABEL)!
    : oneLine(
        Array.from(el.childNodes)
          .filter((n) => n.nodeType === 3)
          .map((n) => n.textContent ?? '')
          .join(' '),
      );
  return redactText(raw, patterns);
}

const SPLIT_PROBE_CHARS = 2000;

/**
 * R52: the smallest element whose text matches a sensitive pattern only as a whole — `<span>sk-</span><span>SSS…</span>`,
 * a card number in four <b>s — printed its pieces on child lines, the secret readable across them.
 */
function splitSecret(el: Element, patterns: RegExp[]): boolean {
  const t = el.textContent ?? '';
  const matches = (s: string): boolean => s.trim() !== '' && redactText(s, patterns) !== s;
  if (t.length > SPLIT_PROBE_CHARS || !matches(t)) return false;
  for (const n of el.childNodes) {
    if (n.nodeType === Node.TEXT_NODE && matches(n.textContent ?? '')) return false;
    if (n instanceof Element && matches(n.textContent ?? '')) return false;
  }
  return true;
}

function shouldSkipEmptyLeaf(el: Element, tag: string, text: string, suppressText: boolean): boolean {
  // element already printed a name -> only drop truly empty leaf descendants
  if (!suppressText || el.children.length > 0 || text) return false;
  return !STRUCTURAL_TAGS.has(tag) && !TEXT_TAGS.has(tag) && !TEXT_LEAF_TAGS.has(tag);
}

const inputHoldsText = (el: HTMLInputElement): boolean =>
  !BUTTON_INPUT_TYPES.has(el.type) && el.type !== 'checkbox' && el.type !== 'radio';

function selectedState(el: HTMLSelectElement): string {
  // the chosen option is page text, not something the user typed — show it so a form can be verified (R33)
  const chosen = Array.from(el.selectedOptions)
    .map((o) => oneLine(o.label || o.text))
    .filter(Boolean);
  const quoted = chosen.map((c) => `"${c.slice(0, 40)}"`).join(', ');
  return quoted ? ` (selected: ${quoted})` : '';
}

function inputState(el: HTMLInputElement): string {
  // a button input's value is its label (already the name), not user data
  if (BUTTON_INPUT_TYPES.has(el.type)) return '';
  // the value of a box is a constant ("on"), its state is what the agent verifies against
  if (el.type === 'checkbox' || el.type === 'radio') return el.checked ? ' (checked)' : '';
  const value = el.value ? ` value=${maskInputValue(el.value)}` : '';
  return el.required ? `${value} (required)` : value;
}

function controlState(el: Element, blockedSelectors: string[]): string {
  if (el instanceof HTMLInputElement) return inputState(el);
  if (el instanceof HTMLTextAreaElement && el.value) return ` value=${maskInputValue(el.value)}`;
  if (el instanceof HTMLSelectElement && !matchesBlockedSelector(el, blockedSelectors)) return selectedState(el);
  return el.getAttribute('aria-checked') === 'true' ? ' (checked)' : '';
}

/** What a click or typing would refuse with ELEMENT_DISABLED. */
function availability(el: Element): string {
  if (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') return ' (disabled)';
  const isText = el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && inputHoldsText(el));
  return isText && el.readOnly ? ' (read-only)' : '';
}

function formatInteractiveLine(
  el: Element,
  depth: number,
  config: SnapshotConfig,
): { line: string; suppressChildren: boolean } {
  const ref = registerRef(el);
  const name = accessibleName(el);
  const label = name ? ` "${redactText(name, config.sensitivePatterns).slice(0, MAX_TEXT)}"` : '';
  const masked =
    el instanceof HTMLInputElement && (isSensitiveInput(el) || matchesBlockedSelector(el, config.blockedSelectors));
  // role + label are page text, not the secret — a masked field keeps them so the agent can target it
  const state = (masked ? ' [masked sensitive field]' : controlState(el, config.blockedSelectors)) + availability(el);
  return {
    line: `${'  '.repeat(depth)}- [ref=${ref}] ${ariaRole(el)}${label}${state}`,
    suppressChildren: !masked && !!name,
  };
}

function formatStructuralLine(el: Element, tag: string, pad: string): string {
  const label = oneLine(el.getAttribute(ARIA_LABEL) ?? '');
  const suffix = label ? ` "${label.slice(0, MAX_TEXT)}"` : '';
  const ref = REF_CONTAINER_TAGS.has(tag) ? `[ref=${registerRef(el)}] ` : '';
  return `${pad}- ${ref}${tag}${suffix}`;
}

function textLeafWords(el: Element, tag: string, text: string): string {
  // a paragraph keeps the words of its inline links/code ("methods (e.g., , , etc.)" lost them, R29)
  // ...but only when it has words of its own: a <p> that just wraps a link printed it twice (dogfood round 2)
  const isProse = tag === 'p' || (tag === 'li' && !el.querySelector('ul, ol, div, p, table, pre'));
  if (isProse && text.trim() !== '') return el.textContent ?? '';
  if (text) return text;
  return el.children.length === 0 ? (el.textContent ?? '') : '';
}

function formatNonInteractiveLine(
  el: Element,
  tag: string,
  depth: number,
  text: string,
  patterns: RegExp[],
): string | null {
  const pad = '  '.repeat(depth);
  if (STRUCTURAL_TAGS.has(tag)) return formatStructuralLine(el, tag, pad);
  if (TEXT_TAGS.has(tag)) {
    // a heading's words include its inline links/code (MDN "Relationship of <code>flexbox</code> to …", dogfood r2)
    const h = redactText(oneLine(el.textContent ?? ''), patterns);
    return h ? `${pad}- ${tag} "${clip(h)}"` : null;
  }
  if (TEXT_LEAF_TAGS.has(tag)) {
    const t = redactText(oneLine(textLeafWords(el, tag, text)), patterns);
    return hasWords(t) ? `${pad}- "${clip(t)}"` : null;
  }
  return hasWords(text) ? `${pad}- "${clip(oneLine(text))}"` : null;
}

/** "( )", "|", "·" separators are layout, not content (R34) */
function hasWords(t: string): boolean {
  return /[\p{L}\p{N}]/u.test(t);
}

/** A code block is ONE line: MDN printed every token of a sample as its own entry (4904 entries, R29). */
function formatCodeLine(el: Element, depth: number, patterns: RegExp[]): string | null {
  const raw = el.textContent ?? '';
  const lines = raw.split('\n').filter((l) => l.trim()).length;
  const t = redactText(oneLine(raw), patterns);
  if (!t) return null;
  const count = lines > 1 ? ` (${lines} lines)` : '';
  return `${'  '.repeat(depth)}- code "${clip(t)}"${count}`;
}

/** A frame or a code block is one line and is never walked into; null = leave it out, undefined = an ordinary element. */
function formatClosedLine(el: Element, tag: string, depth: number, config: SnapshotConfig): string | null | undefined {
  if (tag === 'pre') return formatCodeLine(el, depth, config.sensitivePatterns);
  if (tag !== 'iframe' && tag !== 'frame') return undefined;
  // invisible ad/tracking frames (opacity 0, 1-2 px) filled 45% of a mobile viewport outline (dogfood)
  const r = el.getBoundingClientRect();
  if (r.width <= 2 || r.height <= 2 || el.checkVisibility?.({ opacityProperty: true }) === false) return null;
  return formatFrameLine(el as HTMLIFrameElement, tag, depth, config.blockedDomains);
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
  lines.push(...vertical.lines);
  lines.push(...sideLines(side));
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

  const walk = (el: Element, depth: number, suppressText = false): void => {
    if (++visited > MAX_NODES) return;
    // a role=status live region is ONE line with its text: it carries the toast that confirms an action
    // ("Order placed"); an empty one (idle spinner slot) prints nothing (dogfood r4, was dropped whole)
    if (el.getAttribute('role') === 'status') {
      const t = isVisible(el) ? redactText(oneLine(el.textContent ?? ''), config.sensitivePatterns) : '';
      if (hasWords(t)) push(el, depth, `${'  '.repeat(depth)}- status "${clip(t)}"`);
      return;
    }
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

    if (isInteractiveEl(el)) {
      const { line, suppressChildren } = formatInteractiveLine(el, depth, config);
      push(el, depth, line);
      // an editor / button whose text holds a split secret: its name is redacted, its text pieces must not print
      const split = hideText === 0 && splitSecret(el, config.sensitivePatterns);
      if (split) hideText++;
      walkChildren(el, depth + 1, suppressChildren);
      if (split) hideText--;
      return;
    }

    if (hideText > 0) {
      walkChildren(el, depth, suppressText);
      return;
    }
    if (splitSecret(el, config.sensitivePatterns)) {
      const t = redactText(oneLine(el.textContent ?? ''), config.sensitivePatterns);
      push(el, depth, `${'  '.repeat(depth)}- "${clip(t)}"`);
      hideText++;
      walkChildren(el, depth + 1, true);
      hideText--;
      return;
    }
    const text = directTextOf(el, config.sensitivePatterns);
    if (shouldSkipEmptyLeaf(el, tag, text, suppressText)) return;
    const line = formatNonInteractiveLine(el, tag, depth, text, config.sensitivePatterns);
    if (line) push(el, depth, line);
    walkChildren(el, line ? depth + 1 : depth, suppressText);
  };

  walk(root ?? document.body, 0);
  if (root) {
    const { lines, truncated } = applyBudget(entries, limit);
    return { outline: lines.join('\n'), total: entries.length, nextOffset: null, scope: 'subtree', truncated };
  }
  return scope === 'viewport' ? viewportSnapshot(entries, limit) : pagedSnapshot(entries, offset, limit);
}
