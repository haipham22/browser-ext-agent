import { ExtAgentError, hasNoAddress, isBlockedUrl } from '@haipham22/browser-ext-agent-shared';

/**
 * blockedDomains enforcement in the SW (A3, D49), free of chrome.* for tests.
 * Every command that reads or acts on a page is checked against the tab's
 * CURRENT url (and the url it is navigating to) — not only the URL navigate was
 * given, which redirects, tab_new and later commands used to bypass. Frames: the
 * content script checks its own location (main.ts), which covers a blocked iframe
 * addressed by frameId.
 */
export const DOMAIN_GUARDED_ACTIONS: ReadonlySet<string> = new Set([
  // navigate with a tabId replaces the page on that tab — leaving a blocked page is acting on it (dogfood)
  'navigate',
  'snapshot',
  'click',
  'type',
  'press',
  'select_option',
  'set_checked',
  'scroll',
  'wait_for',
  'console_logs',
  'screenshot',
  'eval_js',
  'handle_dialog',
  'frame_list',
  'attach_files',
  'find',
  'tab_select',
  'tab_close',
]);

export interface TabInfo {
  id?: number;
  url?: string;
  pendingUrl?: string;
  title?: string;
  active?: boolean;
  openerTabId?: number;
}

export function tabBlocked(tab: TabInfo, blockedDomains: readonly string[]): boolean {
  return isBlockedUrl(tab.url, blockedDomains) || isBlockedUrl(tab.pendingUrl, blockedDomains);
}

export function assertTabAllowed(tab: TabInfo, blockedDomains: readonly string[]): void {
  // the error names no url/title: the agent must not learn where a blocked tab is
  if (tabBlocked(tab, blockedDomains))
    throw new ExtAgentError('DOMAIN_BLOCKED', `tab ${tab.id ?? '?'} is on a blocked domain`);
}

/** tab_list: a blocked tab shows only that it exists (A3). */
export function tabListView(tabs: TabInfo[], blockedDomains: readonly string[]): Array<Record<string, unknown>> {
  const blocked = new Set(tabs.filter((t) => tabBlocked(t, blockedDomains)).map((t) => t.id));
  return tabs.map((t) => {
    const blank = blockedDomains.length > 0 && hasNoAddress(t.url);
    if (blocked.has(t.id) || (blank && blocked.has(t.openerTabId)))
      return { id: t.id, active: t.active, blocked: true };
    // a page wrote this title and its site is not known here (the opener may be gone): the address alone is shown
    if (blank) return { id: t.id, url: t.url, active: t.active };
    return { id: t.id, title: t.title, url: t.url, active: t.active };
  });
}
