import { describe, it, expect } from 'vitest';

import { createCommandQueue, CancelledError } from '../src/background/command-queue.js';

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe('command queue (R4)', () => {
  it('runs commands on the same lane one after another', async () => {
    const q = createCommandQueue();
    const order: string[] = [];
    const gate = deferred();
    const a = q.run('a', 'tab:1', async () => {
      order.push('a:start');
      await gate.promise;
      order.push('a:end');
    });
    const b = q.run('b', 'tab:1', () => {
      order.push('b:start');
      return Promise.resolve();
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(order).toEqual(['a:start']);
    gate.resolve();
    await Promise.all([a, b]);
    expect(order).toEqual(['a:start', 'a:end', 'b:start']);
  });

  it('runs different lanes and lane-less commands independently', async () => {
    const q = createCommandQueue();
    const gate = deferred();
    const blocked = q.run('a', 'tab:1', () => gate.promise);
    await expect(q.run('b', 'tab:2', () => Promise.resolve('two'))).resolves.toBe('two');
    await expect(q.run('c', null, () => Promise.resolve('free'))).resolves.toBe('free');
    gate.resolve();
    await blocked;
  });

  it('skips a queued command that was cancelled (never runs)', async () => {
    const q = createCommandQueue();
    const gate = deferred();
    let ran = false;
    const a = q.run('a', 'tab:1', () => gate.promise);
    const b = q.run('b', 'tab:1', () => {
      ran = true;
      return Promise.resolve();
    });
    expect(q.cancel('b')).toBe(true);
    await expect(b).rejects.toThrow(/before it ran/);
    gate.resolve();
    await a;
    await new Promise((r) => setTimeout(r, 0));
    expect(ran).toBe(false);
  });

  it('answers a running command at once on cancel, aborts its signal, lane waits for it to settle', async () => {
    const q = createCommandQueue();
    const finish = deferred();
    let sawAbort = false;
    const order: string[] = [];
    const a = q.run('a', 'tab:1', async (signal) => {
      signal.addEventListener('abort', () => (sawAbort = true));
      await finish.promise;
      order.push('a:settled');
    });
    const b = q.run('b', 'tab:1', () => {
      order.push('b:start');
      return Promise.resolve();
    });
    await new Promise((r) => setTimeout(r, 0));
    q.cancel('a');
    const err = await a.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CancelledError);
    expect((err as CancelledError).code).toBe('COMMAND_CANCELLED');
    expect(sawAbort).toBe(true);
    expect(order).toEqual([]); // b must not overlap the half-finished a
    finish.resolve();
    await b;
    expect(order).toEqual(['a:settled', 'b:start']);
  });

  it('a failing command does not block its lane; cancel of unknown id is a no-op', async () => {
    const q = createCommandQueue();
    await expect(q.run('a', 'tab:1', async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await expect(q.run('b', 'tab:1', () => Promise.resolve('ok'))).resolves.toBe('ok');
    expect(q.cancel('nope')).toBe(false);
    expect(q.size()).toBe(0);
  });

  it('cancelAll (socket lost, R9): running command aborted, queued one never runs', async () => {
    const q = createCommandQueue();
    let ranB = false;
    let aborted = false;
    const a = q.run(
      'a',
      'tab:1',
      (signal) =>
        new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => {
            aborted = true;
            resolve();
          });
        }),
    );
    const b = q.run('b', 'tab:1', () => {
      ranB = true;
      return Promise.resolve();
    });
    await new Promise((r) => setTimeout(r, 0)); // let a start
    expect(q.cancelAll()).toBe(2);
    await expect(a).rejects.toBeInstanceOf(CancelledError);
    await expect(b).rejects.toBeInstanceOf(CancelledError);
    await new Promise((r) => setTimeout(r, 10));
    expect(aborted).toBe(true);
    expect(ranB).toBe(false);
    expect(q.cancelAll()).toBe(0);
  });

  it('R60: a follow-up waits at the front of its lane, behind the running command only', async () => {
    const q = createCommandQueue();
    const order: string[] = [];
    const step = (name: string) => () =>
      new Promise<void>((r) =>
        setTimeout(() => {
          order.push(name);
          r();
        }, 5),
      );
    const all = [
      q.run('c1', 'tab:1', step('click1')),
      q.run('c2', 'tab:1', step('click2')),
      q.run('c3', 'tab:1', step('click3')),
    ];
    await new Promise((r) => setTimeout(r, 0)); // click1 is running
    all.push(q.run('s1', 'tab:1', step('snap1'), { first: true }));
    all.push(q.run('s2', 'tab:1', step('snap2'), { first: true }));
    await Promise.all(all);
    expect(order).toEqual(['click1', 'snap1', 'snap2', 'click2', 'click3']);
    expect(q.size()).toBe(0);
  });
});
