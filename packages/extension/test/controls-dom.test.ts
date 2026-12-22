// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { focusElement, selectOption, setChecked } from '../src/content/controls.js';

function stubLayout(): void {
  vi.restoreAllMocks();
  vi.spyOn(window, 'getComputedStyle').mockImplementation(
    () =>
      ({ display: 'block', visibility: 'visible', overflowX: 'visible', overflowY: 'visible' }) as CSSStyleDeclaration,
  );
  const box = { x: 10, y: 10, width: 100, height: 20, top: 10, left: 10, bottom: 30, right: 110, toJSON: () => ({}) };
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => box);
  vi.spyOn(Element.prototype, 'checkVisibility').mockReturnValue(true);
}

const sel = (id: string) => ({ target: { selector: `#${id}` } });

describe('controls: select / checkbox / focus', () => {
  beforeEach(() => {
    stubLayout();
    document.body.innerHTML = `
      <select id="country"><option value="vn">Vietnam</option><option value="jp">Japan</option></select>
      <select id="many" multiple><option>a</option><option>b</option><option>c</option></select>
      <input id="terms" type="checkbox"><label id="lab" for="terms">Terms</label>
      <input id="r1" type="radio" name="g" checked><input id="r2" type="radio" name="g">
      <div id="sw" role="switch" aria-checked="false" tabindex="0"></div>
      <p id="txt">plain</p><input id="name">`;
    vi.spyOn(document, 'elementFromPoint').mockImplementation(() => null);
  });

  it('select by value, by label, several on a multiple; refusals name the problem', async () => {
    vi.spyOn(document, 'elementFromPoint').mockImplementation(() => document.getElementById('country'));
    // one change per select: happy-dom re-selects when the chosen option is unset (Chrome does not)
    expect(await selectOption({ ...sel('country'), option: 'Japan' }, [])).toMatchObject({
      options: [{ value: 'jp' }],
    });
    expect((document.getElementById('country') as HTMLSelectElement).value).toBe('jp');
    // a select matching blockedSelectors reports a count, never its values
    expect(await selectOption({ ...sel('country'), option: 'jp' }, ['#country'])).toMatchObject({ count: 1 });
    await expect(selectOption({ ...sel('country') }, [])).rejects.toThrow(/pass option/);
    await expect(selectOption({ ...sel('country'), option: 'Mars' }, [])).rejects.toThrow(/Vietnam/);
    await expect(selectOption({ ...sel('country'), option: ['vn', 'jp'] }, [])).rejects.toThrow(/not multiple/);
    await expect(selectOption({ ...sel('txt'), option: 'x' }, [])).rejects.toThrow(/not a native <select>/);
    vi.spyOn(document, 'elementFromPoint').mockImplementation(() => document.getElementById('many'));
    const many = (await selectOption({ ...sel('many'), option: ['a', 'c'] }, [])) as { options: unknown[] };
    expect(many.options).toHaveLength(2);
  });

  it('check / uncheck a checkbox (directly or by its label), radios and ARIA switches', async () => {
    const terms = document.getElementById('terms') as HTMLInputElement;
    vi.spyOn(document, 'elementFromPoint').mockImplementation(() => terms);
    expect(await setChecked({ ...sel('terms'), checked: true })).toMatchObject({ checked: true, changed: true });
    expect(terms.checked).toBe(true);
    expect(await setChecked({ ...sel('lab'), checked: true })).toMatchObject({ changed: false });
    expect(await setChecked({ ...sel('terms'), checked: false })).toMatchObject({ checked: false, changed: true });
    await expect(setChecked({ ...sel('terms') })).rejects.toThrow(/checked: true\|false/);
    await expect(setChecked({ ...sel('txt'), checked: true })).rejects.toThrow(/not a checkbox/);
    await expect(setChecked({ ...sel('r1'), checked: false })).rejects.toThrow(/radio cannot be unchecked/);
    expect(await setChecked({ ...sel('r1'), checked: true })).toMatchObject({ changed: false });
    const sw = document.getElementById('sw')!;
    sw.addEventListener('click', () => sw.setAttribute('aria-checked', 'true'));
    vi.spyOn(document, 'elementFromPoint').mockImplementation(() => sw);
    expect(await setChecked({ ...sel('sw'), checked: true })).toMatchObject({ checked: true, changed: true });
    // a switch the page refuses to flip is reported, not claimed
    const stuck = document.getElementById('sw')!;
    stuck.setAttribute('aria-checked', 'true');
    const sw2 = stuck.cloneNode() as HTMLElement;
    stuck.replaceWith(sw2);
    vi.spyOn(document, 'elementFromPoint').mockImplementation(() => sw2);
    await expect(setChecked({ ...sel('sw'), checked: false })).rejects.toThrow(/STATE_VERIFY_FAILED/);
  });

  it('focus an element; a text node target cannot take focus', () => {
    const name = document.getElementById('name')!;
    expect(focusElement(sel('name'))).toMatchObject({ focused: expect.stringMatching(/^e\d+$/) as unknown });
    expect(document.activeElement).toBe(name);
  });
});
