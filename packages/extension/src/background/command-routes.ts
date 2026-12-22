import { type Command, normalizeWaitParams } from '@haipham22/browser-ext-agent-shared';
import { DOMAIN_GUARDED_ACTIONS, assertTabAllowed, tabListView } from './domain-guard.js';
import { EXPECT_KINDS, type ExpectDeps, type ExpectKind, withExpect } from './expect-outcome.js';
import { OWNED_ACTIONS } from './tab-owners.js';
import { screenshot } from './page-capture.js';
import { armDialog, frameList, pageCommand } from './page-messaging.js';
import { navigate, waitUrl } from './page-navigation.js';
import {
  blockedDomains,
  getActiveTabId,
  getAllowBackground,
  getPageTabId,
  isBlockedDomain,
  resolvePageTab,
} from './page-tabs.js';
import { PageError, configLoaded, focus, openedTabs, swState, tabOwners } from './sw-state.js';
import { evalJs } from './eval-js.js';
import { press, trustedClick, trustedScroll } from './trusted-input.js';
import { runs, scenarios, secretHashes } from './sw-stores.js';
import { redactResultUrls } from './secret-urls.js';
import { compilePatterns, redactText } from '../content/redact.js';
import { sha256Hex } from './scenario-store.js';

/** Command router: domain/tab guards, tab ownership (D70), expect (D62), then one handler per action. */

// input-like actions get focus emulation in a background tab; read-only ones (snapshot, console,
// wait_for) run without it so they do not flash the debugging banner
// not screenshot: a capture taken right after focus emulation flips the tab's visibility sometimes
// never returns (R5 E2E: 1 of 4), while a plain capture of a hidden tab returned 4 of 4
export const FOCUS_ACTIONS = new Set([
  'click',
  'type',
  'press',
  'select_option',
  'set_checked',
  'scroll',
  'eval_js',
  'attach_files',
]);

/** R5 (D46): an input action aimed at an allowed background tab runs with focus emulation. */
export async function routeWithFocus(cmd: Command, signal: AbortSignal): Promise<unknown> {
  const p = cmd.params ?? {};
  if (FOCUS_ACTIONS.has(cmd.action) && p.tabId != null) {
    const choice = await resolvePageTab(p);
    if (choice.background) return focus.run(choice.tabId, () => routeCommand({ ...cmd, params: p }, signal));
  }
  return routeCommand({ ...cmd, params: p }, signal);
}

/** Leaving, focusing or closing a tab touches nothing inside its page. */
const TAB_LEVEL_ACTIONS: ReadonlySet<string> = new Set(['navigate', 'tab_select', 'tab_close']);

/** chrome.debugger may attach to the extension's own pages: eval there could rewrite the block list or read the token. */
async function assertNotOwnPage(p: Record<string, unknown>): Promise<void> {
  const tab = await chrome.tabs.get(await getPageTabId(p));
  if ([tab.url, tab.pendingUrl].some((u) => u?.startsWith('chrome-extension:'))) {
    throw new PageError(
      'PAGE_NOT_ACCESSIBLE',
      'the popup and side panel belong to the user, not to the agent (not performed)',
    );
  }
}

/** A3: the tab a page-touching command will act on must not be on a blocked domain right now. */
export async function guardTab(action: string, p: Record<string, unknown>): Promise<void> {
  await configLoaded;
  if (DOMAIN_GUARDED_ACTIONS.has(action) && !TAB_LEVEL_ACTIONS.has(action)) await assertNotOwnPage(p);
  if (!DOMAIN_GUARDED_ACTIONS.has(action) || !swState.secretConfig?.blockedDomains.length) return;
  if (action === 'navigate' && p.tabId == null) return; // opens a new tab: the target URL is checked by navigate
  let tabId: number;
  if (action === 'handle_dialog' || action === 'tab_select' || action === 'tab_close') {
    tabId = typeof p.tabId === 'number' ? p.tabId : await getActiveTabId();
  } else tabId = await getPageTabId(p);
  assertTabAllowed(await chrome.tabs.get(tabId), swState.secretConfig.blockedDomains);
}

/** Route 1 command to chrome.* or content script. Returns result (unwrapped). */
export type RouteCmd = { id: string; action: string; params: Record<string, unknown> };

