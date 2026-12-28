import { abortableSleep } from './command-queue.js';
import { assertTabAllowed, tabBlocked } from './domain-guard.js';
import { blockedDomains, getPageTabId } from './page-tabs.js';
import type { HandledDialog } from './dialog-arm.js';
import { PageError, dialogs, openDialogs, openedTabs } from './sw-state.js';
import { shownUrl } from './sw-stores.js';

/** Navigation: open/load a URL, wait for a tab to finish loading, wait for a URL, settle after a click (D17). */

const NO_TAB = /^No tab with id/i;

/** Local files are read only through browser_attach_files and its allowed folders (D52); data:/javascript: never open as a page; extension pages hold the user's settings. */
function assertOpenable(url: string): void {
  // chrome.tabs resolves a relative URL against the extension: "popup.html" opened the extension's own page (dogfood r4)
  if (!/^\s*[a-z][a-z0-9+.-]*:/i.test(url))
    throw new PageError(
      'INVALID_URL',
      `"${url.slice(0, 80)}" is not an absolute URL — pass http(s)://… (not performed)`,
    );
  if (!/^\s*(https?:|about:blank\s*$)/i.test(url)) {
    throw new PageError(
      'INVALID_URL',
      'only http(s) pages are opened — no data:, javascript:, file:, chrome: or extension URLs (not performed)',
    );
  }
}

/** Chrome's own "This site can't be reached" page: no script runs there. */
export const ERROR_PAGE = /error page/i;

const PROBE_MS = 1_000;

