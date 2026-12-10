import {
  isSensitiveInput,
  maskInputValue,
  redactText,
  matchesBlockedSelector,
} from './redact.js';
import { isBlockedUrl } from '@haipham22/browser-ext-agent-shared';
import { registerRef } from './refs.js';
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

export function buildSnapshot(
  config: {
    sensitivePatterns: RegExp[];
    blockedSelectors: string[];
    blockedDomains?: string[];
  },
  offset = 0,
  limit = SNAPSHOT_PAGE_SIZE,
): {
  outline: string;
  total: number;
  nextOffset: number | null;
} {
  const lines: string[] = [];
  visited = 0;

  const walk = (el: Element, depth: number, suppressText = false): void => {
    if (++visited > MAX_NODES) return;
    // live regions (role=status) are transient spinners/announcements — noise
    if (el.getAttribute('role') === 'status') return;
    if (SKIP_TAGS.has(el.tagName.toLowerCase())) return;
    if (!isVisible(el)) return;

    const tag = el.tagName.toLowerCase();
    if (tag === 'iframe' || tag === 'frame') {
      // its content lives in another document: point the agent at browser_frames (R6)
      const f = el as HTMLIFrameElement;
      const label = oneLine(f.title || f.name || '');
      let src = f.getAttribute('src') ?? (f.hasAttribute('srcdoc') ? 'srcdoc' : '');
      try {
        if (src && src !== 'srcdoc') src = new URL(src, location.href).href.split('?')[0]!;
      } catch {
        // relative junk -> keep as written
      }
      // a blocked frame's address is not shown either (A3)
      if (src && src !== 'srcdoc' && isBlockedUrl(src, config.blockedDomains)) src = '[blocked domain]';
      lines.push('  '.repeat(depth) + `- ${tag}${label ? ` "${label.slice(0, MAX_TEXT)}"` : ''}${src ? ` src=${src.slice(0, MAX_TEXT)}` : ''} (content: browser_frames -> frameId)`);
      return;
    }
    const isInteractive = isInteractiveEl(el);

    const text = redactText(el.hasAttribute('aria-label')
      ? el.getAttribute('aria-label')!
      : oneLine(Array.from(el.childNodes)
          .filter((n) => n.nodeType === 3)
          .map((n) => n.textContent ?? '')
          .join(' ')), config.sensitivePatterns);

    // element already printed a name -> text-only descendants may overlap, but do NOT drop
    // text: big clickable cards have name=textContent while child text is still needed
    // (e.g. post body would be lost if suppressed); only drop when truly empty
    if (suppressText && !isInteractive && !STRUCTURAL_TAGS.has(tag) &&
        !TEXT_TAGS.has(tag) && tag !== 'p' && tag !== 'li' && tag !== 'span' &&
        el.children.length === 0 && !text) {
      return;
    }

    if (isInteractive) {
      const ref = registerRef(el);
      const role = ariaRole(el);
      let line = `- [ref=${ref}] ${role}`;
      const name = accessibleName(el);
      if (name) line += ` "${redactText(name, config.sensitivePatterns).slice(0, MAX_TEXT)}"`;
      let masked = false;
      if (el instanceof HTMLInputElement) {
        const sensitive = isSensitiveInput(el) ||
          matchesBlockedSelector(el, config.blockedSelectors);
        if (sensitive) {
          masked = true;
          line = `- [ref=${ref}] [masked sensitive field] (${tag})`;
        } else {
          if (el.value) line += ` value=${maskInputValue(el.value)}`;
          if (el.required) line += ' (required)';
        }
      }
      if (el instanceof HTMLTextAreaElement && el.value) {
        line += ` value=${maskInputValue(el.value)}`;
      }
      lines.push('  '.repeat(depth) + line);
      const kids = [...(el.shadowRoot?.children ?? []), ...el.children];
      for (const child of kids) walk(child, depth + 1, !masked && !!name);
      return;
    } else if (STRUCTURAL_TAGS.has(tag)) {
      // group line: agent sees hierarchy; form/table also gets a ref for typing/reading.
      // Structural names use aria-label ONLY — nav/ul textContent is the entire
      // group's content, which would be noisy if printed.
      const shallow = oneLine(el.getAttribute('aria-label') ?? '');
      if (tag === 'form' || tag === 'table' || tag === 'details') {
        const ref = registerRef(el);
        lines.push(
          '  '.repeat(depth) + `- [ref=${ref}] ${tag}${shallow ? ` "${shallow.slice(0, MAX_TEXT)}"` : ''}`,
        );
      } else {
        lines.push('  '.repeat(depth) + `- ${tag}${shallow ? ` "${shallow.slice(0, MAX_TEXT)}"` : ''}`);
      }
    } else if (TEXT_TAGS.has(tag) && text) {
      lines.push(`  ${'  '.repeat(depth)}- ${tag} "${oneLine(text.slice(0, MAX_TEXT))}"`);
    } else if (tag === 'p' || tag === 'li' || tag === 'span') {
      const ownText = text || (el.children.length === 0 ? (el.textContent ?? '') : '');
      const t = redactText(oneLine(ownText), config.sensitivePatterns);
      // a textless span/p/li must still walk its children — containers like HN's
      // span.titleline wrap the whole subtree (early return dropped all titles)
      if (t) lines.push(`  ${'  '.repeat(depth)}- "${t.slice(0, MAX_TEXT)}"`);
    } else if (text) {
      // generic container (div, td, article...) with DIRECT text nodes — the
      // walk never visits text nodes, so print here or the text is lost
      lines.push(`  ${'  '.repeat(depth)}- "${oneLine(text.slice(0, MAX_TEXT))}"`);
    }

    // open shadow roots render the component (R1: same scope the locator searches);
    // slotted light children are still reached via el.children
    if (el.shadowRoot) for (const child of el.shadowRoot.children) walk(child, depth + 1, suppressText);
    for (const child of el.children) walk(child, depth + 1, suppressText);
  };

  walk(document.body, 0);
  // offset pagination: walk the full DOM before slicing so refs stay stable,
  // and the agent fetches the next page by offset (independent of scroll position)
  const total = lines.length;
  const page = lines.slice(offset, offset + limit);
  const nextOffset = offset + limit < total ? offset + limit : null;
  return { outline: page.join('\n'), total, nextOffset };
}
