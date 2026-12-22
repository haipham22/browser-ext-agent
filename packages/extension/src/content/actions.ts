import { resolveElement } from './locate.js';
import { isBlockedUrl } from '@haipham22/browser-ext-agent-shared';
import { prepareTarget } from './target.js';
import { registerRef } from './refs.js';
import { verifyTyped } from './type-verify.js';
import { isSensitiveInput, matchesBlockedSelector, redactText } from './redact.js';

const MASK_CLASS = 'bea-blur-secret';
// hidden, not blurred: a 10 px blur left headings of a blocked frame readable (dogfood)
const MASK_STYLE = 'opacity:0 !important;transition:none !important;animation:none !important;';

function collectSensitiveElements(blockedSelectors: string[]): Element[] {
  const out: Element[] = [];
  for (const el of Array.from(document.querySelectorAll('input, textarea'))) {
    if (el instanceof HTMLInputElement && isSensitiveInput(el)) {
      out.push(el);
      continue;
    }
    if (matchesBlockedSelector(el, blockedSelectors)) out.push(el);
  }
  return out;
}

/** D8: mask sensitive fields before captureVisibleTab, then unmask. */
const NON_TEXT_INPUTS = new Set([
  'checkbox',
  'radio',
  'submit',
  'button',
  'reset',
  'image',
  'file',
  'range',
  'color',
  'hidden',
]);

export function prepareScreenshot(
  blockedSelectors: string[],
  blockedDomains: string[] = [],
  patterns: RegExp[] = [],
): number {
  for (const el of collectSensitiveElements(blockedSelectors)) {
    el.classList.add(MASK_CLASS);
  }
  // text the snapshot redacts must not be readable in the picture either
  if (patterns.length && document.body) {
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = texts.nextNode(); n; n = texts.nextNode()) {
      const t = n.textContent ?? '';
      if (t.trim() && redactText(t, patterns) !== t) n.parentElement?.classList.add(MASK_CLASS);
    }
  }
  // a frame on a blocked domain renders into this page's pixels: snapshots hide it, so must the capture (dogfood)
  for (const f of document.querySelectorAll('iframe, frame')) {
    const src = (f as HTMLIFrameElement).src;
    if (src && isBlockedUrl(src, blockedDomains)) f.classList.add(MASK_CLASS);
  }
  const style = document.createElement('style');
  style.id = 'bea-mask-style';
  style.textContent = `.${MASK_CLASS} { ${MASK_STYLE} }`;
  document.head.appendChild(style);
  return document.querySelectorAll(`.${MASK_CLASS}`).length;
}

export function finishScreenshot(): void {
  document.getElementById('bea-mask-style')?.remove();
  for (const el of document.querySelectorAll(`.${MASK_CLASS}`)) {
    el.classList.remove(MASK_CLASS);
  }
}

// ---- click / type / scroll / wait_for ----

/** Synthetic click after the R2 pre-checks (visible, enabled, not covered). p = {ref} | {target}. */
export function clickElement(p: Record<string, unknown>): unknown {
  const { el } = prepareTarget(p, { checkOcclusion: true });
  // report the ref so a semantic target can be followed up cheaply
  const ref = registerRef(el);
  if (el instanceof HTMLElement) {
    el.focus();
    el.click();
    return { clicked: ref, tag: el.tagName.toLowerCase() };
  }
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  return { clicked: ref };
}

/** Viewport coords of the element — SW dispatches a TRUSTED debugger click there. */
export function clickCoords(p: Record<string, unknown>): unknown {
  const { el, x, y } = prepareTarget(p, { checkOcclusion: true });
  return { x, y, ref: registerRef(el), tag: el.tagName.toLowerCase() };
}

/** Outermost contenteditable ancestor — rich editors handle input at their root. */
function editableRoot(el: Element): HTMLElement | null {
  if (!(el instanceof HTMLElement) || !el.isContentEditable) return null;
  let root: HTMLElement = el;
  while (root.parentElement?.isContentEditable) root = root.parentElement;
  return root;
}

// frameworks re-render (and controlled inputs revert) right after the input event
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 50));

export interface TypeGuards {
  sensitivePatterns: RegExp[];
  blockedSelectors: string[];
}

/**
 * Type into an input/textarea or a contenteditable editor, then read the value
 * back (R2). A mismatch throws TYPE_VERIFY_FAILED and does not submit.
 * Read-back values of sensitive fields are never echoed (D8).
 */
async function writeFieldValue(el: HTMLInputElement | HTMLTextAreaElement, text: string): Promise<string> {
  el.focus();
  // native setter so React/Vue also see the input event
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  return el.value;
}

