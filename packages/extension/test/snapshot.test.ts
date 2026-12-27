// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { buildSnapshot } from '../src/content/snapshot.js';

function stubVisibleLayout(): void {
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
    const hidden = (el as HTMLElement).style?.display === 'none';
    return { display: hidden ? 'none' : 'block', visibility: 'visible' } as CSSStyleDeclaration;
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.hasAttribute('data-zero'))
      return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0, toJSON: () => ({}) };
    return { x: 10, y: 10, width: 120, height: 24, top: 10, left: 10, bottom: 34, right: 130, toJSON: () => ({}) };
  });
  // a long page that can scroll both ways, as real pages with off-screen entries do (R57 checks it)
  vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(100_000);
  vi.spyOn(window, 'scrollY', 'get').mockReturnValue(1);
}

const cfg = { blockedSelectors: [], sensitivePatterns: [] };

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
    vi.spyOn(Element.prototype, 'getAttribute').mockImplementation(function (this: Element, name: string) {
      if (name === 'src' && this === f1) return 'https://widget.example.com/frame?tok=1';
      if (name === 'src' && this === f2) return 'https://bank.example.com/secret';
      return this.getAttributeNode(name)?.value ?? null;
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
    expect(res.outline).toContain('textbox "Password" [masked sensitive field]');
    expect(res.outline).toContain('textbox "OTP" [masked sensitive field]');
    expect(res.outline).toContain('textbox "Notes" value=•••');
    expect(res.outline).toContain('button "Sign in"');
    expect(res.outline).toContain('- "Paragraph body"');
    expect(res.outline).toContain('- "Nested span"');
    expect(res.outline).toContain('- "Direct div text"');
    expect(res.outline).toContain('- iframe "Widget" src=https://widget.example.com/frame');
    expect(res.outline).toContain('- iframe "Blocked" src=[blocked domain]');
    expect(res.outline).toContain('- iframe "Inline" src=srcdoc');
    // a role=status region is one line with its text: it carries confirmation toasts (dogfood r4)
    expect(res.outline).toContain('  - status "Loading..."');
    expect(res.outline).not.toContain('Invisible');
    expect(res.outline).not.toContain('secret123');
    expect(res.nextOffset).toBeNull();
  });

  it('paginates outline with offset and limit', () => {
    document.body.innerHTML = '<h1>One</h1><h2>Two</h2><h3>Three</h3><p>Four</p>';
    const page1 = buildSnapshot(cfg, { scope: 'full', offset: 0, limit: 2 });
    expect(page1.total).toBeGreaterThanOrEqual(4);
    expect(page1.nextOffset).toBe(2);
    const page2 = buildSnapshot(cfg, { scope: 'full', offset: 2, limit: 10 });
    expect(page2.nextOffset).toBeNull();
  });

  it('R12: viewport scope keeps on-screen nodes + ancestors and counts the rest', () => {
    vi.restoreAllMocks();
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      display: 'block',
      visibility: 'visible',
    } as CSSStyleDeclaration);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const top = Number(this.getAttribute('data-top') ?? 0);
      const h = this.tagName === 'MAIN' || this.tagName === 'BODY' ? 5000 : 20;
      return { x: 0, y: top, width: 100, height: h, top, left: 0, bottom: top + h, right: 100, toJSON: () => ({}) };
    });
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(100_000);
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(2000);
    document.body.innerHTML = `
      <main data-top="-2000">
        <p data-top="-500">Gone up</p>
        <ul data-top="-10"><li data-top="-100">Up item</li><li data-top="100">Seen item</li></ul>
        <button data-top="200">Act</button>
        <p data-top="3000">Far down</p>
        <p data-top="4000">Further down</p>
      </main>`;
    // scrolled down: what sits above the viewport can be scrolled back to (at scrollY 0 it is "off", not "above")
    Object.defineProperty(window, 'scrollY', { value: 600, configurable: true });
    const res = buildSnapshot(cfg);
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
    expect(res.scope).toBe('viewport');
    expect(res.outline).toContain('- main');
    expect(res.outline).toContain('- ul');
    expect(res.outline).toContain('"Seen item"');
    expect(res.outline).toContain('button "Act"');
    expect(res.outline).not.toContain('Gone up');
    expect(res.outline).not.toContain('Far down');
    expect(res.omittedAbove).toBe(2);
    expect(res.omittedBelow).toBe(2);
    expect(res.outline.split('\n')[0]).toBe('↑ 2 omitted above (scroll up, or scope:"full")');
    expect(res.outline.split('\n').at(-1)).toBe('↓ 2 omitted below (scroll down, or scope:"full")');
    expect(buildSnapshot(cfg, { scope: 'full' }).outline).toContain('Far down');
  });

  it('R12: node budget cuts breadth-first, marks cut nodes, and a ref expands one subtree', () => {
    document.body.innerHTML = `
      <nav aria-label="Menu"><ul><li>A1</li><li>A2</li><li>A3</li></ul></nav>
      <h1>Title</h1>`;
    const res = buildSnapshot(cfg, { limit: 3 });
    expect(res.truncated).toBe(3);
    expect(res.outline).toContain('h1 "Title"');
    const cutLine = res.outline.split('\n').find((l) => l.includes('truncated'))!;
    expect(cutLine).toMatch(/- \[ref=e\d+\] ul \(truncated, 3 more\)/);
    const ref = /ref=(e\d+)/.exec(cutLine)![1]!;
    const ul = document.querySelector('ul')!;
    const sub = buildSnapshot(cfg, { root: ul });
    expect(sub.scope).toBe('subtree');
    expect(sub.outline).toContain('"A3"');
    expect(sub.outline).not.toContain('Title');
    expect(ref).toMatch(/^e\d+$/);
  });

  it('a 0x0 custom-element host still prints its shadow tree (open dialog in the top layer)', () => {
    document.body.innerHTML =
      '<search-modal data-zero="1"></search-modal><div data-zero="1"><button>Hidden child</button></div>';
    const host = document.querySelector('search-modal')!;
    host.attachShadow({ mode: 'open' }).innerHTML = '<dialog open><input aria-label="Search" role="combobox"></dialog>';
    const out = buildSnapshot(cfg).outline;
    expect(out).toContain('combobox "Search"');
    expect(out).not.toContain('Hidden child');
  });

  it('R33/R34/R29: selection shown, icon controls named, landmarks not named by their text, separators dropped, code in one line', () => {
    document.body.innerHTML = `
      <select aria-label="Country"><option>Vietnam</option><option selected>USA</option></select>
      <a href="vote?id=1&how=up"><div title="upvote"></div></a>
      <button><svg><title>Close dialog</title></svg></button>
      <a href="/users/alice/settings"></a>
      <header role="banner"><a href="/">Home</a> <a href="/in">Sign in</a></header>
      <span>( )</span><span>by |</span>
      <p>Several methods (e.g., <a href="#a"><code>map()</code></a>, <code>filter()</code>) exist.</p>
      <pre><code>const a = 1;\nconst b = 2;\nprint(a + b);</code></pre>`;
    const out = buildSnapshot(cfg).outline;
    expect(out).toContain('combobox "Country" (selected: "USA")');
    expect(out).toContain('link "upvote"');
    expect(out).toContain('button "Close dialog"');
    expect(out).toContain('link "→ settings"');
    expect(out).toMatch(/banner\n/);
    expect(out).not.toContain('Home Sign in');
    expect(out).not.toContain('"( )"');
    expect(out).toContain('"Several methods (e.g., map(), filter()) exist."');
    expect(out).toContain('- code "const a = 1; const b = 2; print(a + b);" (3 lines)');
    expect(out).not.toContain('"print(a + b);"');
  });

  it('a paragraph that only wraps a link prints the link once', () => {
    document.body.innerHTML = '<p><a href="#i1">Issue 1</a></p>';
    const out = buildSnapshot(cfg).outline;
    expect(out).toMatch(/^- \[ref=e\d+\] link "Issue 1"$/);
  });

  it('R29: a later full-scope page starts with the parents of its first entry', () => {
    document.body.innerHTML =
      '<main><ul>' + Array.from({ length: 6 }, (_, i) => `<li>Row ${i}</li>`).join('') + '</ul></main>';
    const page = buildSnapshot(cfg, { scope: 'full', offset: 4, limit: 2 }).outline.split('\n');
    expect(page[0]).toBe('(context — parents of entry 5:)');
    expect(page).toContain('- main');
    expect(page).toContain('  - ul');
    expect(page.indexOf('(page:)')).toBeGreaterThan(0);
  });

  it('a button input prints its label once, without a masked value', () => {
    document.body.innerHTML = '<input type="submit" value="add comment">';
    const out = buildSnapshot(cfg).outline;
    expect(out).toContain('button "add comment"');
    expect(out).not.toContain('value=');
  });

  it('checkbox, radio and ARIA switches print their checked state, not their constant value', () => {
    document.body.innerHTML = `
      <label><input type="checkbox" checked> Agree</label><label><input type="checkbox"> News</label>
      <label><input type="radio" name="r" checked> Card</label><div role="switch" aria-checked="true" aria-label="Dark"></div>`;
    const out = buildSnapshot(cfg).outline;
    expect(out).toContain('checkbox "Agree" (checked)');
    expect(out).toMatch(/checkbox "News"\n/);
    expect(out).toContain('radio "Card" (checked)');
    expect(out).toContain('switch "Dark" (checked)');
    expect(out).not.toContain('value=');
  });

  it('R26: a sliver cut by the viewport edge counts as off-screen, not covered', () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const top = this.id === 'edge' ? -16 : 100;
      return { x: 0, y: top, width: 100, height: 18, top, left: 0, bottom: top + 18, right: 100, toJSON: () => ({}) };
    });
    document.body.innerHTML = '<a id="edge" href="#a">Edge row</a><a id="next" href="#b">Next row</a>';
    const next = document.getElementById('next')!;
    const hitTest = vi.spyOn(document, 'elementFromPoint').mockImplementation(() => next);
    const res = buildSnapshot(cfg);
    hitTest.mockRestore();
    expect(res.omittedCovered).toBe(0);
    expect(res.omittedAbove).toBe(1);
    expect(res.outline).not.toContain('Edge row');
  });

  it('R26: a 1x1 sr-only label under an overlay is covered too (it does not keep its parent listed)', () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const tiny = this.classList.contains('sr');
      return {
        x: 50,
        y: 50,
        width: tiny ? 1 : 60,
        height: tiny ? 1 : 20,
        top: 50,
        left: 50,
        bottom: tiny ? 51 : 70,
        right: tiny ? 51 : 110,
        toJSON: () => ({}),
      };
    });
    document.body.innerHTML =
      '<h2>Popular <span class="sr">Loading</span></h2><aside id="drawer"><a href="#x">Menu item</a></aside>';
    const drawerLink = document.querySelector('#drawer a')!;
    const hitTest = vi.spyOn(document, 'elementFromPoint').mockImplementation(() => drawerLink);
    const res = buildSnapshot(cfg);
    hitTest.mockRestore();
    expect(res.outline).toContain('link "Menu item"');
    expect(res.outline).not.toContain('Popular');
    expect(res.outline).not.toContain('Loading');
  });

  it('R26: viewport scope leaves out lines covered by an overlay and counts them', () => {
    document.body.innerHTML = `
      <main><a href="/a">Under drawer</a><button id="own">Own icon <span id="icon">i</span></button></main>
      <aside id="drawer"><button>Close menu</button></aside>`;
    const drawer = document.getElementById('drawer')!;
    const own = document.getElementById('own')!;
    const icon = document.getElementById('icon')!;
    const hits = new Map<Element, Element>([
      [document.querySelector('a')!, drawer],
      [icon, own],
    ]);
    const probed: Element[] = [];
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      probed.push(this);
      return { x: 10, y: 10, width: 120, height: 24, top: 10, left: 10, bottom: 34, right: 130, toJSON: () => ({}) };
    });
    // every box shares one centre, so the hit is decided by the element being probed
    const hitTest = vi.spyOn(document, 'elementFromPoint').mockImplementation(() => {
      const probing = probed.at(-1)!;
      return hits.get(probing) ?? probing;
    });
    const res = buildSnapshot(cfg);
    const full = buildSnapshot(cfg, { scope: 'full' });
    hitTest.mockRestore();
    expect(res.outline).not.toContain('Under drawer');
    expect(res.outline).toContain('button "Close menu"');
    expect(res.outline).toContain('button "Own icon');
    expect(res.omittedCovered).toBe(1);
    expect(res.outline.split('\n').at(-1)).toBe(
      '⊘ 1 covered by another element (overlay: close it; sticky header: scroll) — or scope:"full"',
    );
    expect(full.outline).toContain('Under drawer');
  });

  it('R52: a secret split over several elements prints as ONE redacted line, its pieces never', () => {
    document.body.innerHTML = `<p id="c">Card <b>4111</b> <b>1111</b> <b>1111</b> <b>1111</b></p>
      <div contenteditable="true"><span>sk-SSSSSSSS</span><span>SSSSSSSSSSSSSS</span><button>Copy</button></div>`;
    const res = buildSnapshot(
      { ...cfg, sensitivePatterns: [/4111 1111 1111 1111/g, /sk-[A-Z]{20,}/g] },
      { scope: 'full' },
    );
    expect(res.outline).not.toMatch(/"4111"|"1111"|"sk-SSSSSSSS"|SSSSSSSSSSSSSS/);
    expect(res.outline).toContain('Card [REDACTED]');
    // controls inside stay listed
    expect(res.outline).toContain('button "Copy"');
  });

  it('D137: harmless neighbours do not add up to a secret; a card number over table cells still does', () => {
    const patterns = [/sk-[A-Za-z0-9]{16,}/g, /4111 1111 1111 1111/g];
    document.body.innerHTML = `<main><p>sk-learn</p><p>Order2026122700001</p><div><a>sk-SK</a><a>Facial0Treatment99</a></div></main>
      <table><tr><td>4111</td><td>1111</td><td>1111</td><td>1111</td></tr></table>`;
    const { outline } = buildSnapshot({ ...cfg, sensitivePatterns: patterns }, { scope: 'full' });
    for (const t of ['sk-learn', 'Order2026122700001', 'sk-SK', 'Facial0Treatment99']) expect(outline).toContain(t);
    expect(outline).not.toContain('4111');
  });

  it('the default text of a textarea never names the element around it', () => {
    document.body.innerHTML = `<p>Note <textarea>MINE-1</textarea></p><ul><li><textarea>MINE-2</textarea></li></ul>
      <h2>Title <textarea>MINE-3</textarea></h2><div role="button">Go <textarea>MINE-4</textarea></div>
      <span id="l"><textarea>MINE-5</textarea>Send</span><button aria-labelledby="l">x</button>`;
    const { outline } = buildSnapshot(cfg, { scope: 'full' });
    expect(outline).not.toContain('MINE');
    expect(outline).toContain('Note');
    expect(outline).toContain('button "Send"');
  });
});
