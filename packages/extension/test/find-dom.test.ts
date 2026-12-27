// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { findAll } from '../src/content/locate.js';

describe('R15 findAll', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(window, 'getComputedStyle').mockImplementation(
      (el: Element) =>
        ({ display: (el as HTMLElement).hidden ? 'none' : 'block', visibility: 'visible' }) as CSSStyleDeclaration,
    );
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const top = Number(this.getAttribute('data-top') ?? 10);
      return { x: 5, y: top, width: 50, height: 20, top, left: 5, bottom: top + 20, right: 55, toJSON: () => ({}) };
    });
    vi.spyOn(Element.prototype, 'checkVisibility').mockImplementation(function (this: Element) {
      return !(this as HTMLElement).hidden;
    });
  });

  it('D137: two keys in neighbouring blocks are both redacted in the name of their container', () => {
    const key = 'x7'.repeat(12);
    document.body.innerHTML = `<div id="d"><p>Bearer ${key}</p><p>Bearer ${key}</p></div>`;
    const redact = [/Bearer\s+\w+/g];
    expect(findAll({ target: { selector: '#d' } }, redact).matches[0]!.name).toBe('[REDACTED] [REDACTED]');
  });

  it('the pieces of a key split over elements are not named', () => {
    document.body.innerHTML = '<div><b>sk-</b><code>abcdefghijklmnop</code></div><p>plain <b>word</b></p>';
    const names = findAll({ target: { selector: 'b, code' } }, [/sk-[a-z]{10,}/g]).matches.map((m) => m.name);
    expect(names).toEqual(['[REDACTED]', '[REDACTED]', 'word']);
  });

  it('lists every match with ref, rect, visibility; [] when none; names redacted', () => {
    document.body.innerHTML = `
      <button>Buy</button>
      <button data-top="5000">Buy</button>
      <button hidden>Buy</button>
      <button>Buy sk-abcdefghijklmnop</button>
      <button>Sell</button>`;
    const redact = [/sk-[a-z]{10,}/g];
    const r = findAll({ target: { role: 'button', name: 'buy', exact: false } }, redact);
    expect(r.total).toBe(4);
    // visible first (click's own test), hidden last
    expect(r.matches.map((m) => [m.visible, m.inViewport])).toEqual([
      [true, true],
      [true, false],
      [true, true],
      [false, true],
    ]);
    expect(r.matches[0]).toMatchObject({ role: 'button', name: 'Buy', rect: { x: 5, y: 10, w: 50, h: 20 } });
    expect(r.matches[0]!.ref).toMatch(/^e\d+$/);
    expect(r.matches[2]!.name).toBe('Buy [REDACTED]');
    expect(r.matches.every((m) => !m.covered)).toBe(true);
    expect(findAll({ target: { role: 'link', name: 'Nope' } }, redact)).toEqual({ total: 0, matches: [] });
    expect(() => findAll({ target: {} }, redact)).toThrow(/INVALID_PARAMS/);
  });

  it('R44: a match under an overlay is covered (still in the viewport)', () => {
    document.body.innerHTML = '<button>Pay</button><div id="modal">Cookie wall</div>';
    const modal = document.getElementById('modal')!;
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(modal);
    const [m] = findAll({ target: { role: 'button', name: 'Pay' } }, []).matches;
    expect(m).toMatchObject({ inViewport: true, covered: true });
  });
});
