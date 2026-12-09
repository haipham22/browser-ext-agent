import type { ActivityEntry } from '../shared/types.js';

/**
 * Activity log behind the side panel (D32): every command the agent sends is
 * recorded with status, duration and a SHORT result summary. Free of chrome.*
 * so it can be unit-tested; the SW plugs storage.session in as load/save.
 */

export const MAX_ENTRIES = 300;
const MAX_STR = 300;

export function clip(s: string, n = MAX_STR): string {
  return s.length > n ? `${s.slice(0, n)}… (+${s.length - n} chars)` : s;
}

/** Keepalive/config pushes (D20) would drown the log. */
export function shouldLog(action: string): boolean {
  return action !== 'apply_config';
}

function clipDeep(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return clip(v);
  if (depth >= 3 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => clipDeep(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clipDeep(x, depth + 1)]));
}

export function summarizeParams(p: Record<string, unknown> | undefined): Record<string, unknown> {
  return (clipDeep(p ?? {}) as Record<string, unknown>) ?? {};
}

/** One-line "what" for the row: url, ref/target + text, expression, direction, tab. */
export function targetOf(p: Record<string, unknown> | undefined): string {
  if (!p) return '';
  const s = (v: unknown, n = 60) => clip(String(v), n);
  if (p.url) return s(p.url, 100);
  const scenario = (p.scenario as { name?: unknown } | undefined)?.name ?? (typeof p.name === 'string' ? p.name : undefined);
  if (scenario != null) return `scenario "${s(scenario, 60)}"`;
  const parts: string[] = [];
  if (p.ref) parts.push(`ref=${s(p.ref, 20)}`);
  if (p.target) parts.push(`target=${s(JSON.stringify(p.target), 80)}`);
  if (p.text != null) parts.push(`"${s(p.text, 40)}"`);
  if (p.key != null) parts.push(`key ${s(p.key, 30)}`);
  if (p.option != null) parts.push(`option ${s(JSON.stringify(p.option), 60)}`);
  if (p.checked != null) parts.push(`checked=${String(p.checked)}`);
  if (p.frameId != null) parts.push(`frame ${s(p.frameId, 10)}`);
  if (p.expression != null) parts.push(s(p.expression, 80));
  if (p.direction) parts.push(s(p.direction, 10) + (p.amount != null ? ` ${s(p.amount, 10)}` : ''));
  if (p.tabId != null && parts.length === 0) parts.push(`tab ${s(p.tabId, 20)}`);
  return parts.join(' ');
}

/** Short result text — never stores image data. */
export function summarizeResult(action: string, result: unknown): string {
  if (result && typeof result === 'object') {
    const r = result as Record<string, unknown>;
    if (typeof r.dataUrl === 'string') return `image ${Math.round((r.dataUrl.length * 3) / 4 / 1024)} KB`;
    if (action === 'snapshot' && typeof r.outline === 'string') {
      const lines = r.outline.split('\n');
      return `${lines.length} lines\n` + lines.slice(0, 3).map((l) => clip(l, 120)).join('\n');
    }
  }
  if (result === undefined) return '';
  return clip(JSON.stringify(result) ?? String(result));
}

export interface ActivityLogDeps {
  load(): Promise<ActivityEntry[]>;
  save(entries: ActivityEntry[]): unknown;
  now?: () => number;
  max?: number;
}

export interface ActivityLog {
  start(cmd: { action: string; params?: Record<string, unknown> }): string;
  finish(id: string, outcome: { ok: true; result: unknown } | { ok: false; error: string }): void;
  note(text: string): void;
  clear(): void;
  /** resolves after pending mutations and the save they triggered */
  flush(): Promise<void>;
}

export function createActivityLog(deps: ActivityLogDeps): ActivityLog {
  const now = deps.now ?? Date.now;
  const max = deps.max ?? MAX_ENTRIES;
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
      mutate(() => {
        entries.push({
          id,
          ts,
          kind: 'command',
          action: cmd.action,
          target: targetOf(cmd.params),
          params: summarizeParams(cmd.params),
          status: 'running',
        });
      });
      return id;
    },
    finish(id, outcome) {
      const end = now();
      mutate(() => {
        const e = entries.find((x) => x.id === id);
        if (!e) return;
        e.ms = end - e.ts;
        if (outcome.ok) {
          e.status = 'ok';
          e.summary = summarizeResult(e.action, outcome.result);
        } else {
          e.status = 'error';
          e.error = clip(outcome.error);
        }
      });
    },
    note(text) {
      const ts = now();
      mutate(() => {
        const last = entries[entries.length - 1];
        if (last?.kind === 'connection' && last.target === text) return; // no repeated status rows
        entries.push({ id: `${ts}-${++seq}`, ts, kind: 'connection', action: 'connection', target: text, status: 'info' });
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
