import { COMMAND_ACTIONS, type Command, ExtAgentError, capabilitiesFrame, normalizeWaitParams, secretConfigSchema, wireMessage } from '@haipham22/browser-ext-agent-shared';
import { type DialogNotice, STORAGE_KEYS } from '../shared/types.js';
import { type ConnStatus, type SocketLike, createConnection } from './connection.js';
import { createActivityLog, shouldLog } from './activity-log.js';
import { CancelledError, createCommandQueue } from './command-queue.js';
import { createScenarioStore, sha256Hex } from './scenario-store.js';
import { createRunJournal } from './run-journal.js';
import { compilePatterns, redactText } from '../content/redact.js';
import { DOMAIN_GUARDED_ACTIONS, assertTabAllowed, tabListView } from './domain-guard.js';
import { EXPECT_KINDS, type ExpectDeps, type ExpectKind, withExpect } from './expect-outcome.js';
import { OWNED_ACTIONS } from './tab-owners.js';
import { screenshot } from './page-capture.js';
import { armDialog, frameList, pageCommand } from './page-messaging.js';
import { navigate, waitUrl } from './page-navigation.js';
import { blockedDomains, getActiveTabId, getPageTabId, isBlockedDomain, resolvePageTab } from './page-tabs.js';
import { PageError, configLoaded, debuggers, dialogs, focus, openDialogs, swState, tabOwners } from './sw-state.js';
import { evalJs, press, trustedClick, trustedScroll } from './trusted-input.js';

// injected by compile.mjs: source revision of this build (capabilities handshake, D41)
declare const __BEA_REVISION__: string;

/**
 * Service worker: WS client (dial-out, D3) + router command.
 * Only connects WS when enabled by user in popup (D9).
 */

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

// input-like actions get focus emulation in a background tab; read-only ones (snapshot, console,
// wait_for) run without it so they do not flash the debugging banner
// not screenshot: a capture taken right after focus emulation flips the tab's visibility sometimes
// never returns (R5 E2E: 1 of 4), while a plain capture of a hidden tab returned 4 of 4
const FOCUS_ACTIONS = new Set(['click', 'type', 'press', 'select_option', 'set_checked', 'scroll', 'eval_js', 'attach_files']);

const JOURNAL_LOG = 'run journal';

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
  redact: (s) => redactText(s, compilePatterns(swState.secretConfig)),
  load: async () => (await chrome.storage.session.get(STORAGE_KEYS.ACTIVITY_LOG))[STORAGE_KEYS.ACTIVITY_LOG] ?? [],
  save: (entries) => chrome.storage.session.set({ [STORAGE_KEYS.ACTIVITY_LOG]: entries }),
});

// saved scenarios (R8, D42): storage.local survives browser restarts
const MAX_SECRET_HASHES = 200;

const scenarios = createScenarioStore({
  load: async () => (await chrome.storage.local.get(STORAGE_KEYS.SCENARIOS))[STORAGE_KEYS.SCENARIOS] ?? {},
  save: (all) => chrome.storage.local.set({ [STORAGE_KEYS.SCENARIOS]: all }),
  wasTypedIntoSecret: async (text) => (await secretHashes()).includes(await sha256Hex(text)),
  sensitivePatterns: () => compilePatterns(swState.secretConfig),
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
  swState.secretConfig = parsed.data;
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
  if (!DOMAIN_GUARDED_ACTIONS.has(action) || !swState.secretConfig?.blockedDomains.length) return;
  let tabId: number;
  if (action === 'handle_dialog' || action === 'tab_select' || action === 'tab_close') {
    tabId = typeof p.tabId === 'number' ? p.tabId : await getActiveTabId();
  }
  else tabId = await getPageTabId(p);
  assertTabAllowed(await chrome.tabs.get(tabId), swState.secretConfig.blockedDomains);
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
