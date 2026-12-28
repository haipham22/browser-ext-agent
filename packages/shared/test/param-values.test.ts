import { describe, expect, it } from 'vitest';

import { assertParamValues, fillScenario, prepareScenarioForSave } from '../src/index.js';

describe('param values of steps and script calls', () => {
  it.each([
    ['snapshot', { limit: 0 }],
    ['snapshot', { limit: 'x' }],
    ['snapshot', { offset: -1 }],
    ['click', { expectTimeoutMs: 99 }],
    ['type', { text: 5 }],
    ['scroll', { amount: 1.5 }],
    ['tab_new', { url: '' }],
    ['tab_select', { tabId: 'x' }],
    ['eval_js', { expression: 5 }],
    ['wait_for', { tabId: 'x' }],
  ])('%s %j is refused, naming the field', (action, params) => {
    const key = Object.keys(params)[0]!;
    expect(() => assertParamValues(action, params, 'step 1')).toThrow(new RegExp(`step 1: ${action} ${key}: `));
  });

  it('takes what the tools take; wait_for keeps its own looser rules', () => {
    assertParamValues('snapshot', { limit: 200, offset: 0, scope: 'full', ref: undefined }, 's');
    assertParamValues('wait_for', { value: 5, url: '/done', text: 'x' }, 's');
  });

  it('a {{param}} for a number or a yes/no is filled in as one', () => {
    const saved = prepareScenarioForSave({
      name: 'Cuộn trang (kho 2)',
      steps: [
        { action: 'scroll', params: { direction: 'down', amount: '{{n}}' } },
        { action: 'set_checked', params: { target: { role: 'checkbox', name: 'A' }, checked: '{{on}}' } },
        { action: 'type', params: { target: { role: 'textbox', name: 'B' }, text: '{{n}}' } },
      ],
    });
    const { steps } = fillScenario(saved, { n: '300', on: 'false' });
    expect(steps.map((s) => s.params.amount ?? s.params.checked ?? s.params.text)).toEqual([300, false, '300']);
    expect(() =>
      prepareScenarioForSave({ name: 'x', steps: [{ action: 'scroll', params: { direction: 'down', amount: 'x' } }] }),
    ).toThrow(/scroll amount/);
  });

  it('a name with accents is the same name however it was composed', () => {
    const save = (name: string) => prepareScenarioForSave({ name, steps: [{ action: 'snapshot', params: {} }] }).name;
    expect(save('VT-Tạo đơn hàng'.normalize('NFD'))).toBe('VT-Tạo đơn hàng'.normalize('NFC'));
    expect(() => save('<b>')).toThrow(/letters/);
  });
});
