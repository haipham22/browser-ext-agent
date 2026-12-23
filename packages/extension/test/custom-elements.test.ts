// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ariaRole } from '../src/content/a11y.js';
import { findTarget } from '../src/content/locate.js';
import { makeViewPos } from '../src/content/snapshot-scope.js';

describe('R24 web-component roles', () => {
  it('maps widget suffixes, keeps unknown tags', () => {
    document.body.innerHTML =
      '<sl-button>Primary</sl-button><md-icon-button></md-icon-button><ion-checkbox></ion-checkbox><my-card></my-card><x-btn role="link"></x-btn>';
    const [a, b, c, d, e] = Array.from(document.body.children);
    expect([a, b, c, d, e].map((el) => ariaRole(el!))).toEqual(['button', 'button', 'checkbox', 'my-card', 'link']);
  });
  it('a host and the matching control in its own shadow root count once (the inner one)', () => {
    document.body.innerHTML = '<sl-button>Save</sl-button>';
    const host = document.querySelector('sl-button')!;
    host.attachShadow({ mode: 'open' }).innerHTML = '<button aria-label="Save">Save</button>';
    const found = findTarget({ role: 'button', name: 'Save' });
    expect(found).toHaveLength(1);
    expect(found[0]!.tagName).toBe('BUTTON');
  });
});

describe('R23 clip-aware viewport', () => {
  beforeEach(() => vi.restoreAllMocks());
  it('an item scrolled out of an overflow container is not on screen', () => {
    document.body.innerHTML = '<div id="side"><a id="in">in</a><a id="out">out</a><a id="up">up</a></div>';
    const boxes: Record<string, [number, number]> = { side: [100, 300], in: [120, 140], out: [400, 420], up: [20, 40] };
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const [top, bottom] = boxes[this.id] ?? [0, 0];
      return { x: 0, y: top, top, bottom, left: 0, right: 100, width: 100, height: bottom - top, toJSON: () => ({}) };
    });
    vi.spyOn(window, 'getComputedStyle').mockImplementation(
      (el: Element) =>
        ({ overflowX: 'visible', overflowY: el.id === 'side' ? 'auto' : 'visible' }) as CSSStyleDeclaration,
    );
    const pos = makeViewPos();
    expect(['in', 'out', 'up'].map((id) => pos(document.getElementById(id)!))).toEqual(['in', 'below', 'above']);
  });
});
