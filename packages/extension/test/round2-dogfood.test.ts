// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { findAll } from '../src/content/locate.js';
import { buildSnapshot } from '../src/content/snapshot.js';
import { waitFor } from '../src/content/wait.js';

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

describe('dogfood round 2', () => {
  it('role "heading" finds h1-h6', () => {
    document.body.innerHTML = '<h1>Fixture shop</h1><h3>Other</h3>';
    const r = findAll({ target: { role: 'heading', name: 'Fixture shop' } }, (s) => s);
    expect(r.total).toBe(1);
  });

  it('a hidden/absent wait says how many elements matched (0 = check the target)', async () => {
    document.body.innerHTML = '<h1>Fixture shop</h1>';
    const r = (await waitFor(
      { target: { role: 'heading', name: 'Nope' }, state: 'hidden', timeoutMs: 500 },
      new AbortController().signal,
    )) as { matched?: number };
    expect(r.matched).toBe(0);
  });

  it('columns cut off to the right are counted with the call that reveals them, not as "below"', () => {
    document.body.innerHTML =
      '<div id="box"><table><tbody><tr><td><a href="#a">Name</a></td><td><a id="far" href="#b">Description</a></td></tr></tbody></table></div>';
    const box = document.getElementById('box')!;
    const rect = (left: number, right: number): DOMRect => ({
      x: left,
      y: 10,
      width: right - left,
      height: 24,
      top: 10,
      left,
      bottom: 34,
      right,
      toJSON: () => ({}),
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.id === 'far') return rect(356, 608);
      return this === box ? rect(0, 343) : rect(10, 130);
    });
    vi.spyOn(window, 'getComputedStyle').mockImplementation(
      (el: Element) =>
        ({
          display: 'block',
          visibility: 'visible',
          overflowX: el === box ? 'auto' : 'visible',
          overflowY: 'visible',
        }) as CSSStyleDeclaration,
    );
    Object.defineProperty(box, 'scrollWidth', { value: 593, configurable: true });
    Object.defineProperty(box, 'clientWidth', { value: 343, configurable: true });
    const res = buildSnapshot(cfg);
    expect(res.outline).not.toContain('Description');
    expect(res.outline).toMatch(
      /→ 1 cut off to the right \(browser_scroll \{"ref":"e\d+","direction":"right"\}, or scope:"full"\)/,
    );
    expect([res.omittedSide, res.omittedBelow]).toEqual([1, 0]);
  });

  it('a button labelled through a slot is named by the slotted text', () => {
    document.body.innerHTML = '<my-widget>Toggle sidebar</my-widget>';
    document.querySelector('my-widget')!.attachShadow({ mode: 'open' }).innerHTML =
      '<button aria-labelledby="label"><span id="label"><!--lit-part--><slot></slot><!--/lit-part--></span></button>';
    expect(buildSnapshot(cfg).outline).toMatch(/button "Toggle sidebar"/);
  });

  it('headings and list items keep the words of their inline links/code', () => {
    document.body.innerHTML =
      '<h2>Relationship of <code>flexbox</code> to layout</h2><ul><li>Use <a href="#m">map()</a> often</li></ul>';
    const out = buildSnapshot(cfg).outline;
    expect(out).toContain('h2 "Relationship of flexbox to layout"');
    expect(out).toContain('"Use map() often"');
  });
});
