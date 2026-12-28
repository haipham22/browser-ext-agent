/**
 * `expect` on click/press (ROADMAP R13, D62): the listener is armed BEFORE the
 * action is dispatched, so a fast navigation or popup cannot slip past it. A
 * failed wait never re-dispatches — the action already happened.
 */

export const EXPECT_KINDS = ['navigation', 'popup'] as const;
export type ExpectKind = (typeof EXPECT_KINDS)[number];
export const DEFAULT_EXPECT_MS = 10_000;

export type TabInfo = {
  id?: number;
  url?: string;
  title?: string;
  status?: string;
  openerTabId?: number;
  pendingUrl?: string;
};
type Listener<A extends unknown[]> = {
  addListener(fn: (...a: A) => void): void;
  removeListener(fn: (...a: A) => void): void;
};

export interface ExpectDeps {
  get(tabId: number): Promise<TabInfo>;
  onUpdated: Listener<[number, { status?: string; url?: string }, TabInfo]>;
  onCreated: Listener<[TabInfo]>;
  /** R56: the acting tab closing ends the wait at once (window.close() on submit waited the full timeout) */
  onRemoved?: Listener<[number]>;
  isBlocked: (url: string) => boolean;
  /** true when the page in tabId opened this tab */
  openedBy(tab: TabInfo, tabId: number): boolean;
  /** PageError factory — keeps the module free of the SW's error class */
  fail(code: string, message: string): Error;
}

export interface ArmedExpect {
  /** resolves with the outcome; rejects with WAIT_TIMEOUT / COMMAND_CANCELLED */
  outcome: Promise<Record<string, unknown>>;
  dispose(): void;
}

function view(tab: TabInfo, isBlocked: (u: string) => boolean): Record<string, unknown> {
  const url = tab.url || tab.pendingUrl || '';
  // A3/D58: a blocked tab is reported by id only
  if (url && isBlocked(url)) return { tabId: tab.id, blocked: true };
  return { tabId: tab.id, url, title: tab.title ?? '' };
}

export function armExpect(
  deps: ExpectDeps,
  kind: ExpectKind,
  tabId: number,
  timeoutMs: number,
  signal: AbortSignal,
  synthetic = false,
): ArmedExpect {
  const cleanups: Array<() => void> = [];
  const dispose = (): void => {
    for (const c of cleanups.splice(0)) c();
  };
  const outcome = new Promise<Record<string, unknown>>((resolve, reject) => {
    let watched: number | null = kind === 'navigation' ? tabId : null;
    let started = false;
    const timer = setTimeout(() => {
      // the popup DID open but never left about:blank (window.open + document.write) — report it as is
      if (kind === 'popup' && watched !== null) {
        finish(watched, true);
        return;
      }
      dispose();
      if (kind === 'popup' && watched === null && synthetic) {
        const why =
          'Chrome blocks window.open() on a plain click. If the click changed nothing else on the page, click once more with trusted:true';
        reject(deps.fail('WAIT_TIMEOUT', `expect popup: no new tab opened within ${timeoutMs}ms — ${why}`));
        return;
      }
      const what = kind === 'popup' && watched === null ? 'no new tab opened' : `the ${kind} did not finish loading`;
      reject(
        deps.fail(
          'WAIT_TIMEOUT',
          `expect ${kind}: ${what} within ${timeoutMs}ms — the action WAS dispatched; do not repeat it, inspect the page/tabs first`,
        ),
      );
    }, timeoutMs);
    cleanups.push(() => clearTimeout(timer));
    const finish = (id: number, final = false): void => {
      deps.get(id).then(
        (tab) => {
          const url = tab.url || tab.pendingUrl || '';
          // window.open() first commits about:blank as "complete": wait for the real document
          if (!final && kind === 'popup' && (!url || url === 'about:blank')) return;
          // the title often lands just after "complete": one short re-read instead of title:""
          if (!final && kind === 'popup' && !tab.title) {
            setTimeout(() => finish(id, true), 300);
            return;
          }
          dispose();
          resolve({ [kind]: view(tab, deps.isBlocked) });
        },
        (e: unknown) => {
          dispose();
          reject(
            deps.fail(
              'WAIT_TIMEOUT',
              `expect ${kind}: tab ${id} vanished (${e instanceof Error ? e.message : String(e)})`,
            ),
          );
        },
      );
    };
    const onUpdated = (id: number, change: { status?: string; url?: string }, tab: TabInfo): void => {
      if (id !== watched) return;
      if (change.status === 'loading' || change.url) started = true;
      // a popup counts from its creation; a SPA pushState changes url on an already-complete tab
      if (tab.status === 'complete' && (started || kind === 'popup')) finish(id);
    };
    const onCreated = (tab: TabInfo): void => {
      if (watched !== null || tab.id == null || !deps.openedBy(tab, tabId)) return;
      watched = tab.id;
      if (tab.status === 'complete') finish(tab.id);
    };
    const onAbort = (): void => {
      dispose();
      reject(deps.fail('COMMAND_CANCELLED', `expect ${kind} cancelled — the action may already have run`));
    };
    const onRemoved = (id: number): void => {
      // a popup already opened keeps the wait going even if its opener closes (OAuth windows)
      if (id !== tabId || (watched !== tabId && watched !== null)) return;
      dispose();
      resolve({ tabClosed: true });
    };
    deps.onUpdated.addListener(onUpdated);
    cleanups.push(() => deps.onUpdated.removeListener(onUpdated));
    if (deps.onRemoved) {
      deps.onRemoved.addListener(onRemoved);
      cleanups.push(() => deps.onRemoved?.removeListener(onRemoved));
    }
    if (kind === 'popup') {
      deps.onCreated.addListener(onCreated);
      cleanups.push(() => deps.onCreated.removeListener(onCreated));
    }
    signal.addEventListener('abort', onAbort, { once: true });
    cleanups.push(() => signal.removeEventListener('abort', onAbort));
  });
  // a dispatch that throws disposes without awaiting: keep the rejection from going unhandled
  outcome.catch(() => {});
  return { outcome, dispose };
}

/**
 * Wrap a click/press dispatch. A dispatch error passes through untouched (the
 * action failed before or while dispatching — its own error says whether a retry is safe).
 */
export interface ExpectSpec {
  kind: ExpectKind | undefined;
  tabId: number;
  timeoutMs?: number;
  /** an untrusted input: Chrome's pop-up blocker stops the windows it opens */
  synthetic?: boolean;
}

export async function withExpect<T>(
  deps: ExpectDeps,
  spec: ExpectSpec,
  signal: AbortSignal,
  dispatch: () => Promise<T>,
): Promise<T | Record<string, unknown>> {
  const { kind, tabId, timeoutMs } = spec;
  if (!kind) return dispatch();
  const armed = armExpect(deps, kind, tabId, timeoutMs ?? DEFAULT_EXPECT_MS, signal, spec.synthetic);
  let result: T;
  try {
    result = await dispatch();
  } catch (e) {
    armed.dispose();
    throw e;
  }
  const outcome = await armed.outcome;
  const base = result && typeof result === 'object' ? (result as Record<string, unknown>) : { result };
  return { ...base, ...outcome };
}
