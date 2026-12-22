import {
  isSensitiveInput,
  maskInputValue,
  redactText,
  matchesBlockedSelector,
} from './redact.js';
import { isBlockedUrl } from '@haipham22/browser-ext-agent-shared';
import { registerRef } from './refs.js';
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
const MAX_TEXT = 80;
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

function shouldSkipEmptyLeaf(el: Element, tag: string, text: string, suppressText: boolean): boolean {
  // element already printed a name -> only drop truly empty leaf descendants
  if (!suppressText || el.children.length > 0 || text) return false;
  return !STRUCTURAL_TAGS.has(tag) && !TEXT_TAGS.has(tag) && !TEXT_LEAF_TAGS.has(tag);
}

function formatInteractiveLine(
  el: Element,
  tag: string,
  depth: number,
  config: SnapshotConfig,
): { line: string; suppressChildren: boolean } {
  const ref = registerRef(el);
  const role = ariaRole(el);
  let line = `- [ref=${ref}] ${role}`;
  const name = accessibleName(el);
  if (name) line += ` "${redactText(name, config.sensitivePatterns).slice(0, MAX_TEXT)}"`;
  let masked = false;
  if (el instanceof HTMLInputElement) {
    if (isSensitiveInput(el) || matchesBlockedSelector(el, config.blockedSelectors)) {
      masked = true;
      // role + label are page text, not the secret — keep them so the agent can target the field
      line = `- [ref=${ref}] ${role}${name ? ` "${redactText(name, config.sensitivePatterns).slice(0, MAX_TEXT)}"` : ''} [masked sensitive field]`;
    } else if (BUTTON_INPUT_TYPES.has(el.type)) {
      // a button input's value is its label (already the name), not user data
    } else if (el.type === 'checkbox' || el.type === 'radio') {
      // the value of a box is a constant ("on"), its state is what the agent verifies against
      if (el.checked) line += ' (checked)';
    } else {
      if (el.value) line += ` value=${maskInputValue(el.value)}`;
      if (el.required) line += ' (required)';
    }
  } else if (el instanceof HTMLTextAreaElement && el.value) {
    line += ` value=${maskInputValue(el.value)}`;
  } else if (el instanceof HTMLSelectElement && !matchesBlockedSelector(el, config.blockedSelectors)) {
    // the chosen option is page text, not something the user typed — show it so a form can be verified (R33)
    const chosen = Array.from(el.selectedOptions).map((o) => oneLine(o.label || o.text)).filter(Boolean);
    if (chosen.length) line += ` (selected: ${chosen.map((c) => `"${c.slice(0, 40)}"`).join(', ')})`;
  } else if (el.getAttribute('aria-checked') === 'true') {
    line += ' (checked)';
  }
  return { line: '  '.repeat(depth) + line, suppressChildren: !masked && !!name };
}

