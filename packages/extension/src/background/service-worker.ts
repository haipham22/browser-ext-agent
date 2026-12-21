import {
  COMMAND_ACTIONS,
  ExtAgentError,
  capabilitiesFrame,
  parseKeyCombo,
  normalizeWaitParams,
  wireMessage,
  secretConfigSchema,
  isBlockedUrl,
  type Command,
  type SecretConfig,
} from '@haipham22/browser-ext-agent-shared';
import {
  STORAGE_KEYS,
  type PageCommand,
  type PageCancel,
  type CommandResult,
  type DialogNotice,
} from '../shared/types.js';
import { createConnection, type ConnStatus, type SocketLike } from './connection.js';
import { createActivityLog, shouldLog } from './activity-log.js';
import { createCommandQueue, abortableSleep, CancelledError } from './command-queue.js';
import { createScenarioStore, sha256Hex } from './scenario-store.js';
import { createRunJournal } from './run-journal.js';
import { compilePatterns, redactText } from '../content/redact.js';
import { createDebuggerPool } from './debugger-pool.js';
import { createDialogArms } from './dialog-arm.js';
import { createOpenDialogs } from './open-dialogs.js';
import { choosePageTab, createFocusEmulation, type PageTabChoice } from './background-tabs.js';
import { DOMAIN_GUARDED_ACTIONS, assertTabAllowed, tabBlocked, tabListView } from './domain-guard.js';
import { EXPECT_KINDS, withExpect, type ExpectDeps, type ExpectKind } from './expect-outcome.js';
import { OWNED_ACTIONS, createTabOwners } from './tab-owners.js';

// injected by compile.mjs: source revision of this build (capabilities handshake, D41)
declare const __BEA_REVISION__: string;

/**
 * Service worker: WS client (dial-out, D3) + router command.
 * Only connects WS when enabled by user in popup (D9).
 */

// storage.session holds the activity log, secret-field hashes and the secret config:
// extension pages only — content scripts get the config with each command (A5, D49)
void chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

let secretConfig: SecretConfig | null = null;
// a restarted SW must not run a command with NO blockedDomains before the server re-pushes them
const configLoaded: Promise<void> = chrome.storage.session.get(STORAGE_KEYS.SECRET_CONFIG).then(
  (o) => {
    const parsed = secretConfigSchema.safeParse(o[STORAGE_KEYS.SECRET_CONFIG]);
    if (!secretConfig && parsed.success) secretConfig = parsed.data;
  },
  (e: unknown) => console.error('secret config load', e),
);

// per-tab serial lanes + cancel (R4)
const queue = createCommandQueue();

// tab management never runs inside a page — no lane, runs immediately
// handle_dialog must not wait behind the command its dialog will block (R6)
const LANELESS_ACTIONS = new Set([
  'tab_list',
  'tab_new',
  'tab_select',
  'handle_dialog',
  'scenario_save',
  'scenario_list',
  'scenario_get',
  'scenario_delete',
  'run_begin',
  'run_end',
  'run_list',
]);

// one debugger attach per tab, shared by trusted input, eval_js and armed dialogs (R6)
const debuggers = createDebuggerPool({
  attach: (tabId) => chrome.debugger.attach({ tabId }, '1.3'),
  detach: (tabId) => chrome.debugger.detach({ tabId }),
});
const debuggerEvents = new Set<(tabId: number, method: string, params: unknown) => void>();
chrome.debugger.onEvent.addListener((src, method, params) => {
  if (src.tabId != null) for (const fn of debuggerEvents) fn(src.tabId, method, params);
});
const dialogs = createDialogArms({
  acquire: (tabId) => debuggers.acquire(tabId),
  send: (tabId, method, params) => chrome.debugger.sendCommand({ tabId }, method, params),
  onEvent: (fn) => {
    debuggerEvents.add(fn);
    return () => debuggerEvents.delete(fn);
  },
});
chrome.debugger.onDetach.addListener((src, reason) => {
  if (src.tabId == null) return;
  debuggers.detached(src.tabId, reason);
  dialogs.disarm(src.tabId);
});
const openDialogs = createOpenDialogs();
const tabOwners = createTabOwners();
chrome.tabs.onRemoved.addListener((tabId) => tabOwners.forget(tabId));
// background-tab input (R5, D46): focus emulation over the shared debugger attach
const focus = createFocusEmulation(
  {
    acquire: (tabId) => debuggers.acquire(tabId),
    send: (tabId, method, params) => chrome.debugger.sendCommand({ tabId }, method, params),
  },
  (e) => console.error('focus emulation', e),
);
// input-like actions get focus emulation in a background tab; read-only ones (snapshot, console,
// wait_for) run without it so they do not flash the debugging banner
// not screenshot: a capture taken right after focus emulation flips the tab's visibility sometimes
// never returns (R5 E2E: 1 of 4), while a plain capture of a hidden tab returned 4 of 4
const FOCUS_ACTIONS = new Set(['click', 'type', 'press', 'select_option', 'set_checked', 'scroll', 'eval_js', 'attach_files']);
const BACKGROUND_CAPTURE_MS = 8_000;
const EVAL_TIMEOUT_MS = 25_000;
const JOURNAL_LOG = 'run journal';
const CDP_KEY = 'Input.dispatchKeyEvent';
const CDP_MOUSE = 'Input.dispatchMouseEvent';
const CDP_EVALUATE = 'Runtime.evaluate';

