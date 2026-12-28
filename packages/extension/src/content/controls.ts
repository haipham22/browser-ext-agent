import { oneLine } from './a11y.js';
import { resolveElement } from './locate.js';
import { isSensitiveInput, matchesBlockedSelector } from './redact.js';
import { registerRef } from './refs.js';
import { prepareTarget } from './target.js';

/**
 * Form controls + focus (ROADMAP R6). Like click/type: pre-checks first (R2),
 * then the change, then a read-back — a page that reverts the change gets
 * STATE_VERIFY_FAILED, never a silent "ok".
 */

// frameworks re-render (and controlled inputs revert) right after the change event
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 50));

const MAX_LISTED_OPTIONS = 10;

/** Focus an element (press sends keys to whatever has focus). */
export function focusElement(p: Record<string, unknown>): unknown {
  const { el } = prepareTarget(p);
  if (!(el instanceof HTMLElement || el instanceof SVGElement))
    throw new Error('INVALID_PARAMS: element cannot take focus');
  el.focus();
  return { focused: registerRef(el) };
}

function optionLabel(o: HTMLOptionElement): string {
  return oneLine(o.label || o.text);
}

/**
 * Native <select>: pick option(s) by value, else by visible label (exact,
 * whitespace collapsed). Custom ARIA comboboxes are not selects — the agent
 * clicks them open and clicks the option instead.
 */
export async function selectOption(p: Record<string, unknown>, blockedSelectors: string[]): Promise<unknown> {
  const optVal = (v: unknown): string =>
    typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
  let wanted: string[] = [];
  if (Array.isArray(p.option)) wanted = p.option.map(optVal);
  else if (p.option != null) wanted = [optVal(p.option)];
  if (wanted.length === 0)
    throw new Error('INVALID_PARAMS: pass option (value or label, or an array for a multi-select)');
  const { el } = prepareTarget(p);
  if (!(el instanceof HTMLSelectElement)) {
    throw new TypeError(
      `INVALID_PARAMS: <${el.tagName.toLowerCase()}> is not a native <select> — for a custom dropdown, click it open and click the option`,
    );
  }
  if (wanted.length > 1 && !el.multiple)
    throw new Error('INVALID_PARAMS: several options given but the select is not multiple');
  const opts = Array.from(el.options);
  const picked = wanted.map((w) => {
    const o = opts.find((x) => x.value === w) ?? opts.find((x) => optionLabel(x) === oneLine(w));
    if (!o) {
      const listed = opts
        .slice(0, MAX_LISTED_OPTIONS)
        .map((x) => JSON.stringify(optionLabel(x)))
        .join(', ');
      throw new Error(
        `ELEMENT_NOT_FOUND: no option "${w}" — options: ${listed}${opts.length > MAX_LISTED_OPTIONS ? ', …' : ''}`,
      );
    }
    if (o.disabled) throw new Error(`ELEMENT_DISABLED: option "${optionLabel(o)}" is disabled — not performed`);
    return o;
  });
  el.focus();
  for (const o of opts) o.selected = picked.includes(o);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
  const now = Array.from(el.selectedOptions);
  const ok = now.length === picked.length && picked.every((o) => now.includes(o));
  const secret = isSensitiveInput(el) || matchesBlockedSelector(el, blockedSelectors);
  if (!ok) {
    const holds = secret
      ? `${now.length} option(s)`
      : now.map((o) => JSON.stringify(optionLabel(o))).join(', ') || 'nothing';
    throw new Error(`STATE_VERIFY_FAILED: select holds ${holds} after the change — inspect before retrying`);
  }
  const ref = registerRef(el);
  if (secret) return { selected: ref, count: now.length };
  return { selected: ref, options: now.map((o) => ({ value: o.value, label: optionLabel(o) })) };
}

const CHECK_ROLES = new Set(['checkbox', 'switch', 'radio', 'menuitemcheckbox', 'menuitemradio']);

function checkState(el: Element): boolean | null {
  if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) return el.checked;
  const role = el.getAttribute('role');
  if (role && CHECK_ROLES.has(role)) return el.getAttribute('aria-checked') === 'true';
  return null;
}

function isRadio(el: Element): boolean {
  const role = el.getAttribute('role');
  return (el instanceof HTMLInputElement && el.type === 'radio') || role === 'radio' || role === 'menuitemradio';
}

/** The element whose click flips the control: itself, or its label when the native input is visually hidden. */
function clickPoint(control: Element): Element {
  if (!(control instanceof HTMLInputElement)) return control;
  const r = control.getBoundingClientRect();
  const hidden =
    r.width === 0 ||
    r.height === 0 ||
    (typeof control.checkVisibility === 'function' &&
      !control.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
  if (!hidden) return control;
  const label = Array.from(control.labels ?? []).find((l) => {
    const lr = l.getBoundingClientRect();
    return lr.width > 0 && lr.height > 0;
  });
  return label ?? control; // no visible label: let the pre-checks report ELEMENT_NOT_VISIBLE
}

/** Checkbox / radio / switch (native or ARIA) to the requested state. Already there = no click. */
export async function setChecked(p: Record<string, unknown>): Promise<unknown> {
  if (typeof p.checked !== 'boolean') throw new Error('INVALID_PARAMS: pass checked: true|false');
  const want = p.checked;
  let control = resolveElement(p);
  if (control instanceof HTMLLabelElement && control.control) control = control.control;
  const before = checkState(control);
  if (before === null) {
    throw new Error(`INVALID_PARAMS: <${control.tagName.toLowerCase()}> is not a checkbox, radio or switch`);
  }
  const ref = registerRef(control);
  if (before === want) return { checked: want, changed: false, ref };
  if (!want && isRadio(control))
    throw new Error('INVALID_PARAMS: a radio cannot be unchecked — check another option of its group');
  const { el } = prepareTarget({ ref: registerRef(clickPoint(control)) }, { checkOcclusion: true });
  if (el instanceof HTMLElement) el.click();
  else el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  await settle();
  if (checkState(control) !== want) {
    throw new Error(
      `STATE_VERIFY_FAILED: still ${want ? 'unchecked' : 'checked'} after the click — inspect before retrying`,
    );
  }
  return { checked: want, changed: true, ref };
}
