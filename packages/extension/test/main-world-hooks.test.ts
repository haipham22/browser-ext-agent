// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { CAPTURE_ATTR, LOG_DATASET_KEY, LOG_EVENT, MAX_LOG_TEXT } from '../src/content/console-channel.js';

const root = document.documentElement;
const frames: string[] = [];
const dialogs: string[] = [];
const native = { alert: vi.fn(), log: vi.fn() };

beforeAll(async () => {
  document.addEventListener(LOG_EVENT, () => frames.push(root.dataset[LOG_DATASET_KEY] ?? ''));
  document.addEventListener('bea-dialog', () => dialogs.push(root.dataset.beaDialog ?? ''));
  window.alert = native.alert;
  console.log = native.log;
  await import('../src/content/console-main.js');
  await import('../src/content/dialog-main.js');
});

const capture = async (on: boolean): Promise<void> => {
  if (on) root.setAttribute(CAPTURE_ATTR, '');
  else root.removeAttribute(CAPTURE_ATTR);
  await new Promise((r) => setTimeout(r, 0)); // the MutationObserver runs
};

describe('MAIN-world console hook', () => {
  it('leaves console native until capture is on, then hands each call over and still logs it', async () => {
    expect(console.log).toBe(native.log);
    await capture(true);
    expect(console.log).not.toBe(native.log);
    console.log('hi', { a: 1 }, new TypeError('bad'));
    expect(frames.map((f) => JSON.parse(f) as unknown)).toEqual([{ level: 'log', text: 'hi {"a":1} TypeError: bad' }]);
    expect(native.log).toHaveBeenCalledWith('hi', { a: 1 }, expect.any(TypeError));
    expect(root.dataset[LOG_DATASET_KEY]).toBeUndefined();
  });

  it('cuts long text one char over the limit and survives values JSON cannot write', () => {
    frames.length = 0;
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    console.log('x'.repeat(MAX_LOG_TEXT + 50));
    console.log(loop);
    const [long, circular] = frames.map((f) => (JSON.parse(f) as { text: string }).text);
    expect(long).toHaveLength(MAX_LOG_TEXT + 1);
    expect(circular).toBe('[object Object]');
  });

  it('restores the native console when capture goes off, but keeps a patch the page made meanwhile', async () => {
    await capture(false);
    expect(console.log).toBe(native.log);
    await capture(true);
    const pagePatch = vi.fn();
    console.warn = pagePatch;
    await capture(false);
    expect(console.warn).toBe(pagePatch);
  });
});

describe('MAIN-world dialog hook (R6)', () => {
  it('announces a dialog before it blocks and after it closes, then calls the native one', () => {
    window.alert('pay now');
    expect(native.alert).toHaveBeenCalledWith('pay now');
    expect(dialogs.map((d) => JSON.parse(d) as unknown)).toEqual([
      { phase: 'open', kind: 'alert', message: 'pay now' },
      { phase: 'closed', kind: 'alert', message: 'pay now' },
    ]);
    expect(window.alert.name).toBe('alert');
  });
});
