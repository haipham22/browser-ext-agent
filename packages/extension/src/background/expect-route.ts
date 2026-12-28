import { EXPECT_KINDS, type ExpectDeps, type ExpectKind, withExpect } from './expect-outcome.js';
import { httpError } from './page-navigation.js';
import { getPageTabId, isBlockedDomain } from './page-tabs.js';
import { PageError, openedTabs } from './sw-state.js';

export const expectDeps: ExpectDeps = {
  get: (id) => chrome.tabs.get(id),
  onUpdated: chrome.tabs.onUpdated,
  onCreated: chrome.tabs.onCreated,
  onRemoved: chrome.tabs.onRemoved,
  isBlocked: (url) => isBlockedDomain(url),
  openedBy: (tab, tabId) => openedTabs.openedBy(tab, tabId),
  fail: (code, message) => new PageError(code, message),
};

/** A dead address "loads" the browser's own error page: that is no successful navigation. */
async function assertLoaded(outcome: unknown, kind: ExpectKind): Promise<unknown> {
  const page = (outcome as Record<string, { tabId?: number; blocked?: boolean } | undefined>)[kind];
  if (page?.tabId !== undefined && !page.blocked) await httpError(page.tabId);
  return outcome;
}

/** R13 (D62): arm the expected navigation/popup before the click/press is dispatched. */
export async function expecting(
  p: Record<string, unknown>,
  signal: AbortSignal,
  dispatch: () => Promise<unknown>,
  synthetic = false,
): Promise<unknown> {
  const kind = p.expect as ExpectKind | undefined;
  if (kind !== undefined && !EXPECT_KINDS.includes(kind))
    throw new PageError('INVALID_PARAMS', `expect must be one of ${EXPECT_KINDS.join(', ')}`);
  const tabId = kind ? await getPageTabId(p) : 0;
  const spec = { kind, tabId, timeoutMs: p.expectTimeoutMs as number | undefined, synthetic };
  if (!kind) return dispatch();
  if (kind !== 'popup') return assertLoaded(await withExpect(expectDeps, spec, signal, dispatch), kind);
  const watch = openedTabs.watch(tabId);
  const outcome = await withExpect(expectDeps, spec, signal, dispatch).finally(() => watch.stop());
  return assertLoaded(outcome, kind);
}
