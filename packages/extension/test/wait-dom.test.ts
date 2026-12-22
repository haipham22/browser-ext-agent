// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { waitFor } from '../src/content/wait.js';

function stubVisibleLayout(): void {
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
    const hidden = (el as HTMLElement).style?.display === 'none';
    return { display: hidden ? 'none' : 'block', visibility: 'visible' } as CSSStyleDeclaration;
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if ((this as HTMLElement).style.display === 'none' || this.hasAttribute('data-hidden')) {
      return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0, toJSON: () => ({}) };
    }
    return { x: 10, y: 10, width: 100, height: 20, top: 10, left: 10, bottom: 30, right: 110, toJSON: () => ({}) };
  });
}

describe('waitFor (DOM)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    stubVisibleLayout();
  });

  it('resolves attached, visible, hidden, absent, enabled, text, and value states', async () => {
    document.body.innerHTML = `
      <div id="box">Saved successfully</div>
      <input id="qty" value="42" />
      <button id="go">Go</button>
      <div id="hid" data-hidden="1">Hidden</div>
    `;
    const ac = new AbortController();

    expect(await waitFor({ text: 'saved', timeoutMs: 200 }, ac.signal)).toMatchObject({ state: 'text' });
    expect(await waitFor({ target: { selector: '#box' }, state: 'attached', timeoutMs: 200 }, ac.signal)).toMatchObject(
      { state: 'attached' },
    );
    expect(await waitFor({ target: { selector: '#box' }, state: 'visible', timeoutMs: 200 }, ac.signal)).toMatchObject({
      state: 'visible',
    });
    expect(
      await waitFor({ target: { selector: '#box' }, state: 'text', text: 'saved', timeoutMs: 200 }, ac.signal),
    ).toMatchObject({ state: 'text' });
    expect(await waitFor({ target: { selector: '#go' }, state: 'enabled', timeoutMs: 200 }, ac.signal)).toMatchObject({
      state: 'enabled',
    });
    expect(
      await waitFor({ target: { selector: '#qty' }, state: 'value', value: '42', timeoutMs: 200 }, ac.signal),
    ).toMatchObject({ state: 'value' });
    expect(await waitFor({ target: { selector: '#hid' }, state: 'hidden', timeoutMs: 200 }, ac.signal)).toMatchObject({
      state: 'hidden',
    });
    expect(
      await waitFor({ target: { selector: '#missing' }, state: 'absent', timeoutMs: 200 }, ac.signal),
    ).toMatchObject({ state: 'absent' });
  });

  it('a page-text wait that times out names the text it waited for', async () => {
    document.body.innerHTML = '<p>hello</p>';
    await expect(waitFor({ text: 'Account created', timeoutMs: 300 }, new AbortController().signal)).rejects.toThrow(
      'WAIT_TIMEOUT: text "Account created" did not appear within 300ms',
    );
  });

  it('reports observed state on timeout and fails fast on abort or non-form value', async () => {
    document.body.innerHTML = '<div id="plain">Hello</div><button id="dis" disabled>Dis</button>';
    const ac = new AbortController();

    await expect(
      waitFor({ target: { selector: '#plain' }, state: 'value', value: 'x', timeoutMs: 20 }, ac.signal),
    ).rejects.toThrow(/not a form field/);
    await expect(waitFor({ target: { selector: '#dis' }, state: 'enabled', timeoutMs: 20 }, ac.signal)).rejects.toThrow(
      /visible, disabled/,
    );
    await expect(
      waitFor({ target: { selector: '#none' }, state: 'visible', timeoutMs: 20 }, ac.signal),
    ).rejects.toThrow(/absent/);

    const ac2 = new AbortController();
    ac2.abort();
    await expect(waitFor({ text: 'never-here', timeoutMs: 500 }, ac2.signal)).rejects.toThrow(/COMMAND_CANCELLED/);
  });
});
