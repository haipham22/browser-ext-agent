import {
  COMMAND_ACTIONS,
  type Command,
  ExtAgentError,
  capabilitiesFrame,
  secretConfigSchema,
  wireMessage,
} from '@haipham22/browser-ext-agent-shared';
import { type ActivityEntry, type DialogNotice, STORAGE_KEYS } from '../shared/types.js';
import { CLOSE_DISABLED, type ConnStatus, type SocketLike, createConnection } from './connection.js';
import { createActivityLog, shouldLog } from './activity-log.js';
import { CancelledError, createCommandQueue } from './command-queue.js';
import { compilePatterns, redactText } from '../content/redact.js';
import { getActiveTabId } from './page-tabs.js';
import { PageError, debuggers, dialogs, openDialogs, swState, tabOwners } from './sw-state.js';
import { FOCUS_ACTIONS, routeWithFocus } from './command-routes.js';
import { syncEarlyCapture } from './early-capture.js';
import { rememberSecretTyped, runs, scenarios, secretHashes } from './sw-stores.js';
import { redactSecretUrl } from './secret-urls.js';
import { sha256Hex } from './scenario-store.js';
import { type LocalResponse, createScriptHost } from './script-host.js';
import { OFFSCREEN_PATH, type ScriptEvent } from '../../sandbox/messages.js';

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
  // browser_script: its browser.* calls take their own lanes (D76)
  'script_run',
]);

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

/**
 * R37/R46: an input action without a tabId runs on the tab that was active when it ARRIVED (its lane), not
 * whichever is active once its turn comes — a switch in between is refused (TAB_NOT_ACTIVE), never acted on.
 */
function pinnedTab(cmd: Command, lane: string | null): number | undefined {
  if (!lane || cmd.params?.tabId != null || !FOCUS_ACTIONS.has(cmd.action)) return undefined;
  return Number(lane.slice('tab:'.length));
}

/**
 * R60: the snapshot a tool answer carries is taken in the SAME lane turn as its action — asked for afterwards it
 * queued behind every call fired meanwhile, so five parallel clicks all answered when the last one finished.
 * It reads the tab the action opened, else the one it acted on (R37/R51).
 */
async function withFollowUpSnapshot(
  cmd: Command,
  acted: unknown,
  snap: Record<string, unknown>,
  pin: number | undefined,
  signal: AbortSignal,
): Promise<unknown> {
  if (!acted || typeof acted !== 'object' || Array.isArray(acted)) return acted;
  const r = acted as { tabId?: unknown; openedTab?: unknown; tabClosed?: unknown };
  const reported = typeof r.openedTab === 'number' ? r.openedTab : typeof r.tabId === 'number' ? r.tabId : pin;
  let followUp: unknown;
  try {
    const params = { ...snap, tabId: snap.tabId ?? reported, session: cmd.params?.session };
    followUp = await routeWithFocus({ id: `${cmd.id}-snapshot`, action: 'snapshot', params }, signal);
  } catch (e) {
    followUp = { error: toCommandError(e).message };
  }
  return { ...acted, followUpSnapshot: followUp };
}

/** The result names the tab it acted on, so the server snapshots that tab and the agent knows which one it was. */
function withTabId(result: unknown, tabId: number | undefined): unknown {
  if (tabId === undefined || !result || typeof result !== 'object' || Array.isArray(result) || 'tabId' in result)
    return result;
  return { ...result, tabId };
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
  load: async () =>
    ((await chrome.storage.session.get(STORAGE_KEYS.ACTIVITY_LOG))[STORAGE_KEYS.ACTIVITY_LOG] as
      ActivityEntry[] | undefined) ?? [],
  save: (entries) => chrome.storage.session.set({ [STORAGE_KEYS.ACTIVITY_LOG]: entries }),
});

function setBadge(on: boolean): void {
  void chrome.action.setBadgeText({ text: on ? 'ON' : '' });
}

let prevConnStatus: ConnStatus | null = null;

