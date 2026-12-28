import { describe, it, expect, vi } from 'vitest';

import {
  createActivityLog,
  shouldLog,
  summarizeResult,
  targetOf,
  clip,
  MAX_ENTRIES,
} from '../src/background/activity-log.js';
import { maskCode } from '../src/background/activity-log-secrets.js';
import type { ActivityEntry } from '../src/shared/types.js';

it('code that presses keys shows none of its strings', () => {
  const code = "/* don't */ for (const k of 'hunter2') await browser.press({key: k}); log(`x`) // it's";
  expect(maskCode(code)).toBe("/* don't */ for (const k of '•••') await browser.press({key: k}); log(`•••`) // it's");
  expect(maskCode("click({target: {name: 'Save'}})")).toBe("click({target: {name: 'Save'}})");
});

function setup(initial: ActivityEntry[] = [], max?: number, redact?: (s: string) => string) {
  let t = 1000;
  const saves: ActivityEntry[][] = [];
  const save = vi.fn((e: ActivityEntry[]) => saves.push(e));
  const log = createActivityLog({ load: () => Promise.resolve(initial), save, now: () => t, max, redact });
  return { log, save, saves, tick: (ms: number) => (t += ms), last: () => saves.at(-1) ?? [] };
}

describe('activity log', () => {
  it('start -> finish ok records status, duration and summary', async () => {
    const { log, tick, last } = setup();
    const id = log.start({ action: 'navigate', params: { url: 'https://example.com' } });
    await log.flush();
    expect(last()[0]).toMatchObject({ action: 'navigate', target: 'example.com', status: 'running' });
    tick(250);
    log.finish(id, { ok: true, result: { title: 'Example' } });
    await log.flush();
    expect(last()[0]).toMatchObject({ status: 'ok', ms: 250, summary: '{"title":"Example"}' });
  });

  it('R48: a row names the MCP session that sent it (short tag), none for stdio', async () => {
    const { log, last } = setup();
    log.start({ action: 'click', params: { ref: 'e1', session: 'a1b2c3d4e5f6' } });
    log.start({ action: 'click', params: { ref: 'e2' } });
    await log.flush();
    expect(last().map((e) => e.session)).toEqual(['a1b2', undefined]);
  });

  it('R52: the target column is redacted before it is shortened (a JWT cut first escaped its pattern)', async () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlc2lnbmF0dXJl';
    const redact = (t: string) => t.replace(/eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g, '[REDACTED]');
    const { log, last } = setup([], undefined, redact);
    log.start({ action: 'navigate', params: { url: `https://a.example/cb?token=${jwt}` } });
    await log.flush();
    expect(JSON.stringify(last()[0])).not.toContain('eyJhbGci');
  });

  it('finish with an error marks the row as error', async () => {
    const { log, last } = setup();
    const id = log.start({ action: 'click', params: { ref: 'e12' } });
    log.finish(id, { ok: false, error: 'ELEMENT_NOT_FOUND: e12' });
    await log.flush();
    expect(last()[0]).toMatchObject({ target: 'ref=e12', status: 'error', error: 'ELEMENT_NOT_FOUND: e12' });
  });

  it('keeps only the newest N entries', async () => {
    const { log, last } = setup([], 5);
    for (let i = 0; i < 8; i++) log.start({ action: 'snapshot', params: { n: i } });
    await log.flush();
    expect(last()).toHaveLength(5);
    expect(last()[0]!.params).toEqual({ n: 3 });
    expect(MAX_ENTRIES).toBe(300);
  });

  it('coalesces a burst of mutations into one save', async () => {
    const { log, save } = setup();
    log.start({ action: 'a' });
    log.start({ action: 'b' });
    log.start({ action: 'c' });
    await log.flush();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('appends to the log loaded from storage (SW restart) and clear() empties it', async () => {
    const old: ActivityEntry = { id: 'x', ts: 1, kind: 'command', action: 'tab_list', target: '', status: 'ok' };
    const { log, last } = setup([old]);
    log.start({ action: 'snapshot' });
    await log.flush();
    expect(last().map((e) => e.action)).toEqual(['tab_list', 'snapshot']);
    log.clear();
    await log.flush();
    expect(last()).toEqual([]);
  });

  it('connection notes skip consecutive duplicates', async () => {
    const { log, last } = setup();
    log.note('connected');
    log.note('connected');
    log.note('disconnected');
    await log.flush();
    expect(last().map((e) => e.target)).toEqual(['connected', 'disconnected']);
  });
});

describe('summaries', () => {
  it('never stores screenshot image data', () => {
    const dataUrl = 'data:image/png;base64,' + 'A'.repeat(40_000);
    const s = summarizeResult('screenshot', { dataUrl });
    expect(s).toMatch(/^image \d+ KB$/);
    expect(s).not.toContain('base64');
  });

  it('snapshot -> line count + first lines', () => {
    const s = summarizeResult('snapshot', { outline: 'a\nb\nc\nd\ne' });
    expect(s).toBe('5 lines\na\nb\nc');
  });

  it('clips long strings in params and results', async () => {
    const { log, last } = setup();
    log.start({ action: 'eval_js', params: { expression: 'x'.repeat(1000) } });
    await log.flush();
    expect(String(last()[0]!.params!.expression).length).toBeLessThan(400);
    expect(summarizeResult('eval_js', 'y'.repeat(1000)).length).toBeLessThan(400);
    expect(clip('abc', 2)).toBe('ab… (+1 chars)');
  });

  it('targetOf builds a one-line description', () => {
    expect(targetOf({ ref: 'e3', text: 'hello' })).toBe('ref=e3 "hello"');
    expect(targetOf({ direction: 'down', amount: 600 })).toBe('down 600');
    expect(targetOf({ tabId: 7 })).toBe('tab 7');
  });

  it('apply_config (keepalive) is not logged', () => {
    expect(shouldLog('apply_config')).toBe(false);
    expect(shouldLog('click')).toBe(true);
  });
});

describe('typed text and secrets in the log (A5)', () => {
  it('type text is masked while running, shown once the field proved non-secret', async () => {
    const { log, last } = setup();
    const id = log.start({ action: 'type', params: { target: { role: 'textbox', name: 'Search' }, text: 'shoes' } });
    await log.flush();
    expect(JSON.stringify(last()[0])).not.toContain('shoes');
    log.finish(id, { ok: true, result: { typed: 'e1', verified: 'exact' } });
    await log.flush();
    expect(last()[0]!.params!.text).toBe('shoes');
    expect(last()[0]!.target).toContain('"shoes"');
  });

  it('stays masked when the page says sensitive, the target looks secret, or the command failed', async () => {
    const { log, last } = setup();
    const a = log.start({ action: 'type', params: { ref: 'e2', text: 'hunter2' } });
    log.finish(a, { ok: true, result: { typed: 'e2', sensitive: true } });
    const b = log.start({ action: 'type', params: { target: { role: 'textbox', name: 'Mật khẩu' }, text: 'hunter3' } });
    log.finish(b, { ok: true, result: { typed: 'e3' } });
    const c = log.start({ action: 'type', params: { ref: 'e4', text: 'hunter4' } });
    log.finish(c, { ok: false, error: 'TYPE_VERIFY_FAILED: x' });
    await log.flush();
    const all = JSON.stringify(last());
    for (const s of ['hunter2', 'hunter3', 'hunter4']) expect(all).not.toContain(s);
  });

  it('sensitivePatterns apply to target, params, summary and error', async () => {
    const red = (s: string) => s.replace(/sk-[a-z]{6,}/g, '[REDACTED]');
    const { log, last } = setup([], undefined, red);
    const id = log.start({ action: 'eval_js', params: { expression: 'use("sk-abcdefgh")' } });
    log.finish(id, { ok: true, result: { value: 'sk-zyxwvuts' } });
    const id2 = log.start({ action: 'navigate', params: { url: 'https://x.test/?k=sk-qwertyui' } });
    log.finish(id2, { ok: false, error: 'EVAL_FAILED: sk-asdfghjk' });
    await log.flush();
    expect(JSON.stringify(last())).not.toMatch(/sk-[a-z]{6,}/);
  });
});
