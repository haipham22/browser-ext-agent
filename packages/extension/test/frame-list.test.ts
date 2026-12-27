import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// any chrome.* path resolves to a callable stub, so the SW singletons load without a browser
function chromeStub(): unknown {
  const fn = (): unknown => Promise.resolve({});
  return new Proxy(fn, { get: (_t, k) => (k === 'then' ? undefined : chromeStub()), apply: () => Promise.resolve({}) });
}

let frameList: (tabId: number) => Promise<unknown>;
let timeoutMs: number;
const executeScript = vi.fn();

beforeAll(async () => {
  const stub = chromeStub() as { scripting: unknown };
  vi.stubGlobal(
    'chrome',
    new Proxy(stub, { get: (t, k) => (k === 'scripting' ? { executeScript } : (Reflect.get(t, k) as unknown)) }),
  );
  const m = await import('../src/background/page-messaging.js');
  frameList = m.frameList;
  timeoutMs = m.FRAME_LIST_TIMEOUT_MS;
});

afterEach(() => {
  vi.useRealTimers();
  executeScript.mockReset();
});

describe('R27 frame list', () => {
  it('injects immediately and trims child-frame URLs (query, length), keeps the top URL whole', async () => {
    const longPath = `https://ads.example.net/${'x'.repeat(300)}`;
    executeScript.mockResolvedValue([
      { frameId: 0, result: { where: ['https://site.example/page?q=1'], title: 'Top', name: '' } },
      { frameId: 4, result: { where: ['https://ads.example.net/slot?gdpr=1&cb=123#x'], title: '', name: 'ad' } },
      { frameId: 5, result: { where: [`${longPath}?t=1`], title: '', name: '' } },
    ]);
    const res = (await frameList(1)) as { frameId: number; url: string }[];
    expect(executeScript.mock.calls[0]![0]).toMatchObject({
      target: { tabId: 1, allFrames: true },
      injectImmediately: true,
    });
    expect(res[0]!.url).toBe('https://site.example/page?q=1');
    expect(res[1]!.url).toBe('https://ads.example.net/slot');
    expect(res[2]!.url).toHaveLength(151);
    expect(res[2]!.url.endsWith('…')).toBe(true);
  });

  it('a frame that never answers fails fast with COMMAND_TIMEOUT instead of hanging', async () => {
    vi.useFakeTimers();
    executeScript.mockReturnValue(new Promise(() => {}));
    const p = frameList(1);
    const check = expect(p).rejects.toMatchObject({ code: 'COMMAND_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(timeoutMs);
    await check;
  });
});
