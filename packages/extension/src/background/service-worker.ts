import { COMMAND_ACTIONS, type Command, capabilitiesFrame } from '@haipham22/browser-ext-agent-shared';
import { type ActivityEntry, STORAGE_KEYS } from '../shared/types.js';
import { CLOSE_DISABLED, type ConnStatus, type SocketLike, createConnection } from './connection.js';
import { createActivityLog, shouldLog } from './activity-log.js';
import { createCommandQueue } from './command-queue.js';
import { compilePatterns, redactText } from '../content/redact.js';
import { getActiveTabId } from './page-tabs.js';
import { debuggers, swState, tabOwners } from './sw-state.js';
import { routeWithFocus } from './command-routes.js';
import { listenUiMessages } from './sw-messages.js';
import {
  forActivityLog,
  getEnabled,
  handleApplyConfig,
  laneFor,
  outcomeOf,
  rememberIfSecretTyped,
  openScriptDoc,
  pinnedTab,
  toCommandError,
  withFollowUpSnapshot,
  withTabId,
} from './sw-routing.js';
import { syncEarlyCapture } from './early-capture.js';
import { runs } from './sw-stores.js';
import { type LocalResponse, createScriptHost } from './script-host.js';

// injected by compile.mjs: source revision of this build (capabilities handshake, D41)
declare const __BEA_REVISION__: string;

/**
 * Service worker: WS client (dial-out, D3) + router command.
 * Only connects WS when enabled by user in popup (D9).
 */

// per-tab serial lanes + cancel (R4)
const queue = createCommandQueue();

const JOURNAL_LOG = 'run journal';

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
  const logId = shouldLog(cmd.action) ? activity.start(await forActivityLog(cmd)) : null;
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
    const outcome = outcomeOf(cmd, result);
    // the step already acted on the page: a journal write failure must not turn it into an error
    if (journaled) await runs.result(cmd.run!, outcome.ok).catch((err) => console.error(JOURNAL_LOG, err));
    response = { id: cmd.id, ok: true, result };
    await rememberIfSecretTyped(cmd, result);
    if (logId) activity.finish(logId, outcome);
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
  await Promise.race([Promise.allSettled(scriptAnswers), new Promise((r) => setTimeout(r, 2000))]);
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
listenUiMessages({
  onScriptEvent: (scriptId, m) => scriptHost.onEvent(scriptId, m),
  onToggle: () => {
    debuggers.reset(); // the user's toggle is the explicit re-allow after a dismissed banner (D69)
    void syncConnection(true);
  },
  onEndpointChanged: () => {
    // a live socket would keep the old server while the popup shows the new one
    conn.disconnect();
    void syncConnection(true);
  },
  clearActivity: () => activity.clear(),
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
