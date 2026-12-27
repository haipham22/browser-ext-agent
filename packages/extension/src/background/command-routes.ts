import { type Command, hasNoAddress, isBlockedOrigin, normalizeWaitParams } from '@haipham22/browser-ext-agent-shared';
import { DOMAIN_GUARDED_ACTIONS, assertTabAllowed, tabListView } from './domain-guard.js';
import { expecting } from './expect-route.js';
import { claimBefore, claimOpened } from './tab-claims.js';
import { screenshot } from './page-capture.js';
import { armDialog, frameList, pageCommand } from './page-messaging.js';
import { leaveTab, navigate, waitUrl } from './page-navigation.js';
import { blockedDomains, getActiveTabId, getPageTabId, isBlockedDomain, resolvePageTab } from './page-tabs.js';
import { PageError, configLoaded, debuggers, focus, front, openDialogs, redactSecrets, swState } from './sw-state.js';
import { evalJs } from './eval-js.js';
import { press, trustedClick, trustedScroll } from './trusted-input.js';
import { runs, scenarios, secretHashes } from './sw-stores.js';
import { redactResult } from './secret-urls.js';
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
  assertTabId(p.tabId);
  // before the debugger attaches or anything is sent: both would wait behind the open dialog
  if (stopsAtDialog(cmd.action, p)) {
    const tabId = typeof p.tabId === 'number' ? p.tabId : await getActiveTabId().catch(() => undefined);
    if (tabId !== undefined) await openDialogs.assertNone(tabId);
  }
  if (FOCUS_ACTIONS.has(cmd.action) && p.tabId != null) {
    const choice = await resolvePageTab(p);
    if (choice.background) return focus.run(choice.tabId, () => routeCommand({ ...cmd, params: p }, signal));
  }
  return routeCommand({ ...cmd, params: p }, signal);
}

/** Leaving, focusing or closing a tab touches nothing inside its page. */
const TAB_LEVEL_ACTIONS: ReadonlySet<string> = new Set(['navigate', 'tab_select', 'tab_close']);

/** Chrome's tab ids are 32-bit: beyond that its API throws a signature error, not "no such tab". */
function assertTabId(tabId: unknown): void {
  if (typeof tabId !== 'number' || (Number.isInteger(tabId) && tabId >= 0 && tabId <= 2_147_483_647)) return;
  throw new PageError('TAB_NOT_FOUND', `no tab ${tabId} — browser_tab_list shows the open tabs`);
}

/** Needs the page to run something; cancelling an armed answer does not. */
const stopsAtDialog = (action: string, p: Record<string, unknown>): boolean =>
  DOMAIN_GUARDED_ACTIONS.has(action) &&
  !TAB_LEVEL_ACTIONS.has(action) &&
  action !== 'screenshot' &&
  !(action === 'handle_dialog' && p.disarm === true);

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

/**
 * A window a page opened as about:blank and wrote into still says about:blank, but belongs to that page's site.
 * Asked of the browser: the page can overwrite its own `self.origin`.
 */
async function assertOriginAllowed(tabId: number, blocked: readonly string[]): Promise<void> {
  const release = await debuggers.acquire(tabId);
  try {
    const r = (await openDialogs.guard(
      tabId,
      () => chrome.debugger.sendCommand({ tabId }, 'Page.getFrameTree') as Promise<unknown>,
    )) as { frameTree: { frame: { securityOrigin: string } } };
    if (isBlockedOrigin(r.frameTree.frame.securityOrigin, blocked))
      throw new PageError('DOMAIN_BLOCKED', `tab ${tabId} was opened by a page on a blocked domain`);
  } finally {
    release();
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
  const tab = await chrome.tabs.get(tabId);
  assertTabAllowed(tab, swState.secretConfig.blockedDomains);
  // closing or leaving such a window must work even while the debugger, which answers this, is refused
  if (!TAB_LEVEL_ACTIONS.has(action) && hasNoAddress(tab.url))
    await assertOriginAllowed(tabId, swState.secretConfig.blockedDomains);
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

const tabList: RouteHandler = async () => {
  await configLoaded;
  return tabListView(await chrome.tabs.query({}), blockedDomains());
};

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
  const left = await leaveTab(id, () => chrome.tabs.remove(id));
  return 'stayed' in left ? { closed: false, tabId: id, ...left.stayed } : { closed: id };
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
  const tabId = await getPageTabId(p);
  try {
    return await evalJs(tabId, typeof p.expression === 'string' ? p.expression : '', signal);
  } finally {
    // the page may have moved onto a blocked site between the guard and the evaluation: value and error are dropped
    await guardTab('eval_js', { tabId }).catch((e: unknown) => {
      if ((e as { code?: string }).code === 'DOMAIN_BLOCKED') throw e;
    });
  }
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
  type: (cmd, p, signal) => expecting(p, signal, () => pageCommand(cmd.id, cmd.action, p, signal), true),
  handle_dialog: handleDialog,
  frame_list: listFrames,
  click: async (cmd, p, signal) => {
    if (p.trusted === true) {
      if (p.frameId != null && p.frameId !== 0) {
        throw new PageError('INVALID_PARAMS', 'trusted clicks work in the top frame only — drop trusted or frameId');
      }
      return expecting(p, signal, () => trustedClick(p, signal));
    }
    return expecting(p, signal, () => pageCommand(cmd.id, cmd.action, p, signal), true);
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

const SCROLL_DIRECTIONS: ReadonlySet<string> = new Set(['up', 'down', 'left', 'right']);

/**
 * Answers that skip redactResult: an image, page text the content script redacted already (and may be longer than one
 * redaction takes), and what the agent itself stored — a changed flow would not replay.
 */
const RAW_RESULT_ACTIONS: ReadonlySet<string> = new Set([
  'screenshot',
  'snapshot',
  'console_logs',
  'scenario_save',
  'scenario_list',
  'scenario_get',
  'scenario_delete',
  'run_begin',
  'run_end',
  'run_list',
]);

export async function routeCommand(cmd: RouteCmd, signal: AbortSignal): Promise<unknown> {
  await guardTab(cmd.action, cmd.params);
  const session = typeof cmd.params.session === 'string' ? cmd.params.session : null;
  const p = session ? await claimBefore(cmd.action, cmd.params, session) : cmd.params;
  const handler = COMMAND_ROUTES[cmd.action];
  const raw = handler ? await handler(cmd, p, signal) : await pageCommand(cmd.id, cmd.action, p, signal);
  if (TAB_LEVEL_ACTIONS.has(cmd.action) || cmd.action === 'tab_new') front.switchedAt = 0;
  // aborted: the server that asked may be gone, and nobody would release the tab
  const result = session && !signal.aborted ? claimOpened(cmd.action, p, raw, session) : raw;
  if (RAW_RESULT_ACTIONS.has(cmd.action)) return result;
  const shown = await redactResult(result, await secretHashes(), sha256Hex, redactSecrets);
  // browser_eval returns what the page's JS returned, unmasked (README); a dialog it opened is still redacted
  if (cmd.action !== 'eval_js') return shown;
  return { ...(shown as Record<string, unknown>), value: (result as { value?: unknown }).value };
}
