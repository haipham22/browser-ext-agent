import { COMMAND_ACTIONS, capabilitiesFrame } from '@haipham22/browser-ext-agent-shared';
import { type ActivityEntry, STORAGE_KEYS } from '../shared/types.js';
import { CLOSE_DISABLED, type ConnStatus, type SocketLike, createConnection } from './connection.js';
import { createActivityLog } from './activity-log.js';
import { createCommandQueue } from './command-queue.js';
import { createCommandPipeline } from './command-pipeline.js';
import { compilePatterns, redactText } from '../content/redact.js';
import { getActiveTabId } from './page-tabs.js';
import { debuggers, swState, tabOwners } from './sw-state.js';
import { routeWithFocus } from './command-routes.js';
import { listenUiMessages } from './sw-messages.js';
import { getEnabled, openScriptDoc } from './sw-routing.js';
import { syncEarlyCapture } from './early-capture.js';
import { runs, scenarioSync } from './sw-stores.js';
import { SYNC_PREFIX } from './scenario-sync.js';
import { createScriptHost } from './script-host.js';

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
  onMessage: (raw) => void pipeline.handleServerMessage(raw),
  // describes the LOADED build so the server can detect a not-reloaded extension (R7)
  hello: () => JSON.stringify(capabilitiesFrame(__BEA_REVISION__, COMMAND_ACTIONS)),
  onStatus: (status: ConnStatus) => {
    setBadge(status === 'connected');
    if (status !== 'connected') {
      // nobody can receive these results any more: stop waits and skip queued commands so an
      // orphan (e.g. a 25s wait_for of a dead server) does not hold the tab lane, and a step
      // queued by a dead runner never runs later (R9, D44)
      queue.cancelAll();
      // the sessions lived in that server: a restarted agent gets its tab back at once
      tabOwners.releaseAll();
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

const pipeline = createCommandPipeline({
  queue,
  activity,
  runs,
  route: routeWithFocus,
  runScript: (cmd, signal) => scriptHost.run(cmd, signal),
  stopScripts: (reason) => scriptHost.stopAll(reason),
  send: (frame) => conn.send(frame),
});

const scriptHost = createScriptHost({
  exec: (cmd) => pipeline.execute(cmd),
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
    await pipeline.answerScriptsBeforeClose();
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

// D116: the side panel switch and changes arriving from the user's other devices
chrome.storage.onChanged.addListener((changes, area) => {
  const logSync = (e: unknown): void => console.error('[bea] scenario sync:', e);
  if (area === 'sync' && Object.keys(changes).some((k) => k.startsWith(SYNC_PREFIX)))
    scenarioSync.reconcileNow().catch(logSync);
  const toggled = changes[STORAGE_KEYS.SCENARIO_SYNC];
  if (area === 'local' && toggled)
    (toggled.newValue === true ? scenarioSync.reconcileNow() : scenarioSync.forget()).catch(logSync);
});

// MV3 service workers disallow top-level await; run async wake-up tasks via a sync entrypoint
function bootstrap(): void {
  // a run still "running" on SW start lost its worker (and its socket) mid-step
  void runs.interruptOpen('extension service worker restarted mid-run').catch((e) => console.error(JOURNAL_LOG, e));
  // worker wake-up: reconnect right away if the user still has it enabled
  void syncConnection(false);
  // edits made on other devices while this worker was asleep
  scenarioSync.reconcileNow().catch((e: unknown) => console.error('[bea] scenario sync:', e));
}
bootstrap();