/** Lane = the tab the command will act on, resolved when it arrives. */
async function laneFor(cmd: Command): Promise<string | null> {
  const p = cmd.params ?? {};
  if (LANELESS_ACTIONS.has(cmd.action)) return null;
  if (cmd.action === 'navigate' && p.tabId == null) return null; // opens a new tab
  if (typeof p.tabId === 'number') return `tab:${p.tabId}`;
  try {
    return `tab:${await getActiveTabId()}`;
  } catch {
    return null; // no active tab — the command itself reports NOT_ACTIVATED
  }
}

async function getEnabled(): Promise<boolean> {
  // storage.local: enabled choice survives extension reloads (session storage
  // is wiped by a reload and the SW would never reconnect on its own)
  const o = await chrome.storage.local.get(STORAGE_KEYS.ENABLED);
  return o[STORAGE_KEYS.ENABLED] === true;
}

// side-panel activity log (D32)
const activity = createActivityLog({
  // the side panel shows params/results: same sensitivePatterns as page text (A5)
  redact: (s) => redactText(s, compilePatterns(secretConfig)),
  load: async () => (await chrome.storage.session.get(STORAGE_KEYS.ACTIVITY_LOG))[STORAGE_KEYS.ACTIVITY_LOG] ?? [],
  save: (entries) => chrome.storage.session.set({ [STORAGE_KEYS.ACTIVITY_LOG]: entries }),
});

// saved scenarios (R8, D42): storage.local survives browser restarts
const MAX_SECRET_HASHES = 200;
const scenarios = createScenarioStore({
  load: async () => (await chrome.storage.local.get(STORAGE_KEYS.SCENARIOS))[STORAGE_KEYS.SCENARIOS] ?? {},
  save: (all) => chrome.storage.local.set({ [STORAGE_KEYS.SCENARIOS]: all }),
  wasTypedIntoSecret: async (text) => (await secretHashes()).includes(await sha256Hex(text)),
  sensitivePatterns: () => compilePatterns(secretConfig),
});

// checkpointed scenario runs (R9, D44): storage.local so a browser restart mid-run still shows up
const runs = createRunJournal({
  load: async () => (await chrome.storage.local.get(STORAGE_KEYS.SCENARIO_RUNS))[STORAGE_KEYS.SCENARIO_RUNS] ?? [],
  save: (all) => chrome.storage.local.set({ [STORAGE_KEYS.SCENARIO_RUNS]: all }),
});


async function secretHashes(): Promise<string[]> {
  return (await chrome.storage.session.get(STORAGE_KEYS.SENSITIVE_TYPED))[STORAGE_KEYS.SENSITIVE_TYPED] ?? [];
}

/** D8: remember (as a hash) what went into a secret field so it can never be saved in a scenario. */
async function rememberSecretTyped(text: string): Promise<void> {
  const h = await sha256Hex(text);
  const list = (await secretHashes()).filter((x) => x !== h);
  list.push(h);
  await chrome.storage.session.set({ [STORAGE_KEYS.SENSITIVE_TYPED]: list.slice(-MAX_SECRET_HASHES) });
}

function setBadge(on: boolean): void {
  chrome.action.setBadgeText({ text: on ? 'ON' : '' });
}

let prevConnStatus: ConnStatus | null = null;
const conn = createConnection({
  createSocket: (url) => new WebSocket(url) as unknown as SocketLike,
  isEnabled: getEnabled,
  getEndpoint: async () => {
    const o = await chrome.storage.local.get([STORAGE_KEYS.SERVER_URL, STORAGE_KEYS.EXT_TOKEN]);
    return {
      url: o[STORAGE_KEYS.SERVER_URL] || 'ws://localhost:8765',
      token: o[STORAGE_KEYS.EXT_TOKEN] ?? '',
    };
  },
  onMessage: (raw) => void handleServerMessage(raw),
  // describes the LOADED build so the server can detect a not-reloaded extension (R7)
  hello: () => JSON.stringify(capabilitiesFrame(__BEA_REVISION__, COMMAND_ACTIONS)),
  onStatus: (status: ConnStatus) => {
    setBadge(status === 'connected');
    if (status !== 'connected') {
      // nobody can receive these results any more: stop waits and skip queued commands so an
      // orphan (e.g. a 25s wait_for of a dead server) does not hold the tab lane, and a step
      // queued by a dead runner never runs later (R9, D44)
      queue.cancelAll();
      // the runner lives in the server: without the socket no step result can reach it
      void runs.interruptOpen(`connection to the server lost (${status})`).catch((e) => console.error(JOURNAL_LOG, e));
    }
    if (status !== 'disconnected' || prevConnStatus != null) activity.note(status);
    prevConnStatus = status;
    void chrome.storage.session.set({
      [STORAGE_KEYS.CONNECTED]: status === 'connected',
      [STORAGE_KEYS.CONN_STATUS]: status,
    });
  },
  log: console,
});

