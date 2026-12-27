/**
 * browser_handle_dialog (ROADMAP R6): ARM a one-shot answer for the next JS
 * dialog (alert/confirm/prompt/beforeunload) of a tab, BEFORE the action that
 * opens it. Verified: a debugger attached after the dialog opened cannot answer
 * it (Page.enable hangs, "No dialog is showing"), so arming first is the only
 * reliable way. Uses the shared debugger attach; free of chrome.* for tests.
 */

export interface DialogPolicy {
  accept: boolean;
  promptText?: string;
}

export interface HandledDialog {
  type: string;
  message: string;
  accepted: boolean;
  at: number;
  error?: string;
}

export interface DialogArmDeps {
  acquire(tabId: number): Promise<() => void>;
  send(tabId: number, method: string, params?: Record<string, unknown>): Promise<unknown>;
  /** subscribe to debugger events of every tab; returns unsubscribe */
  onEvent(fn: (tabId: number, method: string, params: unknown) => void): () => void;
  now?: () => number;
  /** applied to the dialog's text before it is cut */
  redact?: (s: string) => string;
}

interface Arm {
  policy: DialogPolicy;
  timer: ReturnType<typeof setTimeout>;
  release: () => void;
  off: () => void;
}

export function createDialogArms(deps: DialogArmDeps) {
  const now = deps.now ?? Date.now;
  const redact = deps.redact ?? ((s: string) => s);
  const arms = new Map<number, Arm>();
  const handled = new Map<number, HandledDialog>();

  function disarm(tabId: number): boolean {
    const a = arms.get(tabId);
    if (!a) return false;
    arms.delete(tabId);
    clearTimeout(a.timer);
    a.off();
    a.release();
    return true;
  }

  async function arm(tabId: number, policy: DialogPolicy, timeoutMs: number): Promise<unknown> {
    const replaced = disarm(tabId);
    const release = await deps.acquire(tabId);
    const off = deps.onEvent((t, method, params) => {
      if (t !== tabId || method !== 'Page.javascriptDialogOpening' || arms.get(tabId)?.off !== off) return;
      const d = (params ?? {}) as { type?: string; message?: string };
      const record = (error?: string): void => {
        handled.set(tabId, {
          type: d.type ?? 'unknown',
          message: redact(String(d.message ?? '')).slice(0, 200),
          accepted: policy.accept,
          at: now(),
          ...(error ? { error } : {}),
        });
      };
      const answer: Record<string, unknown> = { accept: policy.accept };
      if (policy.promptText !== undefined) answer.promptText = policy.promptText;
      void deps
        .send(tabId, 'Page.handleJavaScriptDialog', answer)
        .then(
          () => record(),
          (e: unknown) => record(e instanceof Error ? e.message : String(e)),
        )
        .finally(() => disarm(tabId)); // one-shot
    });
    const timer = setTimeout(() => disarm(tabId), timeoutMs);
    arms.set(tabId, { policy, timer, release, off });
    try {
      // dialog events only flow once Page is enabled — must happen before the dialog
      await deps.send(tabId, 'Page.enable');
    } catch (e) {
      disarm(tabId);
      throw e;
    }
    return { armed: true, accept: policy.accept, timeoutMs, replacedPrevious: replaced };
  }

  return {
    arm,
    disarm,
    isArmed: (tabId: number): boolean => arms.has(tabId),
    /** the dialog answered for tabId since `since` (ms epoch), consumed once */
    takeHandled(tabId: number, since: number): HandledDialog | undefined {
      const h = handled.get(tabId);
      if (!h || h.at < since) return undefined;
      handled.delete(tabId);
      return h;
    },
  };
}
export type DialogArms = ReturnType<typeof createDialogArms>;
