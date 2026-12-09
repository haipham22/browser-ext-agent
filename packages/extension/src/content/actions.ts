import { prepareTarget } from './target.js';
import { registerRef } from './refs.js';
import { verifyTyped } from './type-verify.js';
import {
  isSensitiveInput,
  matchesBlockedSelector,
  redactText,
} from './redact.js';

const MASK_CLASS = 'bea-blur-secret';
const MASK_STYLE = 'filter:blur(10px);';

function collectSensitiveElements(blockedSelectors: string[]): Element[] {
  const out: Element[] = [];
  for (const el of Array.from(document.querySelectorAll('input, textarea'))) {
    if (
      el instanceof HTMLInputElement &&
      isSensitiveInput(el)
    ) {
      out.push(el);
      continue;
    }
    if (matchesBlockedSelector(el, blockedSelectors)) out.push(el);
  }
  return out;
}

/** D8: che sensitive trước khi captureVisibleTab, xong thì bỏ che. */
export function prepareScreenshot(blockedSelectors: string[]): number {
  for (const el of collectSensitiveElements(blockedSelectors)) {
    el.classList.add(MASK_CLASS);
  }
  const style = document.createElement('style');
  style.id = 'bea-mask-style';
  style.textContent = `.${MASK_CLASS} { ${MASK_STYLE} }`;
  document.head.appendChild(style);
  return document.querySelectorAll(`.${MASK_CLASS}`).length;
}

export function finishScreenshot(): void {
  document.getElementById('bea-mask-style')?.remove();
  document.querySelectorAll(`.${MASK_CLASS}`).forEach((el) => {
    el.classList.remove(MASK_CLASS);
  });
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
  if (!isField && !editor) throw new Error('ELEMENT_NOT_FOUND: ref is not an editable field');

  let got: string;
  if (isField) {
    el.focus();
    // native setter so React/Vue also see the input event
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    got = el.value;
  } else {
    editor!.focus();
    // select everything first: editors keep their own model, so replace via
    // the editing command they listen to (beforeinput/input), not textContent
    const range = document.createRange();
    range.selectNodeContents(editor!);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    document.execCommand(text ? 'insertText' : 'delete', false, text);
    await settle();
    got = editor!.innerText;
  }

  const verdict = verifyTyped(text, got, isField ? 'field' : 'editor');
  const secret =
    (el instanceof HTMLInputElement && isSensitiveInput(el)) || matchesBlockedSelector(el, guards.blockedSelectors);
  const shown = (v: string): string => redactText(v.length > 80 ? `${v.slice(0, 80)}…` : v, guards.sensitivePatterns);
  if (verdict === 'mismatch') {
    const detail = secret ? `field holds ${got.length} chars, expected ${text.length}` : `field holds "${shown(got)}"`;
    throw new Error(`TYPE_VERIFY_FAILED: ${detail} — input was dispatched, inspect before retrying`);
  }
  const out: Record<string, unknown> = { typed: ref, verified: verdict };
  if (verdict === 'reformatted' && !secret) out.value = shown(got);

  if (submit) {
    const form = isField ? el.form : null;
    if (form) {
      form.requestSubmit();
      return { ...out, submitted: true };
    }
    (editor ?? el).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    return { ...out, enterSent: true };
  }
  return out;
}

export function scrollPage(direction: 'up' | 'down', amount?: number): unknown {
  const px = amount ?? 600;
  const before = window.scrollY;
  window.scrollBy(0, direction === 'down' ? px : -px);
  return { scrollY: window.scrollY, before };
}

export function waitFor(
  text: string | undefined,
  selector: string | undefined,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<unknown> {
  const check = (): boolean => {
    if (selector && document.querySelector(selector)) return true;
    if (text && document.body?.innerText.includes(text)) return true;
    return false;
  };
  return new Promise((resolve, reject) => {
    if (check()) {
      resolve({ found: true });
      return;
    }
    const start = Date.now();
    // server cancel (R4): stop polling instead of running out the timeout
    signal.addEventListener(
      'abort',
      () => {
        clearInterval(timer);
        reject(new Error('COMMAND_CANCELLED: wait_for cancelled'));
      },
      { once: true },
    );
    const timer = setInterval(() => {
      if (check()) {
        clearInterval(timer);
        resolve({ found: true });
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error('COMMAND_TIMEOUT: wait_for condition not met'));
      }
    }, 300);
  });
}
