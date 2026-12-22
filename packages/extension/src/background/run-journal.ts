import {
  ExtAgentError,
  type RunEndState,
  type RunRecord,
  type RunTag,
  type ErrorCode,
  UNKNOWN_OUTCOME_CODES,
} from '@haipham22/browser-ext-agent-shared';

/**
 * Run journal (ROADMAP R9, D44): intent is written BEFORE a scenario step runs
 * and its result AFTER, in chrome.storage.local, so a run cut short by a dead
 * service worker or a dead server is reported as `interrupted` with its last
 * confirmed step. The journal never replays anything. Free of chrome.* for tests.
 */

export const MAX_RUNS = 20;

export interface RunJournalDeps {
  load(): Promise<RunRecord[]>;
  save(runs: RunRecord[]): Promise<unknown>;
  now?: () => number;
}

export interface RunJournal {
  begin(runId: string, name: string | null, actions: string[]): Promise<RunRecord>;
  /** before the step runs; throws RUN_INTERRUPTED when the run is no longer running */
  intent(tag: RunTag): Promise<void>;
  result(tag: RunTag, ok: boolean, error?: string): Promise<void>;
  end(runId: string, state: RunEndState, reason?: string): Promise<RunRecord>;
  /** every `running` run becomes `interrupted` (SW restart, socket lost) */
  interruptOpen(reason: string): Promise<number>;
  list(): Promise<RunRecord[]>;
}

export function createRunJournal(deps: RunJournalDeps): RunJournal {
  const now = deps.now ?? Date.now;
  // serialize read-modify-write so intent/result of back-to-back steps never drop one
  let chain: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };
  const mutate = <T>(fn: (runs: RunRecord[]) => T): Promise<T> =>
    exclusive(async () => {
      const runs = await deps.load();
      const out = fn(runs);
      await deps.save(runs);
      return out;
    });
  const find = (runs: RunRecord[], runId: string): RunRecord => {
    const r = runs.find((x) => x.runId === runId);
    if (!r) throw new ExtAgentError('INVALID_PARAMS', `unknown run ${runId}`);
    return r;
  };

  return {
    begin: (runId, name, actions) =>
      mutate((runs) => {
        const rec: RunRecord = {
          runId,
          name,
          state: 'running',
          startedAt: now(),
          steps: actions.map((action) => ({ action, state: 'pending' })),
        };
        runs.unshift(rec);
        runs.splice(MAX_RUNS);
        return rec;
      }),
    intent: (tag) =>
      mutate((runs) => {
        const r = find(runs, tag.runId);
        // never act on a run already declared dead — the agent must look first
        if (r.state !== 'running') throw new ExtAgentError('RUN_INTERRUPTED', `run ${tag.runId} is ${r.state}`);
        const s = r.steps[tag.step];
        if (!s) throw new ExtAgentError('INVALID_PARAMS', `run ${tag.runId} has no step ${tag.step + 1}`);
        s.state = 'intent';
      }),
    result: (tag, ok, error) =>
      mutate((runs) => {
        const s = runs.find((x) => x.runId === tag.runId)?.steps[tag.step];
        if (!s) return; // run rotated out of the journal — nothing to record
        // a step cut off mid-flight (cancel / timeout / lost socket) may have acted: it stays "intent" = outcome unknown (R36)
        const unknown = !ok && UNKNOWN_OUTCOME_CODES.has((error ?? '').split(':')[0] as ErrorCode);
        if (!unknown) s.state = ok ? 'ok' : 'failed';
        if (error) s.error = error;
      }),
    end: (runId, state, reason) =>
      mutate((runs) => {
        const r = find(runs, runId);
        // an interruption seen here first (SW restart, socket loss) wins over the runner's view
        if (r.state === 'running') {
          r.state = state;
          if (reason) r.reason = reason;
          r.endedAt = now();
        }
        return r;
      }),
    interruptOpen: (reason) =>
      mutate((runs) => {
        let n = 0;
        for (const r of runs) {
          if (r.state !== 'running') continue;
          r.state = 'interrupted';
          r.reason = reason;
          r.endedAt = now();
          n++;
        }
        return n;
      }),
    list: () => exclusive(() => deps.load()),
  };
}