async function writeEditorValue(editor: HTMLElement, text: string): Promise<string> {
  editor.focus();
  // select everything first: editors keep their own model, so replace via
  // the editing command they listen to (beforeinput/input), not textContent
  const range = document.createRange();
  range.selectNodeContents(editor);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  document.execCommand(text ? 'insertText' : 'delete', false, text);
  await settle();
  return editor.innerText;
}

function submitAfterType(
  el: Element,
  editor: HTMLElement | null,
  isField: boolean,
): { submitted: true } | { enterSent: true } {
  const form = isField ? (el as HTMLInputElement | HTMLTextAreaElement).form : null;
  if (form) {
    form.requestSubmit();
    return { submitted: true };
  }
  (editor ?? el).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  return { enterSent: true };
}

/** Refuse, before touching the field, text it cannot hold. */
function assertTakesText(el: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  // writing .value of a checkbox/button input "succeeds" and silently changes what the form submits (dogfood)
  if (el instanceof HTMLInputElement && NON_TEXT_INPUTS.has(el.type)) {
    throw new Error(
      `INVALID_PARAMS: a type=${el.type} input takes no text — use browser_set_checked, browser_click or browser_attach_files — not performed`,
    );
  }

  // script may exceed maxlength where a user cannot: the form would send a value nobody could type
  if (el.maxLength >= 0 && text.length > el.maxLength) {
    throw new Error(
      `INVALID_PARAMS: the field takes at most ${el.maxLength} characters, the text has ${text.length} — not performed`,
    );
  }
}

export async function typeInto(
  p: Record<string, unknown>,
  text: string,
  submit: boolean | undefined,
  guards: TypeGuards,
): Promise<unknown> {
  const { el } = prepareTarget(p, { forTyping: true });
  const ref = registerRef(el);
  const isField = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
  const editor = isField ? null : editableRoot(el);
  if (!isField && !editor)
    throw new Error(
      'INVALID_PARAMS: the element is not an editable field (input, textarea or contenteditable) — not performed',
    );
  if (isField) assertTakesText(el, text);

  const got = isField ? await writeFieldValue(el, text) : await writeEditorValue(editor!, text);
  const verdict = verifyTyped(text, got, isField ? 'field' : 'editor');
  const secret =
    (el instanceof HTMLInputElement && isSensitiveInput(el)) || matchesBlockedSelector(el, guards.blockedSelectors);
  const shown = (v: string): string => redactText(v.length > 80 ? `${v.slice(0, 80)}…` : v, guards.sensitivePatterns);
  if (verdict === 'mismatch') {
    const detail = secret ? `field holds ${got.length} chars, expected ${text.length}` : `field holds "${shown(got)}"`;
    throw new Error(`TYPE_VERIFY_FAILED: ${detail} — input was dispatched, inspect before retrying`);
  }
  const out: Record<string, unknown> = { typed: ref, verified: verdict };
  // lets the SW refuse to save this value in a scenario (D8, R8)
  if (secret) out.sensitive = true;
  if (verdict === 'reformatted' && !secret) out.value = shown(got);
  return submit ? { ...out, ...submitAfterType(el, editor, isField) } : out;
}

export type ScrollDirection = 'up' | 'down' | 'left' | 'right';

/** Scroll the element's nearest container that can move that way (wide table, sidebar), the page if none can. */
export function scrollContainer(p: Record<string, unknown>, direction: ScrollDirection, amount = 600): unknown {
  const sideways = direction === 'left' || direction === 'right';
  const delta = direction === 'up' || direction === 'left' ? -amount : amount;
  const scrolls = (a: Element): boolean => {
    const s = getComputedStyle(a);
    return sideways
      ? a.scrollWidth > a.clientWidth && /auto|scroll/.test(s.overflowX)
      : a.scrollHeight > a.clientHeight && /auto|scroll/.test(s.overflowY);
  };
  let box: Element | null = resolveElement(p);
  while (box && !scrolls(box)) box = box.parentElement;
  const el = box ?? document.scrollingElement ?? document.documentElement;
  const read = (): number => Math.round(sideways ? el.scrollLeft : el.scrollTop);
  const before = read();
  el.scrollBy({ [sideways ? 'left' : 'top']: delta, behavior: 'instant' });
  const after = read();
  return {
    container: box ? registerRef(box) : 'page',
    [sideways ? 'scrollLeft' : 'scrollTop']: after,
    before,
    moved: after !== before,
  };
}
