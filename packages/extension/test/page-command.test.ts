// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SecretConfig } from '@haipham22/browser-ext-agent-shared';

import { runPageCommand } from '../src/content/page-command.js';

const config = (c: Partial<SecretConfig> = {}): SecretConfig => ({
  blockedDomains: [],
  blockedSelectors: [],
  sensitivePatterns: [],
  ...c,
});
const run = (action: string, params: Record<string, unknown> = {}, c?: Partial<SecretConfig>) =>
  runPageCommand(action, params, new AbortController().signal, config(c));

beforeEach(() => {
  document.body.innerHTML = '<h1>Hello</h1><p>key sk-abcdefgh12345678</p>';
  vi.spyOn(window, 'getComputedStyle').mockReturnValue({
    display: 'block',
    visibility: 'visible',
  } as CSSStyleDeclaration);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 10,
    y: 10,
    width: 120,
    height: 24,
    top: 10,
    left: 10,
    bottom: 34,
    right: 130,
    toJSON: () => ({}),
  });
});

describe('page command (content script)', () => {
  it('answers a snapshot with the redacted outline', async () => {
    const r = await run('snapshot', {}, { sensitivePatterns: ['sk-[a-z0-9]{8,}'] });
    expect(r.ok).toBe(true);
    const text = JSON.stringify(r);
    expect(text).toContain('Hello');
    expect(text).not.toContain('sk-abcdefgh12345678');
  });

  it('refuses every action in a frame on a blocked domain, but still unmasks a screenshot (A3)', async () => {
    const blocked = { blockedDomains: [location.hostname || 'localhost'] };
    expect(await run('snapshot', {}, blocked)).toMatchObject({ ok: false, error: { code: 'DOMAIN_BLOCKED' } });
    expect(await run('finish_screenshot', {}, blocked)).toEqual({ ok: true, result: { done: true } });
  });

  it('turns a thrown error into its code, an unknown action included', async () => {
    expect(await run('fly')).toEqual({ ok: false, error: { code: 'UNKNOWN_ACTION', message: 'UNKNOWN_ACTION: fly' } });
    expect(await run('click', { ref: 'e999' })).toMatchObject({ ok: false, error: { code: 'ELEMENT_NOT_FOUND' } });
  });

  it('console_logs labels page text as untrusted', async () => {
    const r = await run('console_logs');
    expect(r).toMatchObject({
      ok: true,
      result: { entries: [], note: expect.stringContaining('untrusted') as unknown },
    });
  });

  it('routes every page action to its handler (a bad call answers with its code, never throws)', async () => {
    const missing = { ref: 'e999' };
    for (const [action, params] of [
      ['click', missing],
      ['type', { ...missing, text: 'x' }],
      ['focus', missing],
      ['select_option', { ...missing, value: 'a' }],
      ['set_checked', { ...missing, checked: true }],
      ['attach_files', { ...missing, files: [] }],
      ['scroll', { ...missing, direction: 'down' }],
    ] as const)
      expect(await run(action, params), action).toMatchObject({
        ok: false,
        error: { code: expect.stringMatching(/^(ELEMENT_NOT_FOUND|INVALID_PARAMS)$/) as unknown },
      });
    expect(await run('find', { target: { selector: 'h1' } })).toMatchObject({ ok: true });
    expect(await run('wait_for', { text: 'Hello', timeoutMs: 100 })).toMatchObject({ ok: true });
    expect(await run('click_coords', { x: 20, y: 20 })).toHaveProperty('ok');
    expect(await run('prepare_screenshot')).toMatchObject({ ok: true, result: { cssWidth: window.innerWidth } });
    expect(await run('finish_screenshot')).toEqual({ ok: true, result: { done: true } });
  });
});
