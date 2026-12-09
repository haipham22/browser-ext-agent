import {
  COMMAND_ACTIONS,
  ExtAgentError,
  capabilitiesFrame,
  normalizeWaitParams,
  wireMessage,
  secretConfigSchema,
  type Command,
  type SecretConfig,
} from '@haipham22/browser-ext-agent-shared';
import {
  STORAGE_KEYS,
  type PageCommand,
  type PageCancel,
  type CommandResult,
} from '../shared/types.js';
import { createConnection, type ConnStatus, type SocketLike } from './connection.js';
import { createActivityLog, shouldLog } from './activity-log.js';
import { createCommandQueue, abortableSleep, CancelledError } from './command-queue.js';
import { createScenarioStore, sha256Hex } from './scenario-store.js';
import { compilePatterns } from '../content/redact.js';

// injected by compile.mjs: source revision of this build (capabilities handshake, D41)
declare const __BEA_REVISION__: string;

/**
 * Service worker: WS client (dial-out, D3) + router command.
 * Chỉ nối WS khi user bật trong popup (D9).
 */

// content script đọc được storage.session sau setAccessLevel
chrome.storage.session.setAccessLevel({
  accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS',
});

let secretConfig: SecretConfig | null = null;

// per-tab serial lanes + cancel (R4)
const queue = createCommandQueue();

// tab management never runs inside a page — no lane, runs immediately
const LANELESS_ACTIONS = new Set(['tab_list', 'tab_new', 'tab_select', 'scenario_save', 'scenario_list', 'scenario_get', 'scenario_delete']);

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
    activity.note(status);
    void chrome.storage.session.set({
      [STORAGE_KEYS.CONNECTED]: status === 'connected',
      [STORAGE_KEYS.CONN_STATUS]: status,
    });
  },
  log: console,
});

async function handleServerMessage(raw: string): Promise<void> {
  let cmd: Command;
  try {
    cmd = JSON.parse(raw) as Command;
  } catch {
    return;
  }
  if (cmd.action === 'apply_config') {
    const parsed = secretConfigSchema.safeParse(cmd.params?.config);
    if (parsed.success) {
      secretConfig = parsed.data;
      await chrome.storage.session.set({
        [STORAGE_KEYS.SECRET_CONFIG]: parsed.data,
      });
    }
    return;
  }
  if (cmd.action === 'cancel') {
    // server gave up (timeout / agent abort): skip if queued, stop waits if running
    queue.cancel(String(cmd.params?.id));
    return;
  }
  let response: { id: string; ok: boolean; result?: unknown; error?: { code: string; message: string } };
  const logId = shouldLog(cmd.action) ? activity.start(cmd) : null;
  try {
    const lane = await laneFor(cmd);
    const result = await queue.run(cmd.id, lane, (signal) => routeCommand(cmd, signal));
    response = { id: cmd.id, ok: true, result };
    if (cmd.action === 'type' && (result as { sensitive?: boolean } | undefined)?.sensitive && typeof cmd.params?.text === 'string') {
      await rememberSecretTyped(cmd.params.text);
    }
    if (logId) activity.finish(logId, { ok: true, result });
  } catch (e) {
    const code =
      e instanceof PageError || e instanceof CancelledError || e instanceof ExtAgentError ? e.code : 'COMMAND_TIMEOUT';
    response = {
      id: cmd.id,
      ok: false,
      error: {
        code,
        message: e instanceof ExtAgentError ? wireMessage(e) : e instanceof Error ? e.message : String(e),
      },
    };
    if (logId) activity.finish(logId, { ok: false, error: response.error!.message });
  }
  conn.send(JSON.stringify(response));
}

class PageError extends Error {
  constructor(public code: string, public detail: string) {
    // content-script messages often already start with the code — don't print it twice
    super(detail.startsWith(code) ? detail : `${code}: ${detail}`);
  }
}