async function handleApplyConfig(cmd: Command): Promise<void> {
  // only WsServer itself sends these (ids cfg-/ka-); the server already drops them from
  // tool calls and peers (A2) — this is a second fence, not the only one
  if (!/^(cfg|ka)-/.test(String(cmd.id))) {
    console.warn('[bea] apply_config with a foreign id ignored', cmd.id);
    return;
  }
  const parsed = secretConfigSchema.safeParse(cmd.params?.config);
  if (!parsed.success) return;
  secretConfig = parsed.data;
  await chrome.storage.session.set({ [STORAGE_KEYS.SECRET_CONFIG]: parsed.data });
}

function toCommandError(e: unknown): { code: string; message: string } {
  let code =
    e instanceof PageError || e instanceof CancelledError || e instanceof ExtAgentError ? e.code : 'COMMAND_TIMEOUT';
  // chrome.tabs.* on a closed/unknown tab: not a timeout (dogfood)
  if (code === 'COMMAND_TIMEOUT' && e instanceof Error && /^No tab with id/i.test(e.message)) code = 'TAB_NOT_FOUND';
  let message: string;
  if (e instanceof ExtAgentError) message = wireMessage(e);
  else if (e instanceof Error) message = e.message;
  else message = typeof e === 'string' ? e : JSON.stringify(e);
  return { code, message };
}

/** Server-internal frames, never answered: true when cmd was one of them. */
async function handleInternalFrame(cmd: Command): Promise<boolean> {
  switch (cmd.action) {
    case 'apply_config':
      await handleApplyConfig(cmd);
      return true;
    case 'session_end':
      if (typeof cmd.params?.session === 'string') tabOwners.release(cmd.params.session);
      return true;
    case 'cancel':
      // server gave up (timeout / agent abort): skip if queued, stop waits if running
      queue.cancel(typeof cmd.params?.id === 'string' ? cmd.params.id : '');
      return true;
    default:
      return false;
  }
}

async function handleServerMessage(raw: string): Promise<void> {
  let cmd: Command;
  try {
    cmd = JSON.parse(raw) as Command;
  } catch {
    return;
  }
  if (await handleInternalFrame(cmd)) return;
  let response: { id: string; ok: boolean; result?: unknown; error?: { code: string; message: string } };
  const logId = shouldLog(cmd.action) ? activity.start(cmd) : null;
  let journaled = false;
  try {
    const lane = await laneFor(cmd);
    const result = await queue.run(cmd.id, lane, async (signal) => {
      if (cmd.run) {
        // R9: intent is on disk before the step touches the page
        await runs.intent(cmd.run);
        journaled = true;
      }
      return routeWithFocus(cmd, signal);
    });
    // the step already acted on the page: a journal write failure must not turn it into an error
    if (journaled) await runs.result(cmd.run!, true).catch((err) => console.error(JOURNAL_LOG, err));
    response = { id: cmd.id, ok: true, result };
    if (cmd.action === 'type' && (result as { sensitive?: boolean } | undefined)?.sensitive && typeof cmd.params?.text === 'string') {
      await rememberSecretTyped(cmd.params.text);
    }
    if (logId) activity.finish(logId, { ok: true, result });
  } catch (e) {
    const error = toCommandError(e);
    response = { id: cmd.id, ok: false, error };
    if (logId) activity.finish(logId, { ok: false, error: error.message });
    if (journaled) await runs.result(cmd.run!, false, error.code).catch((err) => console.error(JOURNAL_LOG, err));
  }
  conn.send(JSON.stringify(response));
}

class PageError extends Error {
  constructor(public code: string, public detail: string) {
    // content-script messages often already start with the code — don't print it twice
    super(detail.startsWith(code) ? detail : `${code}: ${detail}`);
  }
}

/** R5 (D46): an input action aimed at an allowed background tab runs with focus emulation. */
async function routeWithFocus(cmd: Command, signal: AbortSignal): Promise<unknown> {
  const p = cmd.params ?? {};
  if (FOCUS_ACTIONS.has(cmd.action) && p.tabId != null) {
    const choice = await resolvePageTab(p);
    if (choice.background) return focus.run(choice.tabId, () => routeCommand({ ...cmd, params: p }, signal));
  }
  return routeCommand({ ...cmd, params: p }, signal);
}

/** A3: the tab a page-touching command will act on must not be on a blocked domain right now. */
async function guardTab(action: string, p: Record<string, unknown>): Promise<void> {
  await configLoaded;
  if (!DOMAIN_GUARDED_ACTIONS.has(action) || !secretConfig?.blockedDomains.length) return;
  let tabId: number;
  if (action === 'handle_dialog' || action === 'tab_select' || action === 'tab_close') {
    tabId = typeof p.tabId === 'number' ? p.tabId : await getActiveTabId();
  }
  else tabId = await getPageTabId(p);
  assertTabAllowed(await chrome.tabs.get(tabId), secretConfig.blockedDomains);
}

