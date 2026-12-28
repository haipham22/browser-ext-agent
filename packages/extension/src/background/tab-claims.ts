import { FOCUS_GUARD_MS, FOCUS_IDLE_MS, OWNED_ACTIONS } from './tab-owners.js';
import { getActiveTabId, getAllowBackground, getPageTabId } from './page-tabs.js';
import { PageError, tabOwners } from './sw-state.js';

/** Tab ownership per MCP session (R19 / D70, R50 / D103-D107) around one routed command. */

/**
 * Focusing tab Y pushes the active tab X to the background, where its session's calls fail TAB_NOT_ACTIVE:
 * refused while another live session drives X. Going back to a tab the session already owns stays allowed
 * (else the two would lock each other out), and with background tabs on nobody needs the focus.
 */
async function assertMayFocus(tabId: number, session: string): Promise<void> {
  if (tabOwners.owns(tabId, session) || (await getAllowBackground())) return;
  const active = await getActiveTabId();
  if (active === tabId || !tabOwners.busyFor(active, session, FOCUS_IDLE_MS)) return;
  throw new PageError(
    'TAB_OWNED',
    `another agent session is driving the front tab ${active}; focusing tab ${tabId} would push it into the background — not performed. Retry later, or ask the user to turn on "Also act in background tabs" in the extension popup`,
  );
}

/**
 * R50: opening a tab focuses it, which pushed the tab ANOTHER live session drives into the background (its calls
 * then failed TAB_NOT_ACTIVE). With background tabs on the new tab opens behind it; with them off it is refused.
 */
async function openActiveFor(session: string): Promise<boolean> {
  const front = await getActiveTabId().catch(() => undefined);
  if (front === undefined || !tabOwners.busyFor(front, session, FOCUS_GUARD_MS)) return true;
  if (await getAllowBackground()) return false;
  throw new PageError(
    'TAB_OWNED',
    `another agent session is driving the front tab ${front} right now; opening a tab would push it into the background — not performed. Retry in ${FOCUS_GUARD_MS / 1000}s, or ask the user to turn on "Also act in background tabs" in the extension popup so both can work`,
  );
}

/** navigate / tab_new without a tabId open the tab they then claim */
const opensTab = (action: string, p: Record<string, unknown>): boolean =>
  action === 'tab_new' || (action === 'navigate' && p.tabId == null);

/** Before the command: a page / tab change claims its tab (refused TAB_OWNED if another session holds it). */
export async function claimBefore(
  action: string,
  p: Record<string, unknown>,
  session: string,
): Promise<Record<string, unknown>> {
  if (opensTab(action, p)) return { ...p, openActive: await openActiveFor(session) };
  if (!OWNED_ACTIONS.has(action)) return p;
  if (action === 'tab_select') await assertMayFocus(p.tabId as number, session);
  const direct = action === 'tab_close' || action === 'tab_select';
  const tabId = direct ? ((p.tabId as number | undefined) ?? (await getActiveTabId())) : await getPageTabId(p);
  tabOwners.claim(tabId, session);
  return p;
}

/** After it: the tab it opened is the session's; one opened behind another agent's front tab says so. */
export function claimOpened(action: string, p: Record<string, unknown>, result: unknown, session: string): unknown {
  if (!opensTab(action, p) || !result || typeof result !== 'object') return result;
  const opened = result as { tabId?: unknown; id?: unknown };
  const openedId = action === 'tab_new' ? opened.id : opened.tabId;
  if (typeof openedId === 'number') tabOwners.claim(openedId, session);
  if (p.openActive !== false) return result;
  return {
    ...result,
    note: 'opened in the background (another agent drives the front tab) — pass this tabId to every call',
  };
}
