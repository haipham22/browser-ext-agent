import { type SecretConfig, secretConfigSchema } from '@haipham22/browser-ext-agent-shared';
import { compilePatterns, redactText } from '../content/redact.js';
import { STORAGE_KEYS } from '../shared/types.js';
import { createDebuggerPool } from './debugger-pool.js';
import { createDialogArms } from './dialog-arm.js';
import { createOpenDialogs } from './open-dialogs.js';
import { createFocusEmulation } from './background-tabs.js';
import { createTabOwners } from './tab-owners.js';
import { createOpenedTabs } from './opened-tabs.js';

/**
 * Service-worker singletons shared by the router and the page/tab/debugger helpers:
 * one debugger attach per tab, armed dialogs, open dialogs, tab owners, the secret config.
 */

// storage.session holds the activity log, secret-field hashes and the secret config:
// extension pages only — content scripts get the config with each command (A5, D49)
void chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

export const swState: { secretConfig: SecretConfig | null } = { secretConfig: null };

// a restarted SW must not run a command with NO blockedDomains before the server re-pushes them
export const configLoaded: Promise<void> = chrome.storage.session.get(STORAGE_KEYS.SECRET_CONFIG).then(
  (o) => {
    const parsed = secretConfigSchema.safeParse(o[STORAGE_KEYS.SECRET_CONFIG]);
    if (!swState.secretConfig && parsed.success) swState.secretConfig = parsed.data;
  },
  (e: unknown) => console.error('secret config load', e),
);

// one debugger attach per tab, shared by trusted input, eval_js and armed dialogs (R6)
export const debuggers = createDebuggerPool({
  attach: (tabId) => chrome.debugger.attach({ tabId }, '1.3'),
  detach: (tabId) => chrome.debugger.detach({ tabId }),
});

export const debuggerEvents = new Set<(tabId: number, method: string, params: unknown) => void>();

chrome.debugger.onEvent.addListener((src, method, params) => {
  if (src.tabId != null) for (const fn of debuggerEvents) fn(src.tabId, method, params);
});

/** the owner's sensitivePatterns, for everything that leaves the browser or is stored */
export const redactSecrets = (s: string): string => redactText(s, compilePatterns(swState.secretConfig));

export const dialogs = createDialogArms({
  redact: redactSecrets,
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

/** a page blocked by a dialog runs nothing; a free one answers in a few ms */
const DIALOG_PING_MS = 150;

export const openDialogs = createOpenDialogs(redactSecrets, (tabId, frameId) =>
  Promise.race([
    chrome.scripting
      .executeScript({ target: { tabId, frameIds: [frameId] }, injectImmediately: true, func: () => true })
      .then(
        () => true,
        () => true,
      ),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), DIALOG_PING_MS)),
  ]),
);

export const tabOwners = createTabOwners();

chrome.tabs.onRemoved.addListener((tabId) => {
  tabOwners.forget(tabId);
  openDialogs.closed(tabId);
});

/** When the front tab last changed by the user's hand (0 = by an agent's own tab command). */
export const front = { switchedAt: 0 };

chrome.tabs.onActivated.addListener(() => (front.switchedAt = Date.now()));
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) front.switchedAt = Date.now();
});

export const openedTabs = createOpenedTabs();

chrome.tabs.onCreated.addListener((tab) => openedTabs.onCreated(tab));

// background-tab input (R5, D46): focus emulation over the shared debugger attach
export const focus = createFocusEmulation(
  {
    acquire: (tabId) => debuggers.acquire(tabId),
    send: (tabId, method, params) => chrome.debugger.sendCommand({ tabId }, method, params),
  },
  (e) => console.error('focus emulation', e),
);

export const BACKGROUND_CAPTURE_MS = 8_000;

export const EVAL_TIMEOUT_MS = 25_000;

export const CDP_KEY = 'Input.dispatchKeyEvent';

export const CDP_MOUSE = 'Input.dispatchMouseEvent';

export const CDP_EVALUATE = 'Runtime.evaluate';

export class PageError extends Error {
  constructor(
    public code: string,
    public detail: string,
    /** the command typed into a secret field before it failed */
    public sensitive = false,
  ) {
    // content-script messages often already start with the code — don't print it twice
    super(detail.startsWith(code) ? detail : `${code}: ${detail}`);
  }
}
