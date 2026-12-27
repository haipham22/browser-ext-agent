import { describe, it, expect } from 'vitest';

import { ATTACH_LIMITS, ExtAgentError, fillScenario, prepareScenarioForSave, typedLiterals } from '../src/index.js';

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return e instanceof ExtAgentError ? e.code : 'OTHER';
  }
  return 'OK';
};

const search = {
  name: 'shop search',
  description: 'search the shop',
  steps: [
    { action: 'navigate', params: { url: 'https://shop.example/', tabId: 5 } },
    { action: 'type', params: { target: { role: 'textbox', name: 'Search' }, text: '{{query}}', submit: true } },
    { action: 'wait_for', params: { text: 'results for {{ query }}' } },
    { action: 'click', params: { target: { role: 'link', name: '{{item}}', exact: false } } },
  ],
  params: { query: 'what to search' },
};

describe('prepareScenarioForSave (R8)', () => {
  it('collects placeholders into params, keeps descriptions, strips tab ids', () => {
    const s = prepareScenarioForSave(search);
    expect(s.params).toEqual({ item: '', query: 'what to search' });
    expect(s.steps[0]!.params).toEqual({ url: 'https://shop.example/' });
  });

  it('rejects refs, unsupported actions, missing targets', () => {
    const withRef = { ...search, steps: [{ action: 'click', params: { ref: 'e12' } }] };
    expect(code(() => prepareScenarioForSave(withRef))).toBe('INVALID_PARAMS');
    expect(
      code(() => prepareScenarioForSave({ ...search, steps: [{ action: 'tab_select', params: { tabId: 1 } }] })),
    ).toBe('INVALID_PARAMS');
    expect(code(() => prepareScenarioForSave({ ...search, steps: [{ action: 'click', params: {} }] }))).toBe(
      'INVALID_PARAMS',
    );
  });

  it('rejects bad names and declared params no step uses', () => {
    expect(code(() => prepareScenarioForSave({ ...search, name: '../x' }))).toBe('INVALID_PARAMS');
    expect(code(() => prepareScenarioForSave({ ...search, params: { qurey: 'typo' } }))).toBe('INVALID_PARAMS');
  });

  it('refuses a literal typed into a secret-looking field, accepts a placeholder there (D8)', () => {
    const login = (text: string, name = 'Password') => ({
      name: 'login',
      steps: [{ action: 'type', params: { target: { role: 'textbox', name }, text } }],
    });
    expect(code(() => prepareScenarioForSave(login('hunter2')))).toBe('SCENARIO_SECRET_VALUE');
    expect(code(() => prepareScenarioForSave(login('123456', 'Mã xác thực OTP')))).toBe('SCENARIO_SECRET_VALUE');
    expect(code(() => prepareScenarioForSave(login('{{password}}')))).toBe('OK');
    expect(code(() => prepareScenarioForSave(login('alice', 'Username')))).toBe('OK');
  });

  it('validates wait_for steps with the shared wait rules', () => {
    const bad = { name: 'w', steps: [{ action: 'wait_for', params: { state: 'value' } }] };
    expect(code(() => prepareScenarioForSave(bad))).toBe('INVALID_PARAMS');
  });

  it('typedLiterals lists only literal type texts', () => {
    const s = prepareScenarioForSave({
      name: 'x',
      steps: [
        { action: 'type', params: { target: { name: 'A' }, text: 'literal' } },
        { action: 'type', params: { target: { name: 'B' }, text: 'hi {{who}}' } },
      ],
    });
    expect(typedLiterals(s.steps)).toEqual([{ step: 1, text: 'literal' }]);
  });
});

describe('attach_files steps (D52)', () => {
  const step = (params: Record<string, unknown>) => ({ name: 'zalo', steps: [{ action: 'attach_files', params }] });
  it('stores paths (or a placeholder) with a target, never file contents', () => {
    const s = prepareScenarioForSave(step({ paths: ['{{image}}'], target: { role: 'textbox' }, mode: 'paste' }));
    expect(s.params).toEqual({ image: '' });
    expect(() => prepareScenarioForSave(step({ paths: ['a.png'] }))).toThrow(/target/);
    expect(() => prepareScenarioForSave(step({ target: { role: 'textbox' } }))).toThrow(/paths/);
    expect(() =>
      prepareScenarioForSave(
        step({ paths: ['a.png'], target: { role: 'textbox' }, files: [{ name: 'a', mime: 'x', b64: 'AA' }] }),
      ),
    ).toThrow(/never file contents/);
    const tooMany = Array.from({ length: ATTACH_LIMITS.maxFiles + 1 }, () => 'a.png');
    expect(() => prepareScenarioForSave(step({ paths: tooMany, target: { role: 'textbox' } }))).toThrow(/at most/);
  });
});