/** Route 1 command to chrome.* or content script. Returns result (unwrapped). */
type RouteCmd = { id: string; action: string; params: Record<string, unknown> };
type RouteHandler = (cmd: RouteCmd, p: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;

async function handleRunBegin(p: Record<string, unknown>): Promise<unknown> {
  const actions = Array.isArray(p.actions) ? p.actions.map((x) => (typeof x === 'string' ? x : '')) : [];
  if (typeof p.runId !== 'string' || !p.runId || actions.length === 0) {
    throw new PageError('INVALID_PARAMS', 'run_begin needs runId and actions[]');
  }
  return runs.begin(p.runId, typeof p.name === 'string' ? p.name : null, actions);
}

async function handleRunEnd(p: Record<string, unknown>): Promise<unknown> {
  const state = p.state;
  if (state !== 'ok' && state !== 'stopped' && state !== 'interrupted') {
    throw new PageError('INVALID_PARAMS', 'run_end state must be ok | stopped | interrupted');
  }
  return runs.end(typeof p.runId === 'string' ? p.runId : '', state, typeof p.reason === 'string' ? p.reason : undefined);
}

const COMMAND_ROUTES: Record<string, RouteHandler> = {
  navigate: async (_cmd, p, signal) => {
    const url = typeof p.url === 'string' ? p.url : '';
    if (isBlockedDomain(url)) throw new PageError('DOMAIN_BLOCKED', url);
    return navigate(url, p.tabId as number | undefined, signal);
  },
  tab_list: async () => tabListView(await chrome.tabs.query({}), blockedDomains()),
  tab_new: async (_cmd, p) => {
    const url = p.url as string | undefined;
    if (url && isBlockedDomain(url)) throw new PageError('DOMAIN_BLOCKED', url);
    const tab = await chrome.tabs.create({ url, active: true });
    // a redirect onto a blocked domain is caught by the next command's guardTab (A3)
    return { id: tab.id, windowId: tab.windowId, active: tab.active, url: url ?? tab.pendingUrl ?? tab.url };
  },
  tab_select: async (_cmd, p) => {
    const id = p.tabId as number;
    await chrome.tabs.update(id, { active: true });
    return { selected: id };
  },
  tab_close: async (_cmd, p) => {
    const id = (p.tabId as number | undefined) ?? (await getActiveTabId());
    await chrome.tabs.remove(id);
    return { closed: id };
  },
  screenshot: async (_cmd, p) => screenshot(await resolvePageTab(p)),
  scenario_save: async (_cmd, p) => scenarios.save(p.scenario, p.overwrite === true),
  scenario_list: async () => scenarios.list(),
  scenario_get: async (_cmd, p) => scenarios.get(typeof p.name === 'string' ? p.name : ''),
  scenario_delete: async (_cmd, p) => scenarios.remove(typeof p.name === 'string' ? p.name : ''),
  run_begin: (_cmd, p) => handleRunBegin(p),
  run_end: (_cmd, p) => handleRunEnd(p),
  run_list: async () => runs.list(),
  eval_js: async (_cmd, p, signal) => evalJs(await getPageTabId(p), typeof p.expression === 'string' ? p.expression : '', signal),
  press: (cmd, p, signal) => expecting(p, signal, () => press(cmd.id, p, signal)),
  // R21: a submit can name the navigation it expects, like click/press (D62)
  type: (cmd, p, signal) => expecting(p, signal, () => pageCommand(cmd.id, cmd.action, p, signal)),
  handle_dialog: async (_cmd, p) => armDialog(p),
  frame_list: async (_cmd, p) => frameList(await getPageTabId(p)),
  click: async (cmd, p, signal) => {
    if (p.trusted === true) {
      if (p.frameId != null && p.frameId !== 0) {
        throw new PageError('INVALID_PARAMS', 'trusted clicks work in the top frame only — drop trusted or frameId');
      }
      return expecting(p, signal, () => trustedClick(p, signal));
    }
    return expecting(p, signal, () => pageCommand(cmd.id, cmd.action, p, signal));
  },
  wait_for: async (cmd, p, signal) => {
    const spec = normalizeWaitParams(p); // INVALID_PARAMS before anything waits
    // url waits must outlive the content script (it dies on navigation)
    if (spec.state === 'url') return waitUrl(await getPageTabId(p), spec.url!, spec.timeoutMs, signal);
    return pageCommand(cmd.id, cmd.action, p, signal);
  },
  scroll: async (_cmd, p, signal) =>
    trustedScroll(
      await getPageTabId(p),
      typeof p.direction === 'string' ? p.direction : '',
      p.amount as number | undefined,
      p.method as string | undefined,
      signal,
    ),
};

const expectDeps: ExpectDeps = {
  get: (id) => chrome.tabs.get(id),
  onUpdated: chrome.tabs.onUpdated,
  onCreated: chrome.tabs.onCreated,
  isBlocked: (url) => isBlockedDomain(url),
  fail: (code, message) => new PageError(code, message),
};

/** R13 (D62): arm the expected navigation/popup before the click/press is dispatched. */
async function expecting(p: Record<string, unknown>, signal: AbortSignal, dispatch: () => Promise<unknown>): Promise<unknown> {
  const kind = p.expect as ExpectKind | undefined;
  if (kind !== undefined && !EXPECT_KINDS.includes(kind)) throw new PageError('INVALID_PARAMS', `expect must be one of ${EXPECT_KINDS.join(', ')}`);
  const tabId = kind ? await getPageTabId(p) : 0;
  return withExpect(expectDeps, { kind, tabId, timeoutMs: p.expectTimeoutMs as number | undefined }, signal, dispatch);
}

async function routeCommand(cmd: RouteCmd, signal: AbortSignal): Promise<unknown> {
  const p = cmd.params;
  await guardTab(cmd.action, p);
  const session = typeof p.session === 'string' ? p.session : null;
  // R19 (D70): a page/tab change claims the tab; navigate/tab_new without a tabId claim the tab they open
  const opensTab = cmd.action === 'tab_new' || (cmd.action === 'navigate' && p.tabId == null);
  if (session && OWNED_ACTIONS.has(cmd.action) && !opensTab) {
    tabOwners.claim(cmd.action === 'tab_close' ? ((p.tabId as number | undefined) ?? (await getActiveTabId())) : await getPageTabId(p), session);
  }
  const handler = COMMAND_ROUTES[cmd.action];
  const result = handler ? await handler(cmd, p, signal) : await pageCommand(cmd.id, cmd.action, p, signal);
  const opened = (result as { tabId?: unknown; id?: unknown } | undefined) ?? {};
  const openedId = cmd.action === 'tab_new' ? opened.id : opened.tabId;
  if (session && opensTab && typeof openedId === 'number') tabOwners.claim(openedId, session);
  return result;
}

/**
 * Page-level action via the content script. Unwraps the CommandResult: a
 * failed result THROWS (so the agent and the activity log see the error),
 * and click/type wait for a navigation they started (D17).
 */
async function pageCommand(
  cmdId: string,
  action: string,
  p: Record<string, unknown>,
  signal: AbortSignal,
): Promise<unknown> {
  const tabId = await getPageTabId(p);
  // a cancelled wait_for must stop inside the page too, not only here
  const onAbort = (): void => {
    chrome.tabs.sendMessage(tabId, { type: 'cancel', cmdId } satisfies PageCancel).catch(() => {});
  };
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const started = Date.now();
    const frameId = typeof p.frameId === 'number' ? p.frameId : 0;
    const r = (await openDialogs.guard(
      tabId,
      sendToPage(tabId, { type: 'command', action, params: p, cmdId }, frameId),
    )) as CommandResult;
    if (!r.ok) throw new PageError(r.error.code, r.error.message);
    if (action === 'click' || action === 'type' || action === 'set_checked') await waitNavSettle(tabId, signal);
    return withHandledDialog(tabId, started, r.result);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * D25: page commands run on the active tab of the current window; a background tabId fails with
 * TAB_NOT_ACTIVE — unless the user turned on background tabs in the popup (R5, D46).
 * tab_list still returns every tab (metadata only, nothing runs in the page).
 */
async function resolvePageTab(p: Record<string, unknown>): Promise<PageTabChoice> {
  const activeId = await getActiveTabId();
  const requested = p.tabId;
  const background = requested != null && requested !== activeId;
  const allowed = background && (await getAllowBackground());
  const exists = allowed && typeof requested === 'number' ? await chrome.tabs.get(requested).then(() => true, () => false) : false;
  const choice = choosePageTab(requested, activeId, allowed, exists);
  if ('code' in choice) throw new PageError(choice.code, choice.message);
  return choice;
}

async function getPageTabId(p: Record<string, unknown>): Promise<number> {
  return (await resolvePageTab(p)).tabId;
}

async function getAllowBackground(): Promise<boolean> {
  const o = await chrome.storage.local.get(STORAGE_KEYS.BACKGROUND_TABS);
  return o[STORAGE_KEYS.BACKGROUND_TABS] === true;
}

async function getActiveTabId(): Promise<number> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new PageError('NOT_ACTIVATED', 'no active tab');
  return tab.id;
}

function blockedDomains(): string[] {
  return secretConfig?.blockedDomains ?? [];
}

function isBlockedDomain(url: string): boolean {
  return isBlockedUrl(url, blockedDomains());
}

/** Navigate: wait for load (tabs.onUpdated, 15s timeout), return title+url. */
async function navigate(url: string, tabId: number | undefined, signal: AbortSignal): Promise<unknown> {
  // a background tab (when allowed, D46) is navigated in place — never activated
  if (tabId != null) tabId = await getPageTabId({ tabId });
  let tab: chrome.tabs.Tab;
  if (tabId) {
    tab = await chrome.tabs.update(tabId, { url });
  } else {
    tab = await chrome.tabs.create({ url, active: true });
  }
  if (!tab.id) throw new PageError('TAB_NOT_FOUND', 'no tab id after create');
  await waitTabComplete(tab.id, 15_000, signal);
  const done = await chrome.tabs.get(tab.id);
  // A3: the URL checked above may redirect onto a blocked domain — report no title/url then
  if (tabBlocked(done, blockedDomains())) {
    throw new PageError('DOMAIN_BLOCKED', `tab ${done.id} ended on a blocked domain after redirects`);
  }
  return { tabId: done.id, title: done.title, url: done.url };
}

function waitTabComplete(id: number, timeoutMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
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
async function waitUrl(tabId: number, part: string, timeoutMs: number, signal: AbortSignal): Promise<unknown> {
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
async function waitNavSettle(tabId: number, signal: AbortSignal): Promise<void> {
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

/**
 * Screenshot: content script masks sensitive fields BEFORE the capture (D8),
 * then capture, then unmask. The active tab uses captureVisibleTab (the choice
 * is checked against the active tab, so it captures the right one — D18/D25);
 * an allowed background tab is captured over CDP `Page.captureScreenshot`
 * (captureVisibleTab would return the tab the user is looking at — R5, D46).
 */
async function screenshot(choice: PageTabChoice): Promise<unknown> {
  const { tabId } = choice;
  const tab = await chrome.tabs.get(tabId);
  await sendToPage(tabId, { type: 'command', action: 'prepare_screenshot', params: {} });
  try {
    if (choice.background) return { dataUrl: await captureBackground(tabId) };
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
      format: 'png',
    });
    return { dataUrl };
  } finally {
    await sendToPage(tabId, { type: 'command', action: 'finish_screenshot', params: {} });
  }
}

/**
 * CDP screenshot of a tab that is not on screen (R5, D46). Bounded: a capture that gets no frame
 * would otherwise hang and hold the tab lane. One retry on a fresh attach — releasing the last hold
 * detaches, which drops the stuck capture.
 */
async function captureBackground(tabId: number): Promise<string> {
  try {
    return await captureOnce(tabId);
  } catch (e) {
    if (!(e instanceof PageError) || e.code !== 'COMMAND_TIMEOUT') throw e;
    return captureOnce(tabId);
  }
}

async function captureOnce(tabId: number): Promise<string> {
  const release = await debuggers.acquire(tabId);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const capture = chrome.debugger.sendCommand({ tabId }, 'Page.captureScreenshot', { format: 'png' });
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new PageError('COMMAND_TIMEOUT', `background tab ${tabId} rendered no frame in ${BACKGROUND_CAPTURE_MS}ms — tab_select it, then screenshot`)),
        BACKGROUND_CAPTURE_MS,
      );
    });
    const r = (await Promise.race([openDialogs.guard(tabId, capture), timeout])) as { data?: string };
    if (!r?.data) throw new PageError('COMMAND_TIMEOUT', 'Page.captureScreenshot returned no image');
    return `data:image/png;base64,${r.data}`;
  } finally {
    clearTimeout(timer);
    release();
  }
}

