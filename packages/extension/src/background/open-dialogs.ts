import { ExtAgentError } from '@haipham22/browser-ext-agent-shared';

/**
 * Dialogs that opened while NOT armed (R6): reported by dialog-main.ts before
 * the native dialog blocks the page. A command that would wait on the blocked
 * page fails at once with DIALOG_OPEN instead of a 30s timeout. Chrome-free.
 */

export interface OpenDialog {
  kind: string;
  message: string;
}

export function createOpenDialogs(redact: (s: string) => string = (s) => s) {
  const open = new Map<number, OpenDialog>();
  const waiters = new Map<number, Set<(d: OpenDialog) => void>>();

  const error = (d: OpenDialog): ExtAgentError =>
    new ExtAgentError('DIALOG_OPEN', `${d.kind} "${redact(d.message).slice(0, 120)}" is waiting for the user`);

  return {
    opened(tabId: number, d: OpenDialog): void {
      open.set(tabId, d);
      for (const w of waiters.get(tabId) ?? []) w(d);
    },
    closed(tabId: number): void {
      open.delete(tabId);
    },
    /** Fail fast if a dialog is open; otherwise race work against one opening. */
    async guard<T>(tabId: number, work: Promise<T>): Promise<T> {
      const now = open.get(tabId);
      if (now) {
        work.catch(() => {}); // abandoned: it settles once the user answers
        throw error(now);
      }
      let w: ((d: OpenDialog) => void) | undefined;
      const blocked = new Promise<never>((_, reject) => {
        w = (d) => reject(error(d));
        let set = waiters.get(tabId);
        if (!set) {
          set = new Set();
          waiters.set(tabId, set);
        }
        set.add(w);
      });
      try {
        return await Promise.race([work, blocked]);
      } finally {
        waiters.get(tabId)?.delete(w!);
        work.catch(() => {});
      }
    },
  };
}
