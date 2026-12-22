import { isBlockedUrl } from '@haipham22/browser-ext-agent-shared';
import { STORAGE_KEYS } from '../shared/types.js';
import { type PageTabChoice, choosePageTab } from './background-tabs.js';
import { PageError, swState } from './sw-state.js';

/** Which tab a page command runs on: the active tab, or an allowed background tab (D25, D46); blocked domains. */

/**
 * D25: page commands run on the active tab of the current window; a background tabId fails with
 * TAB_NOT_ACTIVE — unless the user turned on background tabs in the popup (R5, D46).
 * tab_list still returns every tab (metadata only, nothing runs in the page).
 */
export async function resolvePageTab(p: Record<string, unknown>): Promise<PageTabChoice> {
  const activeId = await getActiveTabId();
  const requested = p.tabId;
  const background = requested != null && requested !== activeId;
  const allowed = background && (await getAllowBackground());
  const exists =
    background && typeof requested === 'number'
      ? await chrome.tabs.get(requested).then(
          () => true,
          () => false,
        )
      : false;
  const choice = choosePageTab(requested, activeId, allowed, exists);
  if ('code' in choice) throw new PageError(choice.code, choice.message);
  return choice;
}

export async function getPageTabId(p: Record<string, unknown>): Promise<number> {
  return (await resolvePageTab(p)).tabId;
}

export async function getAllowBackground(): Promise<boolean> {
  const o = await chrome.storage.local.get(STORAGE_KEYS.BACKGROUND_TABS);
  return o[STORAGE_KEYS.BACKGROUND_TABS] === true;
}

export async function getActiveTabId(): Promise<number> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new PageError('NOT_ACTIVATED', 'no active tab');
  return tab.id;
}

export function blockedDomains(): string[] {
  return swState.secretConfig?.blockedDomains ?? [];
}

export function isBlockedDomain(url: string): boolean {
  return isBlockedUrl(url, blockedDomains());
}
