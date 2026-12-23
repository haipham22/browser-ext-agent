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
  /** first: wait at the FRONT of the lane (behind the running command only) — an action's follow-up snapshot (R60) */
  run<T>(id: string, lane: string | null, task: Task<T>, opts?: { first?: boolean }): Promise<T>;
  cancel(id: string): boolean;
  /** cancel every queued/running command; returns how many */
  cancelAll(): number;
  /** commands queued or running — for tests/diagnostics */
  size(): number;
}

type Waiter = { go: () => void; first: boolean };

export function createCommandQueue(): CommandQueue {
  // a lane is busy while one command runs; the rest wait in order (follow-ups ahead of the others)
  const lanes = new Map<string, Waiter[]>();
  const active = new Map<string, { controller: AbortController; started: boolean }>();

  function acquire(lane: string, first: boolean): Promise<void> {
    const waiting = lanes.get(lane);
    if (!waiting) {
      lanes.set(lane, []);
      return Promise.resolve();
    }
    return new Promise((go) => {
      const w = { go, first };
      // R60: five queued clicks each answered only after the LAST one, because every click's snapshot waited behind them
      const at = first ? waiting.findIndex((x) => !x.first) : -1;
      if (at < 0) waiting.push(w);
      else waiting.splice(at, 0, w);
    });
  }

  function release(lane: string): void {
    const next = lanes.get(lane)?.shift();
    if (next) next.go();
    else lanes.delete(lane);
  }

  function run<T>(id: string, lane: string | null, task: Task<T>, opts: { first?: boolean } = {}): Promise<T> {
    const controller = new AbortController();
    const entry = { controller, started: false };
    active.set(id, entry);
    const { signal } = controller;

    const start = (): Promise<T> => {
      if (signal.aborted) return Promise.reject(new CancelledError(id, true));
      entry.started = true;
      return task(signal);
    };
    const ready = lane ? acquire(lane, opts.first === true) : Promise.resolve();
    const work = ready.then(start);
    // the lane waits for the task to settle (even after a cancel), so the next command never overlaps it
    if (lane)
      void work.then(
        () => release(lane),
        () => release(lane),
      );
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
    for (const id of active.keys()) if (cancel(id)) n++;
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
