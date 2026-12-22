/**
 * Which tab did an input open? Chrome's openerTabId names the tab that was ACTIVE, not the one whose page
 * called window.open (measured on Chrome for Testing 160), so for a background tab it points at the wrong one.
 * A page-opened tab is credited to the input being watched, and only when a single tab is being watched:
 * with two at once nobody can tell, and a wrong guess sends a run into another run's page.
 */

export interface CreatedTab {
  id?: number;
  openerTabId?: number;
  /** set when the browser or an extension opened the tab; empty for window.open and target=_blank */
  pendingUrl?: string;
}

export interface OpenedTabs {
  onCreated(tab: CreatedTab): void;
  /** true when `tab` was opened by the page in tabId */
  openedBy(tab: CreatedTab, tabId: number): boolean;
  /** start before the input is dispatched */
  watch(tabId: number): { opened: number[]; stop(): unknown };
}

export function createOpenedTabs(): OpenedTabs {
  const watches = new Set<{ tabId: number; opened: number[] }>();

  const openedBy = (tab: CreatedTab, tabId: number): boolean =>
    tab.openerTabId !== undefined && !tab.pendingUrl && [...watches].every((w) => w.tabId === tabId);

  return {
    openedBy,
    onCreated(tab) {
      if (tab.id === undefined) return;
      for (const w of watches) if (openedBy(tab, w.tabId)) w.opened.push(tab.id);
    },
    watch(tabId) {
      const w = { tabId, opened: [] as number[] };
      watches.add(w);
      return { opened: w.opened, stop: () => watches.delete(w) };
    },
  };
}
