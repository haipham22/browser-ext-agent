import { abortableSleep } from './command-queue.js';
import { tabBlocked } from './domain-guard.js';
import { blockedDomains, getPageTabId } from './page-tabs.js';
import { PageError } from './sw-state.js';

/** Navigation: open/load a URL, wait for a tab to finish loading, wait for a URL, settle after a click (D17). */

/** Navigate: wait for load (tabs.onUpdated, 15s timeout), return title+url. */
export async function navigate(url: string, tabId: number | undefined, signal: AbortSignal): Promise<unknown> {
  // Chrome silently drops top-level data:/javascript: navigations from an extension: the call waited 15 s and reported the OLD page (dogfood)
  if (/^(data|javascript):/i.test(url)) throw new PageError('INVALID_URL', 'Chrome does not open data: or javascript: URLs as a page — serve the content over http(s) (not performed)');
  // a background tab (when allowed, D46) is navigated in place — never activated
  if (tabId != null) tabId = await getPageTabId({ tabId });
  let tab: chrome.tabs.Tab;
  if (tabId) {
    tab = await chrome.tabs.update(tabId, { url });
  } else {
    tab = await chrome.tabs.create({ url, active: true });
  }
  if (!tab.id) throw new PageError('TAB_NOT_FOUND', 'no tab id after create');
  await waitTabComplete(tab.id, 15_000, signal, url);
  const done = await chrome.tabs.get(tab.id);
  // A3: the URL checked above may redirect onto a blocked domain — report no title/url then
  if (tabBlocked(done, blockedDomains())) {
    throw new PageError('DOMAIN_BLOCKED', `tab ${done.id} ended on a blocked domain after redirects`);
  }
  return { tabId: done.id, title: done.title, url: done.url };
}

export function waitTabComplete(id: number, timeoutMs: number, signal: AbortSignal, url?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // about:blank is complete before the listener exists — no onUpdated ever comes for it (15 s wait, dogfood)
    if (url) {
      void chrome.tabs.get(id).then(
        (t) => {
          if (t.status === 'complete' && !t.pendingUrl && t.url === url) listener(id, { status: 'complete' });
        },
        () => {},
      );
    }
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      signal.removeEventListener('abort', onAbort);
      resolve(); // waited too long -> still return, agent can snapshot to check state
    }, timeoutMs);
    const onAbort = (): void => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new PageError('COMMAND_CANCELLED', 'navigation wait cancelled'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const listener = (
      tabId: number,
      info: chrome.tabs.TabChangeInfo,
    ) => {
      if (tabId === id && info.status === 'complete') {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
}

/** wait_for state "url" (R3): tab URL contains the given string. Timeout = WAIT_TIMEOUT, never success. */
export async function waitUrl(tabId: number, part: string, timeoutMs: number, signal: AbortSignal): Promise<unknown> {
  const start = Date.now();
  for (;;) {
    const url = (await chrome.tabs.get(tabId)).url ?? '';
    if (url.includes(part)) return { state: 'url', ms: Date.now() - start, url };
    if (Date.now() - start >= timeoutMs) {
      throw new PageError('WAIT_TIMEOUT', `url does not contain "${part}" after ${timeoutMs}ms (last: ${url})`);
    }
    await abortableSleep(100, signal);
  }
}

/**
 * Click/type may start a navigation -> wait for it to finish loading before
 * returning, so the auto-attached snapshot never reads the OLD page (D17).
 * No navigation within the 2s grace (plain SPA click) -> return immediately.
 */
export async function waitNavSettle(tabId: number, signal: AbortSignal): Promise<void> {
  const before = (await chrome.tabs.get(tabId)).url;
  // D17: only the 2s grace looks for a navigation start; the 12s cap bounds the load.
  // (Polling the start until the 12s cap made every plain SPA click take 12s.)
  const grace = Date.now() + 2_000;
  const deadline = Date.now() + 12_000;
  let navStarted = false;
  while (Date.now() < grace) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'loading' || (tab.url && tab.url !== before)) {
      navStarted = true;
      break;
    }
    await abortableSleep(100, signal);
  }
  if (!navStarted) return;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete') {
      // brief pause for content-script re-injection + first paint
      await abortableSleep(300, signal);
      return;
    }
    await abortableSleep(100, signal);
  }
}