/** Send message to content script; if missing, inject and retry once. */
async function sendToPage(tabId: number, command: PageCommand, frameId = 0): Promise<unknown> {
  // the config travels with the command (D49): the page never runs one unconfigured
  const msg: PageCommand = { ...command, config: secretConfig ?? undefined };
  // always address ONE frame: once content.js runs in child frames (R6), a
  // broadcast would be answered by whichever frame replies first
  try {
    return await chrome.tabs.sendMessage(tabId, msg, { frameId });
  } catch {
    try {
      await chrome.scripting.executeScript({ files: ['content.js'], target: { tabId, frameIds: [frameId] } });
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      // about:, chrome://, data:, the Web Store: nothing can run there — say so instead of a timeout (dogfood)
      if (/cannot access|cannot be scripted|cannot script/i.test(m)) throw new PageError('PAGE_NOT_ACCESSIBLE', `${m} (not performed)`);
      if (/frame/i.test(m)) throw new PageError('FRAME_NOT_FOUND', `frameId ${frameId}: ${m}`);
      throw e;
    }
    return chrome.tabs.sendMessage(tabId, msg, { frameId });
  }
}

/** Add the dialog an armed browser_handle_dialog answered while this command ran (R6). */
function withHandledDialog(tabId: number, since: number, result: unknown): unknown {
  const d = dialogs.takeHandled(tabId, since);
  if (!d) return result;
  const dialog = { type: d.type, message: d.message, accepted: d.accepted, ...(d.error ? { error: d.error } : {}) };
  return result && typeof result === 'object' && !Array.isArray(result) ? { ...result, dialog } : { result, dialog };
}

