import { describe, it, expect } from 'vitest';

import { ExtAgentError, parseKeyCombo, prepareScenarioForSave } from '../src/index.js';

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return e instanceof ExtAgentError ? e.code : 'OTHER';
  }
  return 'OK';
};

describe('parseKeyCombo (R6)', () => {
  it('named keys', () => {
    expect(parseKeyCombo('Enter')).toEqual({ key: 'Enter', code: 'Enter', keyCode: 13, text: '\r', modifiers: 0 });
    expect(parseKeyCombo('esc')).toMatchObject({ key: 'Escape', keyCode: 27 });
    expect(parseKeyCombo('ArrowDown')).toMatchObject({ key: 'ArrowDown', keyCode: 40 });
    expect(parseKeyCombo('F5')).toMatchObject({ key: 'F5', keyCode: 116 });
    expect(parseKeyCombo('Space')).toMatchObject({ key: ' ', text: ' ' });
  });

  it('characters and shift', () => {
    expect(parseKeyCombo('a')).toEqual({ key: 'a', code: 'KeyA', keyCode: 65, text: 'a', modifiers: 0 });
    expect(parseKeyCombo('Shift+a')).toMatchObject({ key: 'A', text: 'A', modifiers: 8 });
    expect(parseKeyCombo('7')).toMatchObject({ code: 'Digit7', text: '7' });
    expect(parseKeyCombo('/')).toMatchObject({ key: '/', text: '/' });
  });

  it('shortcuts carry modifiers and type no text', () => {
    const c = parseKeyCombo('Control+a');
    expect(c).toMatchObject({ key: 'a', modifiers: 2 });
    expect(c.text).toBeUndefined();
    expect(parseKeyCombo('Meta+Shift+K')).toMatchObject({ key: 'K', modifiers: 12 });
    expect(parseKeyCombo('ctrl++')).toMatchObject({ key: '+', modifiers: 2 });
    expect(parseKeyCombo('+')).toMatchObject({ key: '+', text: '+' });
  });

  it('rejects junk', () => {
    expect(code(() => parseKeyCombo(''))).toBe('INVALID_PARAMS');
    expect(code(() => parseKeyCombo('Hyper+a'))).toBe('INVALID_PARAMS');
    expect(code(() => parseKeyCombo('Enterr'))).toBe('INVALID_PARAMS');
    expect(code(() => parseKeyCombo('Control+'))).toBe('INVALID_PARAMS'); // the plus key is "Control++"
  });

  it('saved scenarios validate press keys and refuse frame ids', () => {
    const step = (params: Record<string, unknown>, action = 'press') => ({ name: 's', steps: [{ action, params }] });
    expect(code(() => prepareScenarioForSave(step({ key: 'Enter' })))).toBe('OK');
    expect(code(() => prepareScenarioForSave(step({ key: 'Bogus+x' })))).toBe('INVALID_PARAMS');
    expect(code(() => prepareScenarioForSave(step({ target: { name: 'Go' }, frameId: 3 }, 'click')))).toBe(
      'INVALID_PARAMS',
    );
    expect(code(() => prepareScenarioForSave(step({ target: { name: 'Size' }, option: 'L' }, 'select_option')))).toBe(
      'OK',
    );
    expect(code(() => prepareScenarioForSave(step({ option: 'L' }, 'select_option')))).toBe('INVALID_PARAMS');
  });
});
