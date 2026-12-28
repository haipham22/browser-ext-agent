import { ExtAgentError } from '@haipham22/browser-ext-agent-shared';

/**
 * Dialogs that opened while NOT armed (R6): reported by dialog-watch.ts just before the native dialog blocks the
 * page. A command that would wait on the blocked page fails with DIALOG_OPEN instead of a 30s timeout.
 * The report comes through the page, which can fake one: a page that still answers has no dialog open. Chrome-free.
 */

export interface OpenDialog {
  kind: string;
  message: string;
  frameId?: number;
}

/** true when the frame still runs code, so no dialog can be open in it */
export type PageAnswers = (tabId: number, frameId: number) => Promise<boolean>;

export function createOpenDialogs(
  redact: (s: string) => string = (s) => s,
  pageAnswers: PageAnswers = () => Promise.resolve(false),
) {
  const open = new Map<number, OpenDialog>();
  const waiters = new Map<number, Set<(d: OpenDialog) => void>>();

  const error = (tabId: number, d: OpenDialog, performed: boolean): ExtAgentError => {
    const what = d.kind === 'beforeunload' ? '"Leave site?"' : `${d.kind} "${redact(d.message).slice(0, 120)}"`;
    return new ExtAgentError(
      'DIALOG_OPEN',
      `${what} is waiting for the user in tab ${tabId}${performed ? '' : ' (not performed)'}`,
    );
  };

  /** The dialog that blocks the tab right now; a faked or already answered one is forgotten. */
  async function blocking(tabId: number): Promise<OpenDialog | undefined> {
    const d = open.get(tabId);
    if (!d) return undefined;
    const answers = (): Promise<boolean> => pageAnswers(tabId, d.frameId ?? 0);
    // "Leave site?" is only a maybe: a ping lost while the page is being replaced must not count as a dialog
    const free = (await answers()) || (d.kind === 'beforeunload' && (await answers()));
    if (free && open.get(tabId) === d) open.delete(tabId);
    return open.get(tabId);
  }

  async function assertNone(tabId: number): Promise<void> {
    const d = await blocking(tabId);
    if (d) throw error(tabId, d, false);
  }

  /** Work already under way, against a dialog opening; `known` = one that was there before and does not matter. */
  async function race<T>(tabId: number, work: () => Promise<T>, known?: OpenDialog): Promise<T> {
    const set = waiters.get(tabId) ?? new Set();
    waiters.set(tabId, set);
    let fail: (e: Error) => void = () => {};
    const blocked = new Promise<never>((_, reject) => (fail = reject));
    blocked.catch(() => {});
    const waiter = (d: OpenDialog): void => fail(error(tabId, d, true));
    set.add(waiter);
    const d = open.get(tabId);
    if (d && d !== known) void blocking(tabId).then((now) => now && waiter(now));
    const running = work();
    running.catch(() => {}); // abandoned when a dialog wins: it settles once the user answers
    try {
      return await Promise.race([running, blocked]);
    } finally {
      set.delete(waiter);
      if (set.size === 0 && waiters.get(tabId) === set) waiters.delete(tabId);
    }
  }

  return {
    opened(tabId: number, d: OpenDialog): void {
      open.set(tabId, d);
      void blocking(tabId).then((now) => {
        if (now === d) for (const w of waiters.get(tabId) ?? []) w(d);
      });
    },
    closed(tabId: number): void {
      open.delete(tabId);
    },
    assertNone,
    race,
    /** Starts the work only when no dialog is open: sent to a blocked page, it would run once the user answers. */
    async guard<T>(tabId: number, work: () => Promise<T>): Promise<T> {
      await assertNone(tabId);
      return race(tabId, work);
    },
    /** Leaving or closing the tab: an alert does not stop that, "Leave site?" does. */
    async leave<T>(tabId: number, work: () => Promise<T>): Promise<T> {
      const known = open.get(tabId);
      if (known?.kind === 'beforeunload') await assertNone(tabId);
      return race(tabId, work, known);
    },
  };
}