/** browser_handle_dialog: arm a one-shot answer for the tab's NEXT dialog (R6). */
async function armDialog(p: Record<string, unknown>): Promise<unknown> {
  const tabId = typeof p.tabId === 'number' ? p.tabId : await getActiveTabId();
  if (typeof p.accept !== 'boolean') throw new PageError('INVALID_PARAMS', 'pass accept: true|false');
  if (p.promptText !== undefined && typeof p.promptText !== 'string') throw new PageError('INVALID_PARAMS', 'promptText must be a string');
  const t = p.timeoutMs ?? 30_000;
  if (typeof t !== 'number' || !Number.isInteger(t) || t < 1_000 || t > 120_000) {
    throw new PageError('INVALID_PARAMS', 'timeoutMs must be an integer 1000..120000');
  }
  if (p.disarm === true) return { disarmed: dialogs.disarm(tabId) };
  return dialogs.arm(tabId, { accept: p.accept, promptText: p.promptText }, t);
}

/** Frames of the tab (R6): frameId 0 = top. Pass frameId to page actions to act inside one. */
async function frameList(tabId: number): Promise<unknown> {
  const res = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => ({ url: location.href, title: document.title, name: window.name }),
  });
  return res.map((r) => {
    const f = (r.result ?? {}) as { url?: string; title?: string; name?: string };
    const blocked = f.url ? isBlockedDomain(f.url) : false;
    return { frameId: r.frameId, url: f.url, ...(blocked ? { blocked: true } : { title: f.title, name: f.name || undefined }) };
  });
}

/**
 * Trusted key press via chrome.debugger (R6): optional focus first (ref/target,
 * frame-aware), then keyDown/keyUp with modifiers. Waits for a navigation the
 * key started (Enter submitting a form), like click/type (D17).
 */