/** HTTP status of the loaded page when it is an error; throws when nothing loaded at all. */
export async function httpError(tabId: number): Promise<number | undefined> {
  const probe = chrome.scripting.executeScript({
    target: { tabId },
    injectImmediately: true,
    func: () =>
      (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.responseStatus,
  });
  try {
    // a dialog opened while loading blocks the page: never wait for it here
    const r = await Promise.race([probe, new Promise<undefined>((resolve) => setTimeout(resolve, PROBE_MS))]);
    const status = r?.[0]?.result;
    return typeof status === 'number' && status >= 400 ? status : undefined;
  } catch (e) {
    if (ERROR_PAGE.test(e instanceof Error ? e.message : String(e)))
      throw new PageError('NAVIGATION_FAILED', `tab ${tabId} is open on the error page`);
    return undefined; // chrome://, about: — not scriptable, but loaded
  }
}

/** Leave or close a tab. An armed "Stay" answer ends the wait: `stayed` says the tab did not move. */
export async function leaveTab<T>(
  tabId: number,
  work: () => Promise<T>,
): Promise<{ done: T } | { stayed: ReturnType<typeof stayedOutcome> }> {
  const stay = dialogs.whenStayed(tabId);
  try {
    return await Promise.race([
      openDialogs.leave(tabId, work).then((done) => ({ done })),
      stay.dialog.then((d) => ({ stayed: stayedOutcome(d) })),
    ]);
  } finally {
    stay.stop();
  }
}

const stayedOutcome = (d: HandledDialog) => ({
  stayed: true,
  dialog: { type: d.type, message: d.message, accepted: d.accepted },
  note: 'the page asked "Leave site?" and the armed answer was Stay: the tab did not move',
});

/** Navigate: wait for load (tabs.onUpdated, 15s timeout), return title+url. */
export async function navigate(
  url: string,
  tabId: number | undefined,
  signal: AbortSignal,
  // R50: a new tab opened while another agent drives the front one must not push that one to the background
  openActive = true,
): Promise<{ tabId?: number; title?: string; url?: string; httpStatus?: number; stayed?: boolean }> {
  // Chrome silently drops top-level data:/javascript: navigations from an extension: the call waited 15 s and reported the OLD page (dogfood)
  assertOpenable(url);
  // a background tab (when allowed, D46) is navigated in place — never activated
  if (tabId != null) tabId = await getPageTabId({ tabId });
  const previous = tabId ? (await chrome.tabs.get(tabId)).url : undefined;
  const id = tabId ?? (await chrome.tabs.create({ url, active: openActive })).id;
  if (!id) throw new PageError('TAB_NOT_FOUND', 'no tab id after create');
  const left = await leaveTab(id, async () => {
    if (tabId) await chrome.tabs.update(tabId, { url });
    return waitTabComplete(id, 15_000, signal, url);
  });
  const done = await chrome.tabs.get(id);
  if ('stayed' in left) return { tabId: id, title: done.title, url: done.url, ...left.stayed };
  const loaded = left.done;
  // A3: the URL checked above may redirect onto a blocked domain — report no title/url then
  if (tabBlocked(done, blockedDomains())) {
    // leave nothing behind: every later call on that tab, closing it included, would be refused
    await (tabId ? chrome.tabs.update(id, { url: 'about:blank' }) : chrome.tabs.remove(id));
    const now = tabId ? `tab ${tabId} now shows about:blank` : 'the tab was closed';
    throw new PageError('DOMAIN_BLOCKED', `the URL ended on a blocked domain after redirects; ${now}`);
  }
  if (!loaded && previous !== undefined && done.url === previous && previous !== url) {
    throw new PageError(
      'COMMAND_TIMEOUT',
      `tab ${id} still shows the previous page after 15s — a dialog may be open in it, or the server does not answer`,
    );
  }
  if (/^chrome-extension:/i.test(done.url ?? ''))
    throw new PageError(
      'NAVIGATION_FAILED',
      `the address led to an extension page, which cannot be opened this way; tab ${id} stays there`,
    );
  const status = await httpError(id);
  return { tabId: done.id, title: done.title, url: done.url, ...(status ? { httpStatus: status } : {}) };
}

/** Resolves true when the tab finished loading, false when the time ran out. */
export function waitTabComplete(id: number, timeoutMs: number, signal: AbortSignal, url?: string): Promise<boolean> {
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
      resolve(false); // waited too long -> still return, agent can snapshot to check state
    }, timeoutMs);
    const onAbort = (): void => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new PageError('COMMAND_CANCELLED', 'navigation wait cancelled'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const listener = (tabId: number, info: chrome.tabs.TabChangeInfo) => {
      if (tabId === id && info.status === 'complete') {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve(true);
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
}

/** wait_for state "url" (R3): tab URL contains the given string. Timeout = WAIT_TIMEOUT, never success. */
export async function waitUrl(tabId: number, part: string, timeoutMs: number, signal: AbortSignal): Promise<unknown> {
  const start = Date.now();
  for (;;) {
    const tab = await chrome.tabs.get(tabId);
    // the page may have moved to a blocked site since the command was checked
    assertTabAllowed(tab, blockedDomains());
    const url = tab.url ?? '';
    if (url.includes(part)) return { state: 'url', ms: Date.now() - start, url };
    if (Date.now() - start >= timeoutMs) {
      throw new PageError(
        'WAIT_TIMEOUT',
        `url does not contain "${part}" after ${timeoutMs}ms (last: ${await shownUrl(url)})`,
      );
    }
    await abortableSleep(100, signal);
  }
}

export const NAV_GRACE_MS = 500;

/**
 * Click/type may start a navigation -> wait for it to finish loading before
 * returning, so the auto-attached snapshot never reads the OLD page (D17).
 * No navigation within the grace (plain SPA click) -> return. A slower JS redirect is what
 * `expect: "navigation"` is for (D62, R42).
 */
async function waitNavSettle(tabId: number, signal: AbortSignal): Promise<void> {
  const before = (await chrome.tabs.get(tabId)).url;
  // D17/D92: only the grace looks for a navigation start (a link or submit starts within ~100 ms;
  // 2 s made every plain click slow); the 12s cap bounds the load.
  const grace = Date.now() + NAV_GRACE_MS;
  const deadline = Date.now() + 12_000;
  let navStarted = false;
  while (Date.now() < grace) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'loading' || (tab.url && tab.url !== before)) {
      navStarted = true;
      break;
    }
    await abortableSleep(50, signal);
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

export interface InputOutcome {
  tabClosed?: true;
  note?: string;
  /** the page opened a tab: the one to go on with */
  openedTab?: number;
  /** every tab it opened, when more than one */
  openedTabs?: number[];
}

export const TAB_CLOSED = {
  tabClosed: true,
  note: '[evidence: DISPATCHED_UNCONFIRMED] the tab closed right after the input: whether the page finished (a form sent, an order placed) is not known — check before relying on it or repeating it',
} as const;

/** Tabs that still exist and show a page (not a browser or extension page), and which of them is in front. */
async function pagesAmong(ids: number[]): Promise<Array<{ id: number; active: boolean }>> {
  const found = await Promise.all(ids.map((id) => chrome.tabs.get(id).catch(() => null)));
  return found.flatMap((t) =>
    t?.id !== undefined && /^(https?:|about:blank|$)/.test(t.url || t.pendingUrl || '')
      ? [{ id: t.id, active: t.active }]
      : [],
  );
}

/**
 * Run an input and report what became of its tab: wait for the navigation it started, name the tabs it opened.
 * A tab that closes after the input was acknowledged is an outcome, not TAB_NOT_FOUND "safe to retry"
 * (a retry submitted twice).
 */
export async function withInputOutcome<T extends object>(
  tabId: number,
  signal: AbortSignal,
  dispatch: () => Promise<T>,
): Promise<T & InputOutcome> {
  const watch = openedTabs.watch(tabId);
  try {
    const result = await dispatch();
    const outcome: InputOutcome = {};
    try {
      await openDialogs.race(tabId, () => waitNavSettle(tabId, signal));
    } catch (e) {
      if (!(e instanceof Error && NO_TAB.test(e.message))) throw e;
      Object.assign(outcome, TAB_CLOSED);
    }
    const pages = await pagesAmong(watch.opened);
    if (pages.length > 0) outcome.openedTab = (pages.find((p) => p.active) ?? pages.at(-1)!).id;
    if (pages.length > 1) outcome.openedTabs = pages.map((p) => p.id);
    return { ...result, ...outcome };
  } finally {
    watch.stop();
  }
}
