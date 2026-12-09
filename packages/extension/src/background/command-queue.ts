/**
 * Per-tab command lanes + cancellation (ROADMAP R4).
 *
 * - Commands on the same lane (tab) run one after another; different lanes and
 *   lane-less commands (tab_list, tab_new, ...) run independently.
 * - cancel(id): a queued command is skipped without running; a running one
 *   gets its AbortSignal fired and its caller is answered COMMAND_CANCELLED at
 *   once. The lane still waits for the task to actually settle, so the next
 *   command never overlaps a half-finished one. Input already dispatched to the
 *   page is not undone.
 * Pure (no chrome.*) so it is unit-tested.
 */

export class CancelledError extends Error {
  readonly code = 'COMMAND_CANCELLED';
  constructor(id: string, queued: boolean) {
    super(`COMMAND_CANCELLED: command ${id} cancelled ${queued ? 'before it ran (not performed)' : 'while running'}`);
  }
}

export type Task<T> = (signal: AbortSignal) => Promise<T>;

export interface CommandQueue {
  run<T>(id: string, lane: string | null, task: Task<T>): Promise<T>;
  cancel(id: string): boolean;
  /** cancel every queued/running command; returns how many */
  cancelAll(): number;
  /** commands queued or running — for tests/diagnostics */
  size(): number;
}

export function createCommandQueue(): CommandQueue {
  const tails = new Map<string, Promise<void>>();
  const active = new Map<string, { controller: AbortController; started: boolean }>();

  function run<T>(id: string, lane: string | null, task: Task<T>): Promise<T> {
    const controller = new AbortController();
    const entry = { controller, started: false };
    active.set(id, entry);
    const { signal } = controller;

    const start = (): Promise<T> => {
      if (signal.aborted) return Promise.reject(new CancelledError(id, true));
      entry.started = true;
      return task(signal);
    };
    const prev = lane ? (tails.get(lane) ?? Promise.resolve()) : Promise.resolve();
    const work = prev.then(start);

    if (lane) {
      const tail = work.then(
        () => undefined,
        () => undefined,
      );
      tails.set(lane, tail);
      void tail.then(() => {
        if (tails.get(lane) === tail) tails.delete(lane);
      });
    }
    void work.then(
      () => active.delete(id),
      () => active.delete(id),
    );

    // answer the caller as soon as it is cancelled, even if the task lingers
    const aborted = new Promise<never>((_, reject) => {
      const onAbort = (): void => reject(new CancelledError(id, !entry.started));
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
    aborted.catch(() => {}); // only observed through the race below
    return Promise.race([work, aborted]);
  }

  function cancel(id: string): boolean {
    const entry = active.get(id);
    if (!entry || entry.controller.signal.aborted) return false;
    entry.controller.abort();
    return true;
  }

  function cancelAll(): number {
    let n = 0;
    for (const id of [...active.keys()]) if (cancel(id)) n++;
    return n;
  }

  return { run, cancel, cancelAll, size: () => active.size };
}

/** Rejects with CancelledError when signal fires; otherwise resolves after ms. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('COMMAND_CANCELLED'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error('COMMAND_CANCELLED'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