async function press(cmdId: string, p: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
  const tabId = await getPageTabId(p);
  let k;
  try {
    k = parseKeyCombo(typeof p.key === 'string' ? p.key : '');
  } catch (e) {
    throw e instanceof ExtAgentError ? new PageError(e.code, wireMessage(e)) : e;
  }
  let focused: unknown;
  if (p.ref != null || p.target != null) {
    focused = ((await pageCommand(cmdId, 'focus', p, signal)) as { focused?: string })?.focused;
  }
  const started = Date.now();
  const release = await debuggers.acquire(tabId);
  try {
    if (signal.aborted) throw new PageError('COMMAND_CANCELLED', 'cancelled before the key was sent (not performed)');
    const base = {
      modifiers: k.modifiers,
      key: k.key,
      code: k.code,
      windowsVirtualKeyCode: k.keyCode,
      nativeVirtualKeyCode: k.keyCode,
    };
    const send = (params: Record<string, unknown>): Promise<unknown> =>
      openDialogs.guard(tabId, chrome.debugger.sendCommand({ tabId }, CDP_KEY, { ...base, ...params }));
    await send(k.text ? { type: 'keyDown', text: k.text, unmodifiedText: k.text } : { type: 'rawKeyDown' });
    await send({ type: 'keyUp' });
  } finally {
    release();
  }
  await waitNavSettle(tabId, signal);
  return withHandledDialog(tabId, started, { pressed: String(p.key), ...(focused ? { focused } : {}) });
}

/**
 * Eval JS in tab via chrome.debugger (D22): no remote-debugging-port needed.
 * Attaches/detaches each time — Chrome shows its debug banner.
 */
async function evalJs(tabId: number, expression: string, signal: AbortSignal): Promise<unknown> {
  const tab = await chrome.tabs.get(tabId);
  if (tab.url && isBlockedDomain(tab.url)) {
    throw new PageError('DOMAIN_BLOCKED', tab.url);
  }
  const target = { tabId };
  const started = Date.now();
  const release = await debuggers.acquire(tabId);
  // releasing the last hold detaches, which aborts a pending Runtime.evaluate
  // (e.g. a never-settling promise); the rejection answers the caller at once
  let onAbort = (): void => {};
  let terminating = false;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = (): void => {
      // a busy loop keeps the page frozen after a detach: stop the script itself first, detach after (dogfood)
      terminating = true;
      void chrome.debugger.sendCommand(target, 'Runtime.terminateExecution').catch(() => undefined).finally(release);
      reject(new PageError('COMMAND_CANCELLED', 'eval_js cancelled — the page script was terminated'));
    };
  });
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const evaluation = chrome.debugger.sendCommand(target, CDP_EVALUATE, {
      expression,
      returnByValue: true,
      awaitPromise: true,
      // V8 itself stops a busy loop: a terminate sent over chrome.debugger queues behind the busy evaluate,
      // so without this a `while(true)` froze the tab for good (dogfood). Under the server's 30 s dispatch timeout.
      timeout: EVAL_TIMEOUT_MS,
    });
    const guarded = openDialogs.guard(tabId, evaluation).catch((e: unknown) => {
      if (Date.now() - started >= EVAL_TIMEOUT_MS - 50) {
        throw new PageError('EVAL_FAILED', `the expression ran ${EVAL_TIMEOUT_MS / 1000}s and was terminated (busy loop?) — the page is responsive again`);
      }
      throw e;
    });
    const r = (await Promise.race([guarded, aborted])) as { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string } } };
    if (r.exceptionDetails) {
      throw new PageError(
        'EVAL_FAILED',
        r.exceptionDetails.exception?.description ?? 'unknown JS error',
      );
    }
    const v = r.result?.value;
    return withHandledDialog(tabId, started, { value: typeof v === 'string' ? v : JSON.stringify(v) ?? 'undefined' });
  } finally {
    signal.removeEventListener('abort', onAbort);
    if (!terminating) release();
  }
}

/**
 * Trusted click via chrome.debugger Input (isTrusted=true) — anti-bot sites
 * (Shopee variations, captcha-protected flows) ignore synthetic .click()
 * from content scripts. Gets coordinates from content script then dispatches.
 */
async function trustedClick(p: { ref?: unknown; target?: unknown; tabId?: unknown }, signal: AbortSignal): Promise<unknown> {
  const tabId = await getPageTabId(p);
  const target = { tabId };
  const started = Date.now();
  // attach FIRST: the debugging banner shifts the page — coords measured
  // before attach would be stale by the time the click lands
  const release = await debuggers.acquire(tabId);
  let clickedRef = '';
  try {
    const reply = (await sendToPage(tabId, {
      type: 'command',
      action: 'click_coords',
      params: { ref: p.ref, target: p.target },
    })) as CommandResult;
    if (!reply.ok) throw new PageError(reply.error.code, reply.error.message);
    const coords = reply.result as { x: number; y: number; ref: string; tag?: string };
    clickedRef = coords.ref;
    // last point where nothing was dispatched yet — cancelled here = not performed
    if (signal.aborted) throw new PageError('COMMAND_CANCELLED', 'cancelled before the click was dispatched');
    await chrome.debugger.sendCommand(target, CDP_MOUSE, {
      type: 'mouseMoved',
      x: coords.x,
      y: coords.y,
    });
    await chrome.debugger.sendCommand(target, CDP_MOUSE, {
      type: 'mousePressed',
      x: coords.x,
      y: coords.y,
      button: 'left',
      clickCount: 1,
    });
    // the release runs the page's click handler — an unarmed dialog blocks it
    await openDialogs.guard(
      tabId,
      chrome.debugger.sendCommand(target, CDP_MOUSE, {
        type: 'mouseReleased',
        x: coords.x,
        y: coords.y,
        button: 'left',
        clickCount: 1,
      }),
    );
  } finally {
    release();
  }
  return withHandledDialog(tabId, started, { clicked: clickedRef, trusted: true, tag: 'coords-post-attach' });
}

