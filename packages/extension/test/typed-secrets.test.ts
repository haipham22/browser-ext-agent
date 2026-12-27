import { describe, expect, it } from 'vitest';

import type { Command } from '@haipham22/browser-ext-agent-shared';

import { cleanDeep, maskFieldValues } from '../src/background/activity-log-secrets.js';
import { summarizeParams, summarizeResult } from '../src/background/activity-log.js';
import { maskTyped, readings, typedRecord } from '../src/background/typed-secrets.js';

const hash = (s: string): Promise<string> => Promise.resolve(`h(${s.length}${[...s].reverse().join('')})`);
const record = (s: string) => typedRecord(s, hash);

describe('values typed into secret fields', () => {
  it('are found inside a longer text, every time they occur', async () => {
    const known = [await record('other-Secret'), await record('Hunter2!')];
    expect(await maskTyped('Hunter2!', known, hash)).toBe('•••');
    expect(await maskTyped("a 'Hunter2!' b Hunter2!Hunter2! c", known, hash)).toBe("a '•••' b •••••• c");
    expect(await maskTyped('nothing here', known, hash)).toBe('nothing here');
    const nested = [await record('abcd'), await record('abcdefgh')];
    expect(await maskTyped('x abcdefgh y', nested, hash)).toBe('x ••• y');
    // one digit of a code counts only as the whole text
    expect(await maskTyped('room 7', [await record('7')], hash)).toBe('room 7');
    expect(await maskTyped('7', [await record('7')], hash)).toBe('•••');
  });

  it('readings adds the URL-decoded text and survives a broken escape', () => {
    expect(readings('Bearer%20abc')).toEqual(['Bearer%20abc', 'Bearer abc']);
    expect(readings('100% %ZZ')).toEqual(['100% %ZZ']);
    expect(readings('%ff%20')).toHaveLength(2);
  });
});

describe('what the activity log stores of a command', () => {
  const stored = async (action: string, params: Command['params']) =>
    JSON.stringify(await cleanDeep(maskFieldValues(action, params), (s) => Promise.resolve(s)));

  it('masks field values, dialog answers and single characters from the start', async () => {
    const pw = 'Pw-9';
    expect(await stored('wait_for', { state: 'value', value: pw, target: { selector: '#p' } })).not.toContain(pw);
    expect(await stored('handle_dialog', { accept: true, promptText: pw })).not.toContain(pw);
    expect(await stored('press', { key: 'P' })).toBe('{"key":"•••"}');
    expect(await stored('press', { key: 'Enter' })).toBe('{"key":"Enter"}');
    expect(await stored('press', { key: 'Control+a' })).toBe('{"key":"Control+a"}');
  });

  it('masks a guessed field value in a selector', async () => {
    for (const v of ['"Pw-9"', "'Pw-9'", 'Pw-9'])
      expect(await stored('find', { target: { selector: `#a input[value^=${v}] + b` } })).toBe(
        '{"target":{"selector":"#a input[value^=•••] + b"}}',
      );
    expect(await stored('click', { target: { selector: '[data-value="7"]' } })).toContain('7');
  });

  it('masks typed text in saved steps and in script code, and keeps the targets readable', async () => {
    const type = { action: 'type', params: { target: { text: 'Login' }, text: 'Pw-9' } };
    const saved = await stored('scenario_save', { scenario: { name: 'x', steps: [type] } });
    expect(saved).toContain('Login');
    expect(saved).not.toContain('Pw-9');
    const code = `await browser.type({target:{text:'Login'}, text: 'Pw-9'}); el.value = "Pw-9";`;
    const script = await stored('script_run', { code });
    expect(script).toContain('Login');
    expect(script).not.toContain('Pw-9');
  });

  it('redacts at any depth and before cutting', () => {
    const redact = (s: string) => s.replaceAll(/key-\d{20}/g, '[REDACTED]');
    const key = `key-${'7'.repeat(20)}`;
    const deep = { a: { b: { c: { d: { e: { f: { g: key } } } } } } };
    expect(JSON.stringify(summarizeParams(deep, redact))).not.toContain('777');
    expect(summarizeResult('find', { t: `${'x'.repeat(280)}${key}` }, redact)).not.toContain('777');
  });
});
