import type { ActivityEntry } from '../shared/types.js';
import {
  clip,
  maskTypedText,
  same,
  redactDeep,
  summarizeParams,
  summarizeResult,
  targetOf,
  typedTextMayShow,
} from './activity-log-params.js';

export { TYPED_MASK, clip, maskTypedText, summarizeParams, summarizeResult, targetOf } from './activity-log-params.js';

/**
 * Activity log behind the side panel (D32): every command the agent sends is
 * recorded with status, duration and a SHORT result summary. Free of chrome.*
 * so it can be unit-tested; the SW plugs storage.session in as load/save.
 */

export const MAX_ENTRIES = 300;

/** Keepalive/config pushes (D20) would drown the log. */
export function shouldLog(action: string): boolean {
  // run_begin / run_end are the journal's bookkeeping, not agent actions (dogfood r2)
  return action !== 'apply_config' && action !== 'run_begin' && action !== 'run_end';
}

export interface ActivityLogDeps {
  /** applied to every stored string (target, params, summary, error) — the user's sensitivePatterns */
  redact?: (s: string) => string;
  load(): Promise<ActivityEntry[]>;
  save(entries: ActivityEntry[]): unknown;
  now?: () => number;
  max?: number;
}

export interface ActivityLog {
  start(cmd: { action: string; params?: Record<string, unknown> }): string;
  /** params: what the row may show now that the command is over (a script's code) */
  finish(
    id: string,
    outcome: { ok: true; result: unknown } | { ok: false; error: string },
    params?: Record<string, unknown>,
  ): void;
  note(text: string): void;
  clear(): void;
  /** resolves after pending mutations and the save they triggered */
  flush(): Promise<void>;
}

export function createActivityLog(deps: ActivityLogDeps): ActivityLog {
  const now = deps.now ?? Date.now;
  const max = deps.max ?? MAX_ENTRIES;
  const redact = deps.redact ?? same;
  // unmasked type params, memory only, until the command finishes
  const typed = new Map<string, Record<string, unknown>>();
  let entries: ActivityEntry[] = [];
  let seq = 0;
  const pending: (() => void)[] = [];
  let drainQueued = false;
  // every mutation waits for the initial load (SW restarts keep the old log)
  let chain: Promise<void> = deps.load().then(
    (loaded) => {
      entries = Array.isArray(loaded) ? loaded : [];
    },
    () => {},
  );

  // a burst of mutations (same tick) is applied in one pass + one storage write
  function mutate(fn: () => void): void {
    pending.push(fn);
    if (drainQueued) return;
    drainQueued = true;
    chain = chain.then(() => {
      drainQueued = false;
      for (const f of pending.splice(0)) f();
      if (entries.length > max) entries.splice(0, entries.length - max);
      void deps.save(entries.slice());
    });
  }

  return {
    start(cmd) {
      const id = `${now()}-${++seq}`;
      const ts = now();
      const shown = maskTypedText(cmd.action, cmd.params);
      if (shown !== cmd.params && cmd.params) typed.set(id, cmd.params);
      mutate(() => {
        entries.push({
          id,
          ts,
          kind: 'command',
          action: cmd.action,
          target: redact(targetOf(redactDeep(shown, redact) as Record<string, unknown> | undefined)),
          params: summarizeParams(shown, redact),
          ...(typeof cmd.params?.session === 'string' ? { session: cmd.params.session.slice(0, 4) } : {}),
          status: 'running',
        });
      });
      return id;
    },
    finish(id, outcome, params) {
      const end = now();
      const original = typed.get(id);
      typed.delete(id);
      mutate(() => {
        const e = entries.find((x) => x.id === id);
        if (!e) return;
        e.ms = end - e.ts;
        if (params) e.params = summarizeParams(params, redact);
        if (outcome.ok) {
          e.status = 'ok';
          e.summary = summarizeResult(e.action, outcome.result, redact);
          if (original && typedTextMayShow(original, outcome.result)) {
            e.target = redact(targetOf(redactDeep(original, redact) as Record<string, unknown>));
            e.params = summarizeParams(original, redact);
          }
        } else {
          e.status = 'error';
          e.error = clip(redact(outcome.error));
        }
      });
    },
    note(text) {
      const ts = now();
      mutate(() => {
        const last = entries.at(-1);
        if (last?.kind === 'connection' && last.target === text) return; // no repeated status rows
        entries.push({
          id: `${ts}-${++seq}`,
          ts,
          kind: 'connection',
          action: 'connection',
          target: text,
          status: 'info',
        });
      });
    },
    clear() {
      mutate(() => {
        entries = [];
      });
    },
    async flush() {
      await chain;
    },
  };
}
