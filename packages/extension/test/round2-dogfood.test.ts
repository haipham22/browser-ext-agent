// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { findAll } from '../src/content/locate.js';
import { buildSnapshot } from '../src/content/snapshot.js';
import { waitFor } from '../src/content/wait.js';

const cfg = { blockedSelectors: [], sensitivePatterns: [] };

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(window, 'getComputedStyle').mockReturnValue({ display: 'block', visibility: 'visible' } as CSSStyleDeclaration);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ x: 10, y: 10, width: 120, height: 24, top: 10, left: 10, bottom: 34, right: 130, toJSON: () => ({}) } as DOMRect);
});

describe('dogfood round 2', () => {
  it('role "heading" finds h1-h6', () => {
    document.body.innerHTML = '<h1>Fixture shop</h1><h3>Other</h3>';
    const r = findAll({ target: { role: 'heading', name: 'Fixture shop' } }, (s) => s);
    expect(r.total).toBe(1);
  });

  it('a hidden/absent wait says how many elements matched (0 = check the target)', async () => {
    document.body.innerHTML = '<h1>Fixture shop</h1>';
    const r = (await waitFor({ target: { role: 'heading', name: 'Nope' }, state: 'hidden', timeoutMs: 500 }, new AbortController().signal)) as { matched?: number };
    expect(r.matched).toBe(0);
  });

  it('headings and list items keep the words of their inline links/code', () => {
    document.body.innerHTML = '<h2>Relationship of <code>flexbox</code> to layout</h2><ul><li>Use <a href="#m">map()</a> often</li></ul>';
    const out = buildSnapshot(cfg).outline;
    expect(out).toContain('h2 "Relationship of flexbox to layout"');
    expect(out).toContain('"Use map() often"');
  });
});