const conn = createConnection({
  createSocket: (url) => new WebSocket(url) as unknown as SocketLike,
  isEnabled: getEnabled,
  getEndpoint: async () => {
    const o = await chrome.storage.local.get([STORAGE_KEYS.SERVER_URL, STORAGE_KEYS.EXT_TOKEN]);
    return {
      url: (o[STORAGE_KEYS.SERVER_URL] as string | undefined) || 'ws://localhost:8765',
      token: (o[STORAGE_KEYS.EXT_TOKEN] as string | undefined) ?? '',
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
  if (code === 'COMMAND_TIMEOUT' && e instanceof Error && /parameter 'tabId'/.test(e.message))
    return {
      code: 'TAB_NOT_FOUND',
      message: 'TAB_NOT_FOUND: tabId is not a valid tab id — browser_tab_list shows them',
    };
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
    case 'compat_status':
      // R28: connected, but every tool call fails EXTENSION_OUTDATED — the popup shows why
      if (String(cmd.id).startsWith('compat-') && typeof cmd.params?.issue === 'string') {
        await chrome.storage.session.set({
          [STORAGE_KEYS.CONN_STATUS]: 'outdated',
          [STORAGE_KEYS.COMPAT_ISSUE]: cmd.params.issue.slice(0, 300),
        });
      }
      return true;
    default:
      return false;
  }
}

/** One command through the whole pipeline: lane, journal, route, activity log. Never throws. */
async function execute(cmd: Command): Promise<LocalResponse & { id: string }> {
  let response: LocalResponse & { id: string };
  // R52: a URL carrying a value typed into a secret field is masked before the side panel stores it
  const url = cmd.params?.url;
  const logged =
    typeof url === 'string'
      ? { ...cmd, params: { ...cmd.params, url: await redactSecretUrl(url, await secretHashes(), sha256Hex) } }
      : cmd;
  const logId = shouldLog(cmd.action) ? activity.start(logged) : null;
  let journaled = false;
  try {
    const lane = await laneFor(cmd);
    const pin = pinnedTab(cmd, lane);
    const { followUpSnapshot, ...actionParams } = cmd.params ?? {};
    const routed = { ...cmd, params: pin === undefined ? actionParams : { ...actionParams, tabId: pin } };
    const result = withTabId(
      await queue.run(
        cmd.id,
        lane,
        async (signal) => {
          if (cmd.run) {
            // R9: intent is on disk before the step touches the page
            await runs.intent(cmd.run);
            journaled = true;
          }
          if (cmd.action === 'script_run') return scriptHost.run(cmd, signal);
          const acted = await routeWithFocus(routed, signal);
          return followUpSnapshot && typeof followUpSnapshot === 'object'
            ? withFollowUpSnapshot(cmd, acted, followUpSnapshot as Record<string, unknown>, pin, signal)
            : acted;
        },
        { first: cmd.action === 'snapshot' && cmd.params?.followUp === true },
      ),
      pin,
    );
    // script_run answers ok:true with {ok:false} inside when the SCRIPT failed: the row and the journal step must read as an error (dogfood r2/r4)
    const scriptFailed =
      cmd.action === 'script_run' && (result as { ok?: boolean; error?: string } | undefined)?.ok === false;
    // the step already acted on the page: a journal write failure must not turn it into an error
    if (journaled) await runs.result(cmd.run!, !scriptFailed).catch((err) => console.error(JOURNAL_LOG, err));
    response = { id: cmd.id, ok: true, result };
    if (
      cmd.action === 'type' &&
      (result as { sensitive?: boolean } | undefined)?.sensitive &&
      typeof cmd.params?.text === 'string'
    ) {
      await rememberSecretTyped(cmd.params.text);
    }
    if (logId)
      activity.finish(
        logId,
        scriptFailed
          ? { ok: false, error: String((result as { error?: string }).error ?? 'script failed') }
          : { ok: true, result },
      );
  } catch (e) {
    const error = toCommandError(e);
    response = { id: cmd.id, ok: false, error };
    if (logId) activity.finish(logId, { ok: false, error: error.message });
    if (journaled) await runs.result(cmd.run!, false, error.code).catch((err) => console.error(JOURNAL_LOG, err));
  }
  return response;
}

async function handleServerMessage(raw: string): Promise<void> {
  let cmd: Command;
  try {
    cmd = JSON.parse(raw) as Command;
  } catch {
    return;
  }
  if (await handleInternalFrame(cmd)) return;
  const answer = execute(cmd);
  if (cmd.action === 'script_run') {
    scriptAnswers.add(answer);
    void answer.finally(() => scriptAnswers.delete(answer));
  }
  conn.send(JSON.stringify(await answer));
}

/** script_run commands whose answer is not sent yet: a switch-off lets them answer before the socket closes (R44) */
const scriptAnswers = new Set<Promise<unknown>>();

async function answerScriptsBeforeClose(): Promise<void> {
  if (scriptAnswers.size === 0) return;
  scriptHost.stopAll('EXTENSION_NOT_ENABLED: the user switched the extension off while the script ran');
  // the answers are sent by handleServerMessage, which awaited them first
  await Promise.race([Promise.allSettled([...scriptAnswers]), new Promise((r) => setTimeout(r, 2000))]);
}

// ---- browser_script (D76): agent JS in a sandboxed Worker, hosted by an offscreen document ----
let creatingDoc: Promise<void> | null = null;
async function openScriptDoc(): Promise<void> {
  // hasDocument() is already true while the document loads and cannot receive messages yet
  if (!creatingDoc && (await chrome.offscreen.hasDocument())) return;
  creatingDoc ??= chrome.offscreen
    .createDocument({
      url: OFFSCREEN_PATH,
      reasons: [chrome.offscreen.Reason.IFRAME_SCRIPTING, chrome.offscreen.Reason.WORKERS],
      justification: "Runs the AI agent's browser_script code in a sandboxed Worker (no extension APIs, no network)",
    })
    .finally(() => (creatingDoc = null));
  await creatingDoc;
}

const scriptHost = createScriptHost({
  exec: execute,
  cancel: (id) => queue.cancel(id),
  activeTab: () => getActiveTabId().catch(() => undefined),
  send: async (m) => {
    await chrome.runtime.sendMessage(m);
  },
  openDoc: openScriptDoc,
  closeDoc: async () => {
    const open = await chrome.offscreen.hasDocument();
    if (open && scriptHost.active() === 0) await chrome.offscreen.closeDocument();
  },
});

// ---- popup events ----
chrome.runtime.onMessage.addListener((msg: { type?: string }, _sender, sendResponse) => {
  if (msg?.type === 'script_event') {
    // only our own offscreen document relays a script's Worker (D76)
    if (_sender.url === chrome.runtime.getURL(OFFSCREEN_PATH)) {
      const e = msg as ScriptEvent;
      scriptHost.onEvent(String(e.scriptId), e.msg);
    }
    return false;
  }
  if (msg?.type === 'popup_enabled_changed') {
    debuggers.reset(); // the user's toggle is the explicit re-allow after a dismissed banner (D69)
    void syncConnection(true);
  }
  if (msg?.type === 'popup_endpoint_changed') {
    // a live socket would keep the old server while the popup shows the new one
    conn.disconnect();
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
  const enabled = await getEnabled();
  syncEarlyCapture(enabled).catch((e: unknown) => console.error('[bea] early console capture:', e));
  if (!enabled) {
    await answerScriptsBeforeClose();
    conn.disconnect(CLOSE_DISABLED, 'disabled by user');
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
