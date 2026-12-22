// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { typeInto } from '../src/content/actions.js';
import { ariaRole } from '../src/content/a11y.js';
import { buildSnapshot } from '../src/content/snapshot.js';

const cfg = { blockedSelectors: [], sensitivePatterns: [] };

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(window, 'getComputedStyle').mockReturnValue({
    display: 'block',
    visibility: 'visible',
  } as CSSStyleDeclaration);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 10,
    y: 10,
    width: 120,
    height: 24,
    top: 10,
    left: 10,
    bottom: 34,
    right: 130,
    toJSON: () => ({}),
  });
});

describe('dogfood round 3', () => {
  it('cut page text ends with an ellipsis, a control name does not (agents copy it)', () => {
    const long = 'word '.repeat(40).trim();
    document.body.innerHTML = `<p>${long}</p><button>${long}</button><p>short</p>`;
    const out = buildSnapshot(cfg).outline;
    expect(out).toContain(`- "${long.slice(0, 80)}…"`);
    expect(out).toContain(`button "${long.slice(0, 80)}"`);
    expect(out).toContain('- "short"');
  });

  it('does not scroll to a control that is already reachable (sticky header)', async () => {
    document.body.innerHTML = '<input aria-label="Search">';
    const input = document.querySelector('input')!;
    const scrolled = vi.fn();
    input.scrollIntoView = scrolled;
    document.elementFromPoint = () => input;
    await typeInto({ target: { selector: 'input' } }, 'x', false, cfg);
    expect(scrolled).not.toHaveBeenCalled();
    document.elementFromPoint = () => document.body;
    await typeInto({ target: { selector: 'input' } }, 'y', false, cfg);
    expect(scrolled).toHaveBeenCalledOnce();
  });

  it('an icon font is no part of the name', () => {
    document.body.innerHTML = '<button><i aria-hidden="true">shopping_cart</i> Checkout</button>';
    expect(buildSnapshot(cfg).outline).toContain('button "Checkout"');
  });

  it('marks what would refuse input', () => {
    document.body.innerHTML = '<button disabled>Pay</button><input aria-label="Code" readonly value="7">';
    const out = buildSnapshot(cfg).outline;
    expect(out).toMatch(/button "Pay" \(disabled\)/);
    expect(out).toMatch(/textbox "Code" .*\(read-only\)/);
  });

  it('a file input is not a textbox', () => {
    document.body.innerHTML = '<input type="file">';
    expect(ariaRole(document.querySelector('input')!)).toBe('file');
  });

  it('refuses text longer than maxlength and leaves the field alone', async () => {
    document.body.innerHTML = '<textarea maxlength="5">old</textarea>';
    await expect(typeInto({ target: { selector: 'textarea' } }, 'too long', false, cfg)).rejects.toThrow(
      /at most 5 characters.*not performed/,
    );
    expect(document.querySelector('textarea')!.value).toBe('old');
  });
});
