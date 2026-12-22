/**
 * Background-tab mode (ROADMAP R5, D46 — revisits D25). Off by default: page commands run on the
 * active tab only. When the user turns it on in the popup, a page command may name a background
 * tab by `tabId`; it then runs with CDP focus emulation so focus-dependent input (focus events,
 * `document.hasFocus()`, editors that ignore unfocused documents) behaves as in a focused tab.
 * Free of chrome.* so it can be unit-tested.
 */

export interface PageTabChoice {
  tabId: number;
  /** true = not the active tab of the current window (needs focus emulation, CDP screenshot) */
  background: boolean;
}

export type PageTabRefusal = { code: 'TAB_NOT_ACTIVE' | 'TAB_NOT_FOUND'; message: string };

/** Which tab a page command acts on. `requested` = the command's tabId param, if any. */
export function choosePageTab(
  requested: unknown,
  activeId: number,
  allowBackground: boolean,
  tabExists: boolean,
): PageTabChoice | PageTabRefusal {
  if (requested == null || requested === activeId) return { tabId: activeId, background: false };
  if (typeof requested !== 'number' || !Number.isInteger(requested)) {
    return { code: 'TAB_NOT_FOUND', message: `tabId must be an integer (got ${JSON.stringify(requested)})` };
  }
  // an id that names no tab is TAB_NOT_FOUND whatever the toggle says — "run tab_select" would be a dead end (dogfood)
  if (!tabExists)
    return { code: 'TAB_NOT_FOUND', message: `no tab ${requested} — browser_tab_list shows the open tabs` };
  if (!allowBackground) {
    return {
      code: 'TAB_NOT_ACTIVE',
      message: `tab ${requested} is not the active tab — run tab_select first (background tabs are off in the extension popup)`,
    };
  }
  return { tabId: requested, background: true };
}

export interface FocusApi {
  /** attach the debugger (shared pool); call the returned function once when done */
  acquire(tabId: number): Promise<() => void>;
  send(tabId: number, method: string, params?: Record<string, unknown>): Promise<unknown>;
}

export interface FocusEmulation {
  /** run fn with Emulation.setFocusEmulationEnabled on for the tab; nested calls share one enable */
  run<T>(tabId: number, fn: () => Promise<T>): Promise<T>;
  active(tabId: number): boolean;
}

export function createFocusEmulation(api: FocusApi, onError: (e: unknown) => void): FocusEmulation {
  const depth = new Map<number, number>();

  return {
    active: (tabId) => (depth.get(tabId) ?? 0) > 0,
    async run(tabId, fn) {
      const d = depth.get(tabId) ?? 0;
      if (d > 0) {
        depth.set(tabId, d + 1);
        try {
          return await fn();
        } finally {
          depth.set(tabId, (depth.get(tabId) ?? 1) - 1);
        }
      }
      const release = await api.acquire(tabId);
      try {
        await api.send(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true });
      } catch (e) {
        release();
        throw e;
      }
      depth.set(tabId, 1);
      try {
        return await fn();
      } finally {
        depth.delete(tabId);
        // another holder of the shared attach (an armed dialog) may keep the debugger on: turn the
        // emulation off explicitly instead of relying on the detach
        await api.send(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: false }).catch(onError);
        release();
      }
    },
  };
}
