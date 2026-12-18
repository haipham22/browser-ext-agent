// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { buildSnapshot } from '../src/content/snapshot.js';

function stubVisibleLayout(): void {
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
    const hidden = (el as HTMLElement).style?.display === 'none';
    return { display: hidden ? 'none' : 'block', visibility: 'visible' } as CSSStyleDeclaration;
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.hasAttribute('data-zero')) return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0, toJSON: () => ({}) } as DOMRect;
    return { x: 10, y: 10, width: 120, height: 24, top: 10, left: 10, bottom: 34, right: 130, toJSON: () => ({}) } as DOMRect;
  });
}

describe('buildSnapshot (DOM)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    stubVisibleLayout();
  });

  it('renders interactive controls, structural tags, text, iframes, and masks secrets', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    document.body.innerHTML = `
      <main>
        <div role="status">Loading...</div>
        <div data-zero="1">Invisible</div>
        <h1>Dashboard</h1>
        <nav aria-label="Primary"><a href="/home">Home</a></nav>
        <form aria-label="Login">
          <input type="text" aria-label="Email" value="a@b.com" required />
          <input type="password" aria-label="Password" value="secret123" />
          <input type="text" class="secret-box" aria-label="OTP" value="999999" />
          <textarea aria-label="Notes">hello sk-abcdefghijklmnopqrstuvwxyz</textarea>
          <button type="submit">Sign in</button>
        </form>
        <table><tbody><tr><td>Row text</td></tr></tbody></table>
        <p>Paragraph body</p>
        <span><span>Nested span</span></span>
        <div class="plain">Direct div text</div>
        <iframe title="Widget" id="f1"></iframe>
        <iframe title="Blocked" id="f2"></iframe>
        <iframe title="Inline" srcdoc="<p>hi</p>"></iframe>
      </main>
    `;
    // stub getAttribute for iframe src so happy-dom doesn't try fetching external URLs
    const f1 = document.getElementById('f1')!;
    const f2 = document.getElementById('f2')!;
    const origGet = Element.prototype.getAttribute;
    vi.spyOn(Element.prototype, 'getAttribute').mockImplementation(function (this: Element, name: string) {
      if (name === 'src' && this === f1) return 'https://widget.example.com/frame?tok=1';
      if (name === 'src' && this === f2) return 'https://bank.example.com/secret';
      return origGet.call(this, name);
    });

    const res = buildSnapshot({
      blockedSelectors: ['.secret-box'],
      sensitivePatterns: [/sk-[a-z]{10,}/g],
      blockedDomains: ['bank.example.com'],
    });

    expect(res.outline).toContain('- h1 "Dashboard"');
    expect(res.outline).toContain('- nav "Primary"');
    expect(res.outline).toContain('form "Login"');
    expect(res.outline).toContain('textbox "Email" value=••• (required)');
    expect(res.outline).toContain('[masked sensitive field] (input)');
    expect(res.outline).toContain('textbox "Notes" value=•••');
    expect(res.outline).toContain('button "Sign in"');
    expect(res.outline).toContain('- "Paragraph body"');
    expect(res.outline).toContain('- "Nested span"');
    expect(res.outline).toContain('- "Direct div text"');
    expect(res.outline).toContain('- iframe "Widget" src=https://widget.example.com/frame');
    expect(res.outline).toContain('- iframe "Blocked" src=[blocked domain]');
    expect(res.outline).toContain('- iframe "Inline" src=srcdoc');
    expect(res.outline).not.toContain('Loading...');
    expect(res.outline).not.toContain('Invisible');
    expect(res.outline).not.toContain('secret123');
    expect(res.nextOffset).toBeNull();
  });

  it('paginates outline with offset and limit', () => {
    document.body.innerHTML = '<h1>One</h1><h2>Two</h2><h3>Three</h3><p>Four</p>';
    const page1 = buildSnapshot({ blockedSelectors: [], sensitivePatterns: [] }, 0, 2);
    expect(page1.total).toBeGreaterThanOrEqual(4);
    expect(page1.nextOffset).toBe(2);
    const page2 = buildSnapshot({ blockedSelectors: [], sensitivePatterns: [] }, 2, 10);
    expect(page2.nextOffset).toBeNull();
  });
});