/** Route 1 command tới chrome.* hoặc content script. Trả result (không bọc ok). */
async function routeCommand(
  cmd: { id: string; action: string; params: Record<string, unknown> },
  signal: AbortSignal,
): Promise<unknown> {
  const p = cmd.params;
  switch (cmd.action) {
    case 'navigate': {
      const url = String(p.url);
      if (isBlockedDomain(url)) {
        throw new PageError('DOMAIN_BLOCKED', url);
      }
      return navigate(url, p.tabId as number | undefined, signal);
    }
    case 'tab_list':
      return (await chrome.tabs.query({})).map((t) => ({
        id: t.id,
        title: t.title,
        url: t.url,
        active: t.active,
      }));
    case 'tab_new':
      return chrome.tabs.create({ url: p.url as string | undefined, active: true });
    case 'tab_select': {
      const id = p.tabId as number;
      await chrome.tabs.update(id, { active: true });
      return { selected: id };
    }
    case 'tab_close': {
      const id = (p.tabId as number | undefined) ?? (await getActiveTabId());
      await chrome.tabs.remove(id);
      return { closed: id };
    }
    case 'screenshot':
      return screenshot(await getPageTabId(p));
    case 'scenario_save':
      return scenarios.save(p.scenario, p.overwrite === true);
    case 'scenario_list':
      return scenarios.list();
    case 'scenario_get':
      return scenarios.get(String(p.name));
    case 'scenario_delete':
      return scenarios.remove(String(p.name));
    case 'eval_js':
      return evalJs(await getPageTabId(p), String(p.expression), signal);
    case 'click':
      if (p.trusted === true) return trustedClick(p, signal);
      // synthetic content-script .click(): unwrap like every page action —
      // returning the raw CommandResult swallowed ELEMENT_NOT_FOUND as success
      return pageCommand(cmd.id, cmd.action, p, signal);
    case 'wait_for': {
      const spec = normalizeWaitParams(p); // INVALID_PARAMS before anything waits
      // url waits must outlive the content script (it dies on navigation)
      if (spec.state === 'url') return waitUrl(await getPageTabId(p), spec.url!, spec.timeoutMs, signal);
      return pageCommand(cmd.id, cmd.action, p, signal);
    }
    case 'scroll':
      return trustedScroll(
        await getPageTabId(p),
        String(p.direction),
        p.amount as number | undefined,
        p.method as string | undefined,
        signal,
      );
    default:
      // remaining page-level actions -> content script of the target tab
      return pageCommand(cmd.id, cmd.action, p, signal);
  }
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
    const r = (await sendToPage(tabId, { type: 'command', action, params: p, cmdId })) as CommandResult;
    if (!r.ok) throw new PageError(r.error.code, r.error.message);
    if (action === 'click' || action === 'type') await waitNavSettle(tabId, signal);
    return r.result;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * D25: mọi lệnh cấp-trang chỉ chạy trên tab active của window hiện tại.
 * Agent truyền tabId khác active -> lỗi, phải tab_select trước.
 * tab_list vẫn trả tất cả tab (chỉ đọc metadata, không chạy vào trang).
 */
async function getPageTabId(p: Record<string, unknown>): Promise<number> {
  const activeId = await getActiveTabId();
  if (p.tabId != null && p.tabId !== activeId) {
    throw new PageError('TAB_NOT_ACTIVE', `tab ${p.tabId} is not the active tab — run tab_select first`);
  }
  return activeId;
}

async function getActiveTabId(): Promise<number> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new PageError('NOT_ACTIVATED', 'no active tab');
  return tab.id;
}

function isBlockedDomain(url: string): boolean {
  if (!secretConfig?.blockedDomains.length) return false;
  try {
    const host = new URL(url).hostname;
    return secretConfig.blockedDomains.some(
      (d) => host === d || host.endsWith(`.${d}`),
    );
  } catch {
    return true; // URL hỏng -> chặn mặc định
  }
}

/** Navigate: đợi load xong (tabs.onUpdated, timeout 15s), trả title+url. */
async function navigate(url: string, tabId: number | undefined, signal: AbortSignal): Promise<unknown> {
  if (tabId != null && tabId !== (await getActiveTabId())) {
    throw new PageError('TAB_NOT_ACTIVE', `tab ${tabId} is not the active tab — run tab_select first`);
  }
  let tab: chrome.tabs.Tab;
  if (tabId) {
    tab = await chrome.tabs.update(tabId, { url });
  } else {
    tab = await chrome.tabs.create({ url, active: true });
  }
  if (!tab.id) throw new PageError('TAB_NOT_FOUND', 'no tab id after create');
  await waitTabComplete(tab.id, 15_000, signal);
  const done = await chrome.tabs.get(tab.id);
  return { tabId: done.id, title: done.title, url: done.url };
}

function waitTabComplete(id: number, timeoutMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      signal.removeEventListener('abort', onAbort);
      resolve(); // đợi lâu quá -> vẫn trả, agent tự snapshot xem tình hình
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
 * then captureVisibleTab, then unmask.
 * D25: tabId đã được getPageTabId kiểm tra = tab active, nên
 * captureVisibleTab(tab.windowId) luôn capture đúng tab (thay guard D18).
 */
async function screenshot(tabId: number): Promise<unknown> {
  const tab = await chrome.tabs.get(tabId);
  await sendToPage(tabId, { type: 'command', action: 'prepare_screenshot', params: {} });
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
      format: 'png',
    });
    return { dataUrl };
  } finally {
    await sendToPage(tabId, { type: 'command', action: 'finish_screenshot', params: {} });
  }
}