describe('fillScenario (R8)', () => {
  const s = prepareScenarioForSave(search);

  it('substitutes every placeholder, including inside targets', () => {
    const { steps } = fillScenario(s, { query: 'laptop', item: 'ThinkPad' });
    expect(steps[1]!.params.text).toBe('laptop');
    expect(steps[2]!.params.text).toBe('results for laptop');
    expect(steps[3]!.params.target).toEqual({ role: 'link', name: 'ThinkPad', exact: false });
  });

  it('fails before running when a param is missing or unknown', () => {
    expect(code(() => fillScenario(s, { query: 'x' }))).toBe('INVALID_PARAMS');
    expect(code(() => fillScenario(s, { query: 'x', item: 'y', extra: 'z' }))).toBe('INVALID_PARAMS');
  });
});

describe('dogfood r4: step params are checked at save time', () => {
  it('refuses an unknown or a missing required param before saving', () => {
    const one = (params: Record<string, unknown>, action = 'select_option') => ({
      name: 'x',
      steps: [{ action, params }],
    });
    expect(() =>
      prepareScenarioForSave(one({ target: { role: 'combobox' }, option: 'Japan', value: 'Japan' })),
    ).toThrow(/step 1: unknown param "value"/);
    expect(() => prepareScenarioForSave(one({ target: { role: 'textbox', name: 'Name' } }, 'type'))).toThrow(/text/);
  });
});

describe('literals that may be secrets (D8)', () => {
  const save =
    (params: Record<string, unknown>, action = 'type') =>
    () =>
      prepareScenarioForSave({ name: 'x', steps: [{ action, params }] });

  it('refuses a literal under a CSS selector, a card number anywhere, a secret-looking name', () => {
    expect(save({ target: { selector: '#mk' }, text: 'hunter2' })).toThrow(/CSS selector/);
    expect(save({ target: { selector: '#mk' }, state: 'value', value: 'hunter2' }, 'wait_for')).toThrow(/CSS selector/);
    expect(save({ target: { role: 'textbox', name: 'Note' }, text: 'pay 4111 1111-1111 1111 {{x}}' })).toThrow(/card/);
    expect(save({ target: { role: 'textbox', name: 'Password' }, text: 'x' })).toThrow(/secret field/);
  });

  it('is not fooled by a CVV behind the card number, a placeholder beside the secret, code or single keys', () => {
    const note = { role: 'textbox', name: 'Note' };
    expect(save({ target: note, text: '4111 1111 1111 1111 123' })).toThrow(/card/);
    expect(save({ target: { selector: '#mk' }, text: 'hunter2{{x}}' })).toThrow(/CSS selector/);
    expect(save({ target: { role: 'textbox', name: 'Security code' }, text: '123' })).toThrow(/secret field/);
    expect(save({ expression: "document.querySelector('#p').value = 'hunter2'" }, 'eval_js')).toThrow(
      /writes a literal/,
    );
    const press = (keys: string[]) => () =>
      prepareScenarioForSave({ name: 'x', steps: keys.map((key) => ({ action: 'press', params: { key } })) });
    expect(press([...'pass'])).toThrow(/pressed in a row/);
    expect(press(['j', 'j', 'j', 'j', 'j'])).not.toThrow();
    expect(press(['g', 'i', 'Enter', 'a', 'b'])).not.toThrow();
  });

  it('keeps what is no secret', () => {
    expect(save({ target: { role: 'textbox', name: 'Phones' }, text: '0912 345 678 0987 654 321' })).not.toThrow();
    expect(save({ expression: "document.querySelector('#p').value === 'x'" }, 'eval_js')).not.toThrow();
    expect(save({ expression: "document.querySelector('#p').value = '{{pw}}'" }, 'eval_js')).not.toThrow();
    expect(save({ target: { selector: '#mk' }, text: '{{pw}}' })).not.toThrow();
    expect(save({ target: { role: 'textbox', name: 'Passenger name' }, text: 'An' })).not.toThrow();
    // 16 digits that fail the Luhn check: an order number
    expect(save({ target: { role: 'textbox', name: 'Order' }, text: '4111111111111112' })).not.toThrow();
  });
});
