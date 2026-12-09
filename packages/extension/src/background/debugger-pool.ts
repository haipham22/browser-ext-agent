/**
 * One chrome.debugger attachment per tab, shared by everything that needs it
 * (trusted click/scroll/press, eval_js, armed dialogs — R6). Chrome allows one
 * attach per tab and extension: two features attaching on their own would fail
 * with "Another debugger is already attached". Refcounted: the last release
 * detaches. Free of chrome.* so it can be unit-tested.
 */

export interface DebuggerApi {
  attach(tabId: number): Promise<void>;
  detach(tabId: number): Promise<void>;
}

export interface DebuggerPool {
  /** attach (or join the existing attach); call the returned function exactly once when done */
  acquire(tabId: number): Promise<() => void>;
  /** chrome.debugger.onDetach (user cancelled the banner, tab closed): forget the attach */
  detached(tabId: number): void;
  holders(tabId: number): number;
}

interface Hold {
  count: number;
  ready: Promise<void>;
}

export function createDebuggerPool(api: DebuggerApi): DebuggerPool {
  const holds = new Map<number, Hold>();
  // a re-attach must wait for a detach still in flight
  const detaching = new Map<number, Promise<void>>();

  async function acquire(tabId: number): Promise<() => void> {
    let h = holds.get(tabId);
    if (!h) {
      const prev = detaching.get(tabId) ?? Promise.resolve();
      const fresh: Hold = { count: 0, ready: prev.then(() => api.attach(tabId)) };
      fresh.ready.catch(() => {
        if (holds.get(tabId) === fresh) holds.delete(tabId);
      });
      holds.set(tabId, fresh);
      h = fresh;
    }
    const hold = h;
    hold.count++;
    try {
      await hold.ready;
    } catch (e) {
      hold.count--;
      throw e;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      hold.count--;
      if (hold.count > 0 || holds.get(tabId) !== hold) return;
      holds.delete(tabId);
      const d = api.detach(tabId).catch(() => undefined);
      detaching.set(tabId, d);
      void d.then(() => {
        if (detaching.get(tabId) === d) detaching.delete(tabId);
      });
    };
  }

  return {
    acquire,
    detached: (tabId) => {
      holds.delete(tabId);
    },
    holders: (tabId) => holds.get(tabId)?.count ?? 0,
  };
}
