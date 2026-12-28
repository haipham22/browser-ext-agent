import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PageCommand } from '../src/shared/types.js';

let tab = { id: 1, windowId: 1, active: true, url: 'https://ok.example/' };
let frames: Array<{ frameId: number; result: string[] }> = [];
/** what happens on the user's side while the picture is taken */
let meanwhile = (): void => {};
const sendToPage = vi.fn((_tab: number, cmd: PageCommand, frameId: number): Promise<unknown> => {
  if (frameId === 7 && cmd.action === 'prepare_screenshot') return new Promise(() => {});
  return Promise.resolve({ ok: true, result: {} });
});

vi.mock('../src/background/page-messaging.js', () => ({ sendToPage }));
vi.mock('../src/background/page-tabs.js', () => ({ blockedDomains: () => ['bank.example'] }));
vi.mock('../src/background/sw-state.js', () => ({
  PageError: class extends Error {
    constructor(code: string, detail: string) {
      super(`${code}: ${detail}`);
    }
  },
}));

const { screenshot } = await import('../src/background/page-capture.js');

beforeEach(() => {
  tab = { id: 1, windowId: 1, active: true, url: 'https://ok.example/' };
  frames = [{ frameId: 0, result: ['https://ok.example/'] }];
  meanwhile = () => {};
  sendToPage.mockClear();
  vi.stubGlobal('chrome', {
    tabs: {
      get: () => Promise.resolve({ ...tab }),
      captureVisibleTab: () => (meanwhile(), Promise.resolve('data:image/png;base64,AA')),
    },
    scripting: { executeScript: () => Promise.resolve(frames) },
  });
});

const take = () => screenshot({ tabId: 1, background: false });
const sent = (action: string) => sendToPage.mock.calls.filter(([, cmd]) => cmd.action === action).map((c) => c[2]);

describe('screenshot', () => {
  it('returns no picture when the tab, its page or a frame changed while it was taken, and unmasks', async () => {
    await expect(take()).resolves.toMatchObject({ dataUrl: expect.stringContaining('base64') as unknown });
    meanwhile = () => (tab.active = false);
    await expect(take()).rejects.toThrow(/TAB_NOT_ACTIVE/);
    tab.active = true;
    meanwhile = () => (tab.url = 'https://bank.example/');
    await expect(take()).rejects.toThrow(/COMMAND_CANCELLED/);
    tab.url = 'https://ok.example/';
    meanwhile = () => frames.push({ frameId: 5, result: ['https://bank.example/pay'] });
    await expect(take()).rejects.toThrow(/COMMAND_CANCELLED/);
    expect(sent('finish_screenshot')).toEqual([0, 0, 0, 0]);
  });

  it('a frame that never answers hides every frame and is not waited for again', async () => {
    vi.useFakeTimers();
    frames.push({ frameId: 7, result: ['https://slow.example/'] });
    const picture = take();
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(picture).resolves.toHaveProperty('dataUrl');
    vi.useRealTimers();
    expect(sendToPage).toHaveBeenCalledWith(1, expect.objectContaining({ params: { hideFrames: true } }), 0);
    expect(sent('finish_screenshot')).toEqual([0]);
  });
});