function formatNonInteractiveLine(
  el: Element,
  tag: string,
  depth: number,
  text: string,
  patterns: RegExp[],
): string | null {
  const pad = '  '.repeat(depth);
  if (STRUCTURAL_TAGS.has(tag)) {
    const shallow = oneLine(el.getAttribute(ARIA_LABEL) ?? '');
    const suffix = shallow ? ` "${shallow.slice(0, MAX_TEXT)}"` : '';
    if (tag === 'form' || tag === 'table' || tag === 'details') {
      return `${pad}- [ref=${registerRef(el)}] ${tag}${suffix}`;
    }
    return `${pad}- ${tag}${suffix}`;
  }
  if (TEXT_TAGS.has(tag)) {
    // a heading's words include its inline links/code (MDN "Relationship of <code>flexbox</code> to …", dogfood r2)
    const h = redactText(oneLine(el.textContent ?? ''), patterns);
    return h ? `${pad}- ${tag} "${h.slice(0, MAX_TEXT)}"` : null;
  }
  if (TEXT_LEAF_TAGS.has(tag)) {
    // a paragraph keeps the words of its inline links/code ("methods (e.g., , , etc.)" lost them, R29)
    // ...but only when it has words of its own: a <p> that just wraps a link printed it twice (dogfood round 2)
    const prose = (tag === 'p' || (tag === 'li' && !el.querySelector('ul, ol, div, p, table, pre'))) && text.trim() !== '';
    const ownText = prose ? (el.textContent ?? '') : text || (el.children.length === 0 ? (el.textContent ?? '') : '');
    const t = redactText(oneLine(ownText), patterns);
    return hasWords(t) ? `${pad}- "${t.slice(0, MAX_TEXT)}"` : null;
  }
  return hasWords(text) ? `${pad}- "${oneLine(text.slice(0, MAX_TEXT))}"` : null;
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
  return t ? `${'  '.repeat(depth)}- code "${t.slice(0, MAX_TEXT)}"${lines > 1 ? ` (${lines} lines)` : ''}` : null;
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

export function buildSnapshot(
  config: {
    sensitivePatterns: RegExp[];
    blockedSelectors: string[];
    blockedDomains?: string[];
  },
  opts: SnapshotOptions = {},
): {
  outline: string;
  total: number;
  nextOffset: number | null;
  scope?: SnapshotScope | 'subtree';
  omittedAbove?: number;
  omittedBelow?: number;
  omittedCovered?: number;
  omittedSide?: number;
  truncated?: number;
} {
  const { offset = 0, limit = SNAPSHOT_PAGE_SIZE, scope = 'viewport', root } = opts;
  const entries: SnapshotEntry[] = [];
  const viewPos = makeViewPos({ occlusion: true });
  const push = (el: Element, depth: number, line: string): void => {
    entries.push({ depth, line, el, pos: scope === 'viewport' && !root ? viewPos(el) : 'in' });
  };
  visited = 0;

  // depth = OUTLINE depth (printed ancestors), not DOM depth: an unprinted wrapper adds no indent,
  // so indentation stays cheap and scope/budget parentage is exact (D61 dogfood fix)
  const walkChildren = (el: Element, depth: number, suppress: boolean): void => {
    // open shadow roots render the component (R1: same scope the locator searches);
    // slotted light children are still reached via el.children
    if (el.shadowRoot) for (const child of el.shadowRoot.children) walk(child, depth, suppress);
    for (const child of el.children) walk(child, depth, suppress);
  };

  const walk = (el: Element, depth: number, suppressText = false): void => {
    if (++visited > MAX_NODES) return;
    // live regions (role=status) are transient spinners/announcements — noise
    if (el.getAttribute('role') === 'status') return;
    const tag = el.tagName.toLowerCase();
    if (SKIP_TAGS.has(tag)) return;
    if (!isVisible(el)) {
      // a 0x0 custom-element host still renders its shadow tree (MDN's search <dialog> in the top layer, dogfood)
      if (rendersShadowOutsideBox(el)) walkChildren(el, depth, suppressText);
      return;
    }

    if (tag === 'iframe' || tag === 'frame') {
      // invisible ad/tracking frames (opacity 0, 1-2 px) filled 45% of a mobile viewport outline (dogfood)
      const r = el.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2 || el.checkVisibility?.({ opacityProperty: true }) === false) return;
      push(el, depth, formatFrameLine(el as HTMLIFrameElement, tag, depth, config.blockedDomains));
      return;
    }

    if (tag === 'pre') {
      const line = formatCodeLine(el, depth, config.sensitivePatterns);
      if (line) push(el, depth, line);
      return;
    }

    if (isInteractiveEl(el)) {
      const { line, suppressChildren } = formatInteractiveLine(el, tag, depth, config);
      push(el, depth, line);
      walkChildren(el, depth + 1, suppressChildren);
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
  if (scope === 'viewport') {
    const { kept, above, below, covered, side } = viewportFilter(entries);
    const { lines, truncated } = applyBudget(kept, limit);
    if (above) lines.unshift(`↑ ${above} omitted above (scroll up, or scope:"full")`);
    if (below) lines.push(`↓ ${below} omitted below (scroll down, or scope:"full")`);
    lines.push(...sideLines(side));
    if (covered) lines.push(`⊘ ${covered} covered by another element (overlay: close it; sticky header: scroll) — or scope:"full"`);
    return {
      outline: lines.join('\n'),
      total: entries.length,
      nextOffset: null,
      scope,
      omittedAbove: above,
      omittedBelow: below,
      omittedCovered: covered,
      omittedSide: side.length,
      truncated,
    };
  }
  // offset pagination: walk the full DOM before slicing so refs stay stable,
  // and the agent fetches the next page by offset (independent of scroll position)
  const total = entries.length;
  const page = entries.slice(offset, offset + limit).map((e) => e.line);
  const nextOffset = offset + limit < total ? offset + limit : null;
  // a later page starts mid-tree: print the parents of its first entry so it still reads as a tree (R29)
  if (offset > 0 && entries[offset]) {
    const parents: string[] = [];
    let d = entries[offset]!.depth;
    for (let i = offset - 1; i >= 0 && d > 0; i--) {
      if (entries[i]!.depth < d) {
        parents.unshift(entries[i]!.line);
        d = entries[i]!.depth;
      }
    }
    if (parents.length) page.unshift(`(context — parents of entry ${offset + 1}:)`, ...parents, '(page:)');
  }
  return { outline: page.join('\n'), total, nextOffset, scope };
}
