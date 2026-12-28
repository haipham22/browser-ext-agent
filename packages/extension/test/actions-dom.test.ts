// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { watchPasswordFields } from '../src/content/password-watch.js';
import { isSensitiveInput } from '../src/content/redact.js';
import { finishScreenshot, prepareScreenshot, scrollContainer, typeInto } from '../src/content/actions.js';
import { selectOption } from '../src/content/controls.js';

const GUARDS = { blockedSelectors: ['.blocked'], sensitivePatterns: [] };

function stubInteractableDom(): void {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 10,
    y: 10,
    width: 100,
    height: 24,
    top: 10,
    left: 10,
    bottom: 34,
    right: 110,
    toJSON: () => ({}),
  });
  Object.defineProperty(Element.prototype, 'scrollIntoView', { value: vi.fn(), configurable: true });
}

describe('typeInto, scrollContainer & selectOption (DOM)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    stubInteractableDom();
  });

  it('types into input, submits form, and flags sensitive password fields', async () => {
    document.body.innerHTML = `
      <form id="f">
        <input id="u" type="text" />
        <input id="pw" type="password" />
      </form>
    `;
    const form = document.getElementById('f') as HTMLFormElement;
    const reqSubmit = vi.fn();
    form.requestSubmit = reqSubmit;
    const u = document.getElementById('u') as HTMLInputElement;
    const pw = document.getElementById('pw') as HTMLInputElement;

    vi.spyOn(document, 'elementFromPoint').mockImplementation(() => u);
    const r1 = await typeInto({ target: { selector: '#u' } }, 'alice', true, GUARDS);
    expect(r1).toMatchObject({ verified: 'exact', submitted: true });
    expect(reqSubmit).toHaveBeenCalledOnce();

    vi.spyOn(document, 'elementFromPoint').mockImplementation(() => pw);
    const r2 = await typeInto({ target: { selector: '#pw' } }, 's3cr3t', false, GUARDS);
    expect(r2).toMatchObject({ verified: 'exact', sensitive: true });
  });

  it('types into contenteditable editor and dispatches Enter when submit=true without form', async () => {
    document.body.innerHTML = '<div id="ed" contenteditable="true"></div>';
    const ed = document.getElementById('ed') as HTMLElement;
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(ed);
    (document as unknown as { execCommand: (cmd: string, ui?: boolean, val?: string) => boolean }).execCommand = (
      _cmd,
      _ui,
      val,
    ) => {
      ed.innerText = val ?? '';
      return true;
    };
    const r = await typeInto({ target: { selector: '#ed' } }, 'hello world', true, GUARDS);
    expect(r).toMatchObject({ verified: 'exact', enterSent: true });
  });

  it('throws on non-editable element, mismatch, and non-select in selectOption', async () => {
    document.body.innerHTML = '<div id="box">hi</div><input id="ro" type="text" />';
    const box = document.getElementById('box')!;
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(box);
    await expect(typeInto({ target: { selector: '#box' } }, 'x', false, GUARDS)).rejects.toThrow(
      /not an editable field/,
    );
    document.body.insertAdjacentHTML('beforeend', '<input type="checkbox" id="cb">');
    await expect(typeInto({ target: { selector: '#cb' } }, 'x', false, GUARDS)).rejects.toThrow(
      /type=checkbox input takes no text/,
    );
    expect((document.getElementById('cb') as HTMLInputElement).value).toBe('on');
    await expect(selectOption({ target: { selector: '#box' }, option: 'a' }, [])).rejects.toThrow(TypeError);

    const ro = document.getElementById('ro') as HTMLInputElement;
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(ro);
    ro.addEventListener('input', () => {
      ro.value = 'completely-different';
    });
    await expect(typeInto({ target: { selector: '#ro' } }, 'expected', false, GUARDS)).rejects.toThrow(
      /TYPE_VERIFY_FAILED/,
    );
  });

  it('scrolls the nearest container that can move in that direction, else the page', () => {
    document.body.innerHTML =
      '<div id="box" style="overflow-x:auto;overflow-y:hidden"><table><tbody><tr><td id="cell">x</td></tr></tbody></table></div>';
    const box = document.getElementById('box')!;
    Object.defineProperty(box, 'scrollWidth', { value: 600, configurable: true });
    Object.defineProperty(box, 'clientWidth', { value: 300, configurable: true });
    vi.spyOn(window, 'getComputedStyle').mockImplementation(
      (el: Element) => ({ overflowX: el === box ? 'auto' : 'visible', overflowY: 'visible' }) as CSSStyleDeclaration,
    );
    box.scrollBy = ((o: ScrollToOptions) => {
      box.scrollLeft = Math.min(300, box.scrollLeft + (o.left ?? 0));
    }) as typeof box.scrollBy;
    const target = { target: { selector: '#cell' } };
    expect(scrollContainer(target, 'right')).toMatchObject({ scrollLeft: 300, before: 0, moved: true });
    expect(scrollContainer(target, 'right')).toMatchObject({ scrollLeft: 300, before: 300, moved: false });
    expect(scrollContainer(target, 'down', 50)).toMatchObject({ container: 'page' });
  });

  it('screenshot masking covers text that matches a sensitive pattern', () => {
    document.body.innerHTML = '<p id="key">key sk-abcdefghij12345</p><p id="plain">hello</p>';
    expect(prepareScreenshot([], [], [/sk-[a-z0-9]{10,}/g])).toBe(1);
    expect(document.getElementById('key')!.style.opacity).toBe('0');
    finishScreenshot();
    expect(document.getElementById('key')!.style.opacity).toBe('');
  });

  it('screenshot masking covers frames on a blocked domain', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    document.body.innerHTML =
      '<iframe id="bad" src="https://bank.example/x"></iframe><iframe id="ok" src="https://widget.example/y"></iframe>';
    expect(prepareScreenshot([], ['bank.example'])).toBe(1);
    expect(document.getElementById('bad')!.style.opacity).toBe('0');
    expect(document.getElementById('ok')!.style.opacity).toBe('');
    finishScreenshot();
    expect(document.getElementById('bad')!.style.opacity).toBe('');
  });

  it('R38: masks inside open shadow roots and text split over elements', () => {
    document.body.innerHTML = '<div id="host"></div><p id="card"><b>4111</b> <b>1111</b></p><p id="plain">hi</p>';
    const shadow = document.getElementById('host')!.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<span id="inner">key sk-abcdefghij12345</span><input id="pw" type="password">';
    const patterns = [/sk-[a-z0-9]{10,}/g, /4111 1111/g];
    expect(prepareScreenshot([], [], patterns)).toBe(3);
    expect(shadow.getElementById('inner')!.style.opacity).toBe('0');
    expect(shadow.getElementById('pw')!.style.opacity).toBe('0');
    // the split card number: its <p>, not the parts nor the body
    expect(document.getElementById('card')!.style.opacity).toBe('0');
    expect(document.body.style.opacity).toBe('');
    finishScreenshot();
    expect(shadow.getElementById('inner')!.style.opacity).toBe('');
    expect(document.getElementById('card')!.style.opacity).toBe('');
  });

  it('D137: harmless neighbours stay in the picture, a key split over inline elements does not', () => {
    document.body.innerHTML = `<main id="m"><p>sk-learn</p><p>Order2026122700001</p></main>
      <div id="k"><b>sk-</b><code>abcdefghij12345</code></div>`;
    prepareScreenshot([], [], [/sk-[A-Za-z0-9]{10,}/g]);
    expect(document.getElementById('m')!.style.opacity).toBe('');
    expect(document.getElementById('k')!.style.opacity).toBe('0');
    finishScreenshot();
  });

  it('dogfood r4: script text never masks its container; long paragraphs and input values are still masked', () => {
    document.body.innerHTML = `<h1 id="h">Order summary</h1><script type="application/json">{"k":"sk-abcdefghij12345"}</script>
      <p id="long">${'filler '.repeat(900)}<span>ok</span> key sk-abcdefghij12345 tail</p>
      <input id="v" value="sk-abcdefghij12345"><textarea id="ta">plain</textarea>`;
    prepareScreenshot([], [], [/sk-[a-z0-9]{10,}/g]);
    expect(document.body.style.opacity).toBe('');
    expect(document.getElementById('h')!.style.opacity).toBe('');
    expect(document.getElementById('long')!.style.opacity).toBe('0');
    expect(document.getElementById('v')!.style.opacity).toBe('0');
    expect(document.getElementById('ta')!.style.opacity).toBe('');
    finishScreenshot();
  });

  it('masks any element of blockedSelectors, a chosen option, inline !important; puts the page back as it was', () => {
    document.body.innerHTML = `<span id="private">x</span>
      <select id="sel"><option>sk-abcdefghij12345</option></select>
      <p id="inline" style="opacity: 1 !important; color: red">sk-abcdefghij12345</p>
      <img id="img" alt="sk-abcdefghij12345">`;
    const el = (id: string) => document.getElementById(id)!;
    const before = el('inline').getAttribute('style');
    prepareScreenshot(['#private'], [], [/sk-[a-z0-9]{10,}/g]);
    for (const id of ['private', 'sel', 'inline', 'img']) expect(el(id).style.opacity).toBe('0');
    finishScreenshot();
    expect(el('private').hasAttribute('style')).toBe(false);
    expect(el('inline').getAttribute('style')?.replace(/;$/, '')).toBe(before);
  });

  it('puts back transition values the shorthand replaced', () => {
    document.body.innerHTML = '<p id="t" style="transition-duration: 2s">sk-abcdefghij12345</p>';
    const el = document.getElementById('t')!;
    prepareScreenshot([], [], [/sk-[a-z0-9]{10,}/g]);
    finishScreenshot();
    expect(el.getAttribute('style')?.replace(/;$/, '')).toBe('transition-duration: 2s');
  });

  it('masks option labels, blocked <object> pages and dialogs inside a hidden element', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    document.body.innerHTML = `<select id="s"><option label="sk-abcdefghij12345">a</option></select>
      <object id="o" data="https://bank.example/x"></object>
      <div id="private"><dialog id="d">x</dialog></div>`;
    prepareScreenshot(['#private'], ['bank.example'], [/sk-[a-z0-9]{10,}/g]);
    for (const id of ['s', 'o', 'private', 'd'])
      expect([id, document.getElementById(id)!.style.opacity]).toEqual([id, '0']);
    finishScreenshot();
  });

  it('remembers a password field shown as text before the agent looked', async () => {
    watchPasswordFields();
    document.body.innerHTML = '<input id="f" type="password" name="f1">';
    const f = document.getElementById('f') as HTMLInputElement;
    f.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    f.type = 'text';
    await new Promise((r) => setTimeout(r));
    expect(isSensitiveInput(f)).toBe(true);
  });

  it('hideFrames hides every frame', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    document.body.innerHTML = '<iframe id="pay" src="https://pay.example/"></iframe>';
    expect(prepareScreenshot([], [], [], { hideFrames: true })).toBe(1);
    finishScreenshot();
  });

  it('knows a secret field by autocomplete tokens, name, label, and after "show password"', () => {
    const field = (html: string): Element => {
      document.body.innerHTML = html;
      return document.body.firstElementChild!;
    };
    for (const html of [
      '<input autocomplete="billing cc-number">',
      '<input autocomplete="current-password">',
      '<select autocomplete="cc-exp-month"><option>1</option></select>',
      '<input name="cardnumber">',
      '<input id="user_pwd">',
      '<input name="otpCode">',
      '<input name="cvv">',
      '<input name="newpassword2">',
      '<input id="security_code">',
      '<input name="access_token">',
      '<input aria-label="Mã xác thực / verification code">',
    ])
      expect([html, isSensitiveInput(field(html))]).toEqual([html, true]);
    for (const html of [
      '<input name="passengerName">',
      '<input name="email" autocomplete="username">',
      '<input type="checkbox" name="show_password">',
      '<input name="shipping" aria-label="Shipping address">',
      '<textarea name="note"></textarea>',
    ])
      expect([html, isSensitiveInput(field(html))]).toEqual([html, false]);
    const pw = field('<input type="password" name="f1">') as HTMLInputElement;
    expect(isSensitiveInput(pw)).toBe(true);
    pw.type = 'text';
    expect(isSensitiveInput(pw)).toBe(true);
  });

  it('a value the page put in the field instead is never quoted', async () => {
    document.body.innerHTML = '<input id="f" name="note">';
    const f = document.getElementById('f') as HTMLInputElement;
    f.addEventListener('input', () => (f.value = 'what the user stored'));
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 50, 20));
    const guards = { sensitivePatterns: [], blockedSelectors: [] };
    await expect(typeInto({ target: { selector: '#f' } }, 'abc', false, guards)).rejects.toThrow(
      /TYPE_VERIFY_FAILED: field holds 20 chars that differ from the 3 typed/,
    );
  });
});
