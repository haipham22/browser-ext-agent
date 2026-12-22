import { EXPECT_KINDS, type ExpectDeps, type ExpectKind, withExpect } from './expect-outcome.js';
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

/** R13 (D62): arm the expected navigation/popup before the click/press is dispatched. */
export async function expecting(
  p: Record<string, unknown>,
  signal: AbortSignal,
  dispatch: () => Promise<unknown>,
): Promise<unknown> {
  const kind = p.expect as ExpectKind | undefined;
  if (kind !== undefined && !EXPECT_KINDS.includes(kind))
    throw new PageError('INVALID_PARAMS', `expect must be one of ${EXPECT_KINDS.join(', ')}`);
  const tabId = kind ? await getPageTabId(p) : 0;
  const spec = { kind, tabId, timeoutMs: p.expectTimeoutMs as number | undefined };
  if (kind !== 'popup') return withExpect(expectDeps, spec, signal, dispatch);
  const watch = openedTabs.watch(tabId);
  return withExpect(expectDeps, spec, signal, dispatch).finally(() => watch.stop());
}
