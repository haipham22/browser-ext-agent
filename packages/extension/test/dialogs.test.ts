import { describe, it, expect, vi } from 'vitest';

import { createDebuggerPool } from '../src/background/debugger-pool.js';
import { createDialogArms } from '../src/background/dialog-arm.js';
import { createOpenDialogs } from '../src/background/open-dialogs.js';

describe('debugger pool (R6)', () => {
  it('shares one attach per tab and detaches after the last release', async () => {
    const attach = vi.fn(async () => {});
    const detach = vi.fn(async () => {});
    const pool = createDebuggerPool({ attach, detach });
    const r1 = await pool.acquire(1);
    const r2 = await pool.acquire(1);
    expect(attach).toHaveBeenCalledTimes(1);
    r1();
    r1(); // double release is a no-op
    expect(detach).not.toHaveBeenCalled();
    r2();
    expect(detach).toHaveBeenCalledTimes(1);
    (await pool.acquire(1))();
    expect(attach).toHaveBeenCalledTimes(2);
  });

  it('a failed attach is not cached', async () => {
    let fail = true;
    const pool = createDebuggerPool({
      attach: () => {
        if (fail) return Promise.reject(new Error('nope'));
        return Promise.resolve();
      },
      detach: async () => {},
    });
    await expect(pool.acquire(1)).rejects.toThrow('nope');
    fail = false;
    expect(typeof (await pool.acquire(1))).toBe('function');
  });

  it('an external detach forgets the attach', async () => {
    const attach = vi.fn(async () => {});
    const pool = createDebuggerPool({ attach, detach: async () => {} });
    await pool.acquire(1);
    pool.detached(1);
    await pool.acquire(1);
    expect(attach).toHaveBeenCalledTimes(2);
  });

  it('R20: a banner the user dismissed is not silently re-attached until reset()', async () => {
    const attach = vi.fn(async () => {});
    const pool = createDebuggerPool({ attach, detach: async () => {} });
    await pool.acquire(1);
    pool.detached(1, 'canceled_by_user');
    await expect(pool.acquire(1)).rejects.toMatchObject({ code: 'DEBUGGER_DISMISSED' });
    await expect(pool.acquire(1)).rejects.toThrow(/not performed/);
    expect(attach).toHaveBeenCalledTimes(1);
    await pool.acquire(2); // other tabs are unaffected
    pool.detached(3, 'target_closed');
    await pool.acquire(3);
    pool.reset();
    await pool.acquire(1);
    expect(attach).toHaveBeenCalledTimes(4);
  });
});

function armSetup() {
  const sent: Array<[string, unknown]> = [];
  let listener: ((tabId: number, method: string, params: unknown) => void) | null = null;
  const release = vi.fn();
  const arms = createDialogArms({
    acquire: () => Promise.resolve(release),
    send: (_t, method, params) => {
      sent.push([method, params]);
      return Promise.resolve();
    },
    onEvent: (fn) => {
      listener = fn;
      return () => {
        listener = null;
      };
    },
    now: () => 100,
  });
  return {
    arms,
    sent,
    release,
    fire: (tabId: number, params: unknown) => listener?.(tabId, 'Page.javascriptDialogOpening', params),
  };
}

describe('dialog arms (R6)', () => {
  it('enables Page, answers the next dialog once, then releases', async () => {
    const { arms, sent, release, fire } = armSetup();
    await arms.arm(7, { accept: false, promptText: 'hi' }, 30_000);
    expect(sent[0]).toEqual(['Page.enable', undefined]);
    const stay = arms.whenStayed(7);
    fire(8, { type: 'alert', message: 'other tab' }); // ignored
    fire(7, { type: 'confirm', message: 'Sure?' });
    await new Promise((r) => setTimeout(r, 0));
    expect(sent[1]).toEqual(['Page.handleJavaScriptDialog', { accept: false, promptText: 'hi' }]);
    expect(arms.isArmed(7)).toBe(false);
    expect(release).toHaveBeenCalledTimes(1);
    expect(arms.takeHandled(7, 50)).toEqual({ type: 'confirm', message: 'Sure?', accepted: false, at: 100 });
    expect(arms.takeHandled(7, 50)).toBeUndefined(); // consumed
    await arms.arm(7, { accept: false }, 30_000);
    fire(7, { type: 'beforeunload', message: '' });
    expect(await stay.dialog).toMatchObject({ type: 'beforeunload', accepted: false });
  });

  it('times out and disarms', async () => {
    vi.useFakeTimers();
    try {
      const { arms, release } = armSetup();
      await arms.arm(1, { accept: true }, 1_000);
      vi.advanceTimersByTime(1_000);
      expect(arms.isArmed(1)).toBe(false);
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('open dialogs (R6)', () => {
  it('fails a pending command as soon as an unarmed dialog opens, and new ones at once', async () => {
    const d = createOpenDialogs();
    const pending = d.guard(3, () => new Promise(() => {}));
    await Promise.resolve();
    d.opened(3, { kind: 'confirm', message: 'Delete?' });
    await expect(pending).rejects.toMatchObject({ code: 'DIALOG_OPEN' });
    // not even started: sent to the blocked page, a click would run once the user answers
    const work = vi.fn(() => Promise.resolve(1));
    await expect(d.guard(3, work)).rejects.toThrow(/not performed/);
    expect(work).not.toHaveBeenCalled();
    d.closed(3);
    await expect(d.guard(3, work)).resolves.toBe(1);
  });

  it('a dialog faked by the page neither fails a command nor locks the tab', async () => {
    const d = createOpenDialogs(undefined, () => Promise.resolve(true));
    let finish: (v: number) => void = () => {};
    const pending = d.guard(3, () => new Promise<number>((r) => (finish = r)));
    d.opened(3, { kind: 'confirm', message: 'fake' });
    await new Promise((r) => setTimeout(r, 0));
    finish(1);
    await expect(pending).resolves.toBe(1);
    d.opened(3, { kind: 'confirm', message: 'fake' });
    await expect(d.guard(3, () => Promise.resolve(2))).resolves.toBe(2);
  });

  it('one lost ping while a page is replaced is not a "Leave site?" question', async () => {
    const answers = vi.fn(() => Promise.resolve(true)).mockResolvedValueOnce(false);
    const d = createOpenDialogs(undefined, answers);
    d.opened(3, { kind: 'beforeunload', message: '' });
    await expect(d.guard(3, () => Promise.resolve(1))).resolves.toBe(1);
  });

  it('leaving a tab passes an open alert, but not a "Leave site?" question', async () => {
    const d = createOpenDialogs();
    d.opened(3, { kind: 'alert', message: 'x' });
    await expect(d.leave(3, () => Promise.resolve('left'))).resolves.toBe('left');
    const leaving = d.leave(3, () => new Promise(() => {}));
    d.opened(3, { kind: 'beforeunload', message: '' });
    await expect(leaving).rejects.toThrow(/Leave site/);
    await expect(d.leave(3, () => Promise.resolve('left'))).rejects.toThrow(/not performed/);
  });
});
