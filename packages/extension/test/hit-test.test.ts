// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

import { probePoint } from '../src/content/hit-test.js';

const rect = (left: number, top: number, w: number, h: number) =>
  ({
    left,
    top,
    right: left + w,
    bottom: top + h,
    x: left,
    y: top,
    width: w,
    height: h,
    toJSON: () => ({}),
  }) as DOMRect;

describe('probePoint', () => {
  it('a wrapped link is probed on its largest line piece, a plain box at its centre', () => {
    const a = document.createElement('a');
    // "Go" at the end of line 1 (x 352-382), "next" at the start of line 2 (x 8-60)
    vi.spyOn(a, 'getClientRects').mockReturnValue([
      rect(352, 9, 30, 19),
      rect(8, 30, 52, 19),
    ] as unknown as DOMRectList);
    expect(probePoint(a, { left: 8, right: 382, top: 9, bottom: 49 })).toEqual({ x: 34, y: 39.5 });
    const b = document.createElement('button');
    vi.spyOn(b, 'getClientRects').mockReturnValue([rect(0, 0, 100, 20)] as unknown as DOMRectList);
    expect(probePoint(b, { left: 0, right: 100, top: 0, bottom: 20 })).toEqual({ x: 50, y: 10 });
  });
});