/** Gửi message tới content script; script chưa có -> inject rồi thử lại 1 lần. */
async function sendToPage(tabId: number, msg: PageCommand): Promise<unknown> {
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch {
    await chrome.scripting.executeScript({
      files: ['content.js'],
      target: { tabId },
    });
    return chrome.tabs.sendMessage(tabId, msg);
  }
}

/**
 * Eval JS trong tab qua chrome.debugger (D22): không cần Chrome chạy với
 * remote-debugging-port. Attach/detach mỗi lần — Chrome hiện banner debug.
 */
async function evalJs(tabId: number, expression: string, signal: AbortSignal): Promise<unknown> {
  const tab = await chrome.tabs.get(tabId);
  if (tab.url && isBlockedDomain(tab.url)) {
    throw new PageError('DOMAIN_BLOCKED', tab.url);
  }
  const target = { tabId };
  await chrome.debugger.attach(target, '1.3');
  // detaching aborts a pending Runtime.evaluate (e.g. a never-settling promise)
  const onAbort = (): void => void chrome.debugger.detach(target).catch(() => {});
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const r = (await chrome.debugger.sendCommand(target, 'Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })) as { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string } } };
    if (r.exceptionDetails) {
      throw new PageError(
        'EVAL_FAILED',
        r.exceptionDetails.exception?.description ?? 'unknown JS error',
      );
    }
    const v = r.result?.value;
    return { value: typeof v === 'string' ? v : JSON.stringify(v) ?? 'undefined' };
  } finally {
    signal.removeEventListener('abort', onAbort);
    await chrome.debugger.detach(target).catch(() => {});
  }
}

/**
 * Trusted click qua chrome.debugger Input (isTrusted=true) — các site
 * anti-bot (Shopee variation, captcha-protected flows) bỏ qua .click()
 * tổng hợp từ content script. Lấy toạ độ từ content script rồi dispatch.
 */
async function trustedClick(p: { ref?: unknown; target?: unknown; tabId?: unknown }, signal: AbortSignal): Promise<unknown> {
  const tabId = await getPageTabId(p as Record<string, unknown>);
  const target = { tabId };
  // attach FIRST: the debugging banner shifts the page — coords measured
  // before attach would be stale by the time the click lands
  await chrome.debugger.attach(target, '1.3');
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
    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: coords.x,
      y: coords.y,
    });
    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: coords.x,
      y: coords.y,
      button: 'left',
      clickCount: 1,
    });
    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: coords.x,
      y: coords.y,
      button: 'left',
      clickCount: 1,
    });
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
  return { clicked: clickedRef, trusted: true, tag: 'coords-post-attach' };
}

/**
 * Scroll bằng wheel event của chrome.debugger — trusted input (isTrusted
 * true), khác scrollBy từ content script: các trang lazy-feed (Facebook)
 * chỉ hydrate khi thấy input của người thật.
 */
async function trustedScroll(
  tabId: number,
  direction: string,
  amount?: number,
  method?: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const target = { tabId };
  await chrome.debugger.attach(target, '1.3');
  try {
    if (signal?.aborted) throw new PageError('COMMAND_CANCELLED', 'cancelled before scrolling');
    const readY = () =>
      chrome.debugger.sendCommand(target, 'Runtime.evaluate', {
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
        await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', {
          type: 'rawKeyDown',
          windowsVirtualKeyCode: vk,
          nativeVirtualKeyCode: vk,
          key,
          code: key,
        });
        await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', {
          type: 'keyUp',
          windowsVirtualKeyCode: vk,
          nativeVirtualKeyCode: vk,
          key,
          code: key,
        });
      }
    } else {
      const dims = (await chrome.debugger.sendCommand(target, 'Runtime.evaluate', {
        expression: 'JSON.stringify({w: innerWidth, h: innerHeight})',
        returnByValue: true,
      })) as { result?: { value?: string } };
      const { w = 800, h = 600 } = JSON.parse(dims.result?.value ?? '{}');
      const delta = (direction === 'up' ? -1 : 1) * (amount ?? 600);
      await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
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
    await chrome.debugger.detach(target).catch(() => {});
  }
}

// ---- popup events ----
chrome.runtime.onMessage.addListener((msg: { type?: string }, _sender, sendResponse) => {
  if (msg?.type === 'popup_enabled_changed') {
    void syncConnection(true);
  }
  if (msg?.type === 'activity_clear') {
    activity.clear();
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

// worker wake-up: reconnect right away if the user still has it enabled
void syncConnection(false);