/**
 * Scroll via chrome.debugger wheel event — trusted input (isTrusted
 * true), unlike scrollBy from content script: lazy-feed sites (Facebook)
 * only hydrate when they see real user input.
 */
async function trustedScroll(
  tabId: number,
  direction: string,
  amount?: number,
  method?: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const target = { tabId };
  const release = await debuggers.acquire(tabId);
  try {
    if (signal?.aborted) throw new PageError('COMMAND_CANCELLED', 'cancelled before scrolling');
    const readY = () =>
      chrome.debugger.sendCommand(target, CDP_EVALUATE, {
        expression: 'String(scrollY)',
        returnByValue: true,
      }) as Promise<{ result?: { value?: string } }>;
    const before = Number(((await readY()).result?.value) ?? 0);
    if (method === 'key') {
      // PageDown/PageUp key events — some feeds respond to keys but not wheels
      const key = direction === 'up' ? 'PageUp' : 'PageDown';
      const vk = direction === 'up' ? 33 : 34;
      const presses = Math.max(1, Math.round((amount ?? 600) / 600));
      for (let i = 0; i < presses; i++) {
        await chrome.debugger.sendCommand(target, CDP_KEY, {
          type: 'rawKeyDown',
          windowsVirtualKeyCode: vk,
          nativeVirtualKeyCode: vk,
          key,
          code: key,
        });
        await chrome.debugger.sendCommand(target, CDP_KEY, {
          type: 'keyUp',
          windowsVirtualKeyCode: vk,
          nativeVirtualKeyCode: vk,
          key,
          code: key,
        });
      }
    } else {
      const dims = (await chrome.debugger.sendCommand(target, CDP_EVALUATE, {
        expression: 'JSON.stringify({w: innerWidth, h: innerHeight})',
        returnByValue: true,
      })) as { result?: { value?: string } };
      const { w = 800, h = 600 } = JSON.parse(dims.result?.value ?? '{}');
      const delta = (direction === 'up' ? -1 : 1) * (amount ?? 600);
      await chrome.debugger.sendCommand(target, CDP_MOUSE, {
        type: 'mouseWheel',
        x: Math.round(w / 2),
        y: Math.round(h / 2),
        deltaX: 0,
        deltaY: delta,
      });
    }
    await new Promise((r) => setTimeout(r, 150));
    const after = Number(((await readY()).result?.value) ?? 0);
    return { scrollY: after, before, method: method ?? 'wheel' };
  } finally {
    release();
  }
}

// ---- popup events ----
chrome.runtime.onMessage.addListener((msg: { type?: string }, _sender, sendResponse) => {
  if (msg?.type === 'popup_enabled_changed') {
    debuggers.reset(); // the user's toggle is the explicit re-allow after a dismissed banner (D69)
    void syncConnection(true);
  }
  if (msg?.type === 'activity_clear') {
    activity.clear();
  }
  if (msg?.type === 'dialog_notice' && _sender.tab?.id != null) {
    const n = msg as DialogNotice;
    // an armed tab is answered over CDP — only unarmed dialogs block commands
    if (n.phase === 'closed') openDialogs.closed(_sender.tab.id);
    else if (!dialogs.isArmed(_sender.tab.id)) openDialogs.opened(_sender.tab.id, { kind: n.kind, message: n.message });
  }
  if (msg?.type === 'scenario_delete') {
    // side panel delete button: same store path as the agent's delete
    scenarios.remove(String((msg as { name?: unknown }).name)).then(
      (r) => sendResponse({ ok: true, result: r }),
      (e: unknown) => sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) }),
    );
    return true;
  }
  sendResponse({ received: true });
  return false;
});

/**
 * userGesture=false (SW wake-up): do not auto-reconnect after the last socket
 * was replaced by another client or rejected for a bad token — that would
 * restart the kick-each-other loop. The popup toggle (userGesture=true) does.
 */
async function syncConnection(userGesture: boolean): Promise<void> {
  if (!(await getEnabled())) {
    conn.disconnect();
    return;
  }
  if (!userGesture) {
    const s = await chrome.storage.session.get(STORAGE_KEYS.CONN_STATUS);
    const last = s[STORAGE_KEYS.CONN_STATUS] as ConnStatus | undefined;
    if (last === 'replaced' || last === 'unauthorized') {
      setBadge(false);
      return;
    }
  }
  await conn.connect();
}

// MV3 service workers disallow top-level await; run async wake-up tasks via a sync entrypoint
function bootstrap(): void {
  // a run still "running" on SW start lost its worker (and its socket) mid-step
  void runs.interruptOpen('extension service worker restarted mid-run').catch((e) => console.error(JOURNAL_LOG, e));
  // worker wake-up: reconnect right away if the user still has it enabled
  void syncConnection(false);
}
bootstrap();