export type RouteHandler = (cmd: RouteCmd, p: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;

export async function handleRunBegin(p: Record<string, unknown>): Promise<unknown> {
  const actions = Array.isArray(p.actions) ? p.actions.map((x) => (typeof x === 'string' ? x : '')) : [];
  if (typeof p.runId !== 'string' || !p.runId || actions.length === 0) {
    throw new PageError('INVALID_PARAMS', 'run_begin needs runId and actions[]');
  }
  const run = await runs.begin(p.runId, typeof p.name === 'string' ? p.name : null, actions);
  // the run stays on this tab even if the user switches (RunTabs)
  return { ...run, activeTabId: await getActiveTabId().catch(() => undefined) };
}

export async function handleRunEnd(p: Record<string, unknown>): Promise<unknown> {
  const state = p.state;
  if (state !== 'ok' && state !== 'stopped' && state !== 'interrupted') {
    throw new PageError('INVALID_PARAMS', 'run_end state must be ok | stopped | interrupted');
  }
  return runs.end(
    typeof p.runId === 'string' ? p.runId : '',
    state,
    typeof p.reason === 'string' ? p.reason : undefined,
  );
}

const tabList: RouteHandler = async () => tabListView(await chrome.tabs.query({}), blockedDomains());

const tabNew: RouteHandler = async (_cmd, p, signal) => {
  const url = p.url as string | undefined;
  if (url && isBlockedDomain(url)) throw new PageError('DOMAIN_BLOCKED', url);
  if (url) {
    // same checks as browser_navigate: dead host, HTTP error, redirect onto a blocked domain
    const { tabId, ...page } = await navigate(url, undefined, signal, p.openActive !== false);
    return { id: tabId, active: p.openActive !== false, ...page };
  }
  const tab = await chrome.tabs.create({ active: p.openActive !== false });
  return { id: tab.id, windowId: tab.windowId, active: tab.active, url: tab.pendingUrl ?? tab.url };
};

const tabSelect: RouteHandler = async (_cmd, p) => {
  const id = p.tabId as number;
  await chrome.tabs.update(id, { active: true });
  return { selected: id };
};

const tabClose: RouteHandler = async (_cmd, p) => {
  const id = (p.tabId as number | undefined) ?? (await getActiveTabId());
  await chrome.tabs.remove(id);
  return { closed: id };
};

const scenarioSave: RouteHandler = async (_cmd, p) => scenarios.save(p.scenario, p.overwrite === true);
const scenarioList: RouteHandler = async () => scenarios.list();
const scenarioGet: RouteHandler = async (_cmd, p) => scenarios.get(typeof p.name === 'string' ? p.name : '');
const scenarioDelete: RouteHandler = async (_cmd, p) => scenarios.remove(typeof p.name === 'string' ? p.name : '');
const runBegin: RouteHandler = (_cmd, p) => handleRunBegin(p);
const runEnd: RouteHandler = (_cmd, p) => handleRunEnd(p);
const runList: RouteHandler = async () => runs.list();

const evalTopFrame: RouteHandler = async (_cmd, p, signal) => {
  // Runtime.evaluate runs in the top frame: a frameId was silently ignored (R35)
  if (p.frameId != null && p.frameId !== 0)
    throw new PageError('INVALID_PARAMS', 'eval runs in the top frame only — frameId is not supported (not performed)');
  return evalJs(await getPageTabId(p), typeof p.expression === 'string' ? p.expression : '', signal);
};

const handleDialog: RouteHandler = async (_cmd, p) => armDialog(p);
const listFrames: RouteHandler = async (_cmd, p) => frameList(await getPageTabId(p));

const waitFor: RouteHandler = async (cmd, p, signal) => {
  const spec = normalizeWaitParams(p); // INVALID_PARAMS before anything waits
  // url waits must outlive the content script (it dies on navigation)
  if (spec.state === 'url') return waitUrl(await getPageTabId(p), spec.url!, spec.timeoutMs, signal);
  return pageCommand(cmd.id, cmd.action, p, signal);
};

export const COMMAND_ROUTES: Record<string, RouteHandler> = {
  navigate: async (_cmd, p, signal) => {
    const url = typeof p.url === 'string' ? p.url : '';
    if (isBlockedDomain(url)) throw new PageError('DOMAIN_BLOCKED', url);
    return navigate(url, p.tabId as number | undefined, signal, p.openActive !== false);
  },
  tab_list: tabList,
  tab_new: tabNew,
  tab_select: tabSelect,
  tab_close: tabClose,
  screenshot: async (_cmd, p) => screenshot(await resolvePageTab(p)),
  scenario_save: scenarioSave,
  scenario_list: scenarioList,
  scenario_get: scenarioGet,
  scenario_delete: scenarioDelete,
  run_begin: runBegin,
  run_end: runEnd,
  run_list: runList,
  eval_js: evalTopFrame,
  press: (cmd, p, signal) => expecting(p, signal, () => press(cmd.id, p, signal)),
  // R21: a submit can name the navigation it expects, like click/press (D62)
  type: (cmd, p, signal) => expecting(p, signal, () => pageCommand(cmd.id, cmd.action, p, signal)),
  handle_dialog: handleDialog,
  frame_list: listFrames,
  click: async (cmd, p, signal) => {
    if (p.trusted === true) {
      if (p.frameId != null && p.frameId !== 0) {
        throw new PageError('INVALID_PARAMS', 'trusted clicks work in the top frame only — drop trusted or frameId');
      }
      return expecting(p, signal, () => trustedClick(p, signal));
    }
    return expecting(p, signal, () => pageCommand(cmd.id, cmd.action, p, signal));
  },
  wait_for: waitFor,
  scroll: async (cmd, p, signal) => {
    const direction = typeof p.direction === 'string' ? p.direction : '';
    if (!SCROLL_DIRECTIONS.has(direction))
      throw new PageError('INVALID_PARAMS', 'direction must be up, down, left or right (not performed)');
    if (p.method === 'key' && (direction === 'left' || direction === 'right'))
      throw new PageError('INVALID_PARAMS', 'method "key" scrolls up/down only (not performed)');
    // one container (wide table, sidebar): the wheel would hit whatever sits at the viewport centre
    if (p.ref !== undefined || p.target !== undefined) return pageCommand(cmd.id, cmd.action, p, signal);
    return trustedScroll(
      await getPageTabId(p),
      direction,
      p.amount as number | undefined,
      p.method as string | undefined,
      signal,
    );
  },
};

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

const SCROLL_DIRECTIONS: ReadonlySet<string> = new Set(['up', 'down', 'left', 'right']);

const URL_RESULT_ACTIONS: ReadonlySet<string> = new Set(['navigate', 'click', 'press', 'type', 'tab_list', 'tab_new']);

/**
 * Focusing tab Y pushes the active tab X to the background, where its session's calls fail TAB_NOT_ACTIVE:
 * refused while another live session drives X. Going back to a tab the session already owns stays allowed
 * (else the two would lock each other out), and with background tabs on nobody needs the focus.
 */
async function assertMayFocus(tabId: number, session: string): Promise<void> {
  if (tabOwners.owns(tabId, session) || (await getAllowBackground())) return;
  const active = await getActiveTabId();
  if (active !== tabId) tabOwners.assertFree(active, session);
}

/**
 * R50: opening a tab focuses it, which pushed the tab ANOTHER live session drives into the background (its calls
 * then failed TAB_NOT_ACTIVE). With background tabs on the new tab opens behind it; with them off it is refused.
 */
async function openActiveFor(session: string): Promise<boolean> {
  const front = await getActiveTabId().catch(() => undefined);
  if (front === undefined || tabOwners.owns(front, session)) return true;
  try {
    tabOwners.assertFree(front, session);
    return true;
  } catch {
    if (await getAllowBackground()) return false;
    throw new PageError(
      'TAB_OWNED',
      `another agent session drives the front tab ${front}; opening a tab would push it into the background — not performed. Wait until it is done, or ask the user to turn on "Also act in background tabs" in the extension popup so both can work`,
    );
  }
}

export async function routeCommand(cmd: RouteCmd, signal: AbortSignal): Promise<unknown> {
  let p = cmd.params;
  await guardTab(cmd.action, p);
  const session = typeof p.session === 'string' ? p.session : null;
  // R19 (D70): a page/tab change claims the tab; navigate/tab_new without a tabId claim the tab they open
  const opensTab = cmd.action === 'tab_new' || (cmd.action === 'navigate' && p.tabId == null);
  if (session && opensTab) p = { ...p, openActive: await openActiveFor(session) };
  if (session && OWNED_ACTIONS.has(cmd.action) && !opensTab) {
    if (cmd.action === 'tab_select') await assertMayFocus(p.tabId as number, session);
    const direct = cmd.action === 'tab_close' || cmd.action === 'tab_select';
    tabOwners.claim(
      direct ? ((p.tabId as number | undefined) ?? (await getActiveTabId())) : await getPageTabId(p),
      session,
    );
  }
  const handler = COMMAND_ROUTES[cmd.action];
  let result = handler ? await handler(cmd, p, signal) : await pageCommand(cmd.id, cmd.action, p, signal);
  if (p.openActive === false && result && typeof result === 'object')
    result = {
      ...result,
      note: 'opened in the background (another agent drives the front tab) — pass this tabId to every call',
    };
  const opened = (result as { tabId?: unknown; id?: unknown } | undefined) ?? {};
  const openedId = cmd.action === 'tab_new' ? opened.id : opened.tabId;
  if (session && opensTab && typeof openedId === 'number') tabOwners.claim(openedId, session);
  if (!URL_RESULT_ACTIONS.has(cmd.action)) return result;
  const patterns = compilePatterns(swState.secretConfig);
  return redactResultUrls(result, await secretHashes(), sha256Hex, (u) => redactText(u, patterns));
}
