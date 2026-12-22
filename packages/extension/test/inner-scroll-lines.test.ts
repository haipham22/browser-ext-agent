// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

import { verticalLines } from '../src/content/inner-scroll-lines.js';

const box = (top: number, bottom: number) =>
  ({ top, bottom, left: 0, right: 100, x: 0, y: top, width: 100, height: bottom - top, toJSON: () => ({}) }) as DOMRect;

describe('R48 vertical inner scrollers', () => {
  it('groups entries under a scroll box by its ref; the rest stay page counts', () => {
    document.body.innerHTML =
      '<nav id="side" aria-label="Orders"><a id="a">A</a><a id="b">B</a></nav><p id="far">far</p>';
    const side = document.getElementById('side')!;
    Object.defineProperties(side, {
      scrollHeight: { value: 1000 },
      clientHeight: { value: 300 },
      scrollTop: { value: 0, writable: true },
    });
    vi.spyOn(window, 'getComputedStyle').mockImplementation(
      (el: Element) => ({ overflowY: el === side ? 'auto' : 'visible' }) as CSSStyleDeclaration,
    );
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this === side ? box(0, 300) : this.id === 'far' ? box(2000, 2020) : box(500, 520);
    });
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(5000);
    const els = ['a', 'b', 'far'].map((id) => document.getElementById(id)!);
    const v = verticalLines([], els);
    expect(v.pageBelow).toBe(1);
    expect(v.lines).toHaveLength(1);
    expect(v.lines[0]).toMatch(/^↓ 2 below inside nav "Orders" \(browser_scroll \{"ref":"e\d+","direction":"down"\}/);
    // scrolled to the end: nothing more to reveal by scrolling it, so they count as page
    side.scrollTop = 700;
    expect(verticalLines([], els).pageBelow).toBe(3);
  });

  it('R57: off-screen entries no scroll reaches (page at its end, no box) are their own line, not "scroll down"', () => {
    document.body.innerHTML = '<div id="sheet"><button id="x">Apply</button></div>';
    vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({ overflowY: 'visible' }) as CSSStyleDeclaration);
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(window.innerHeight);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => box(900, 940));
    const v = verticalLines([], [document.getElementById('x')!]);
    expect(v.pageBelow).toBe(0);
    expect(v.lines).toEqual([
      '⋯ 1 clipped or hidden off-screen, scrolling does not reach them — scope:"full" lists them',
    ]);
  });
});
