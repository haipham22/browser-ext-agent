import { isBlockedFrame } from '@haipham22/browser-ext-agent-shared';
import { type CommandResult, type PageCancel, type PageCommand } from '../shared/types.js';
import { ERROR_PAGE, withInputOutcome } from './page-navigation.js';
import { blockedDomains, getActiveTabId, getPageTabId } from './page-tabs.js';
import { PageError, dialogs, openDialogs, redactSecrets, swState } from './sw-state.js';
import { shownUrl } from './sw-stores.js';

/** Talking to the content script: send a command to one frame (inject on demand), unwrap its result; dialogs and frames. */

const SETTLING_ACTIONS: ReadonlySet<string> = new Set(['click', 'type', 'set_checked']);

/** Sent again freely when the page went away before answering; anything else may have run already. */
const REPEATABLE_ACTIONS: ReadonlySet<string> = new Set([
  'snapshot',
  'find',
  'wait_for',
  'console_logs',
  'click_coords',
  'prepare_screenshot',
  'finish_screenshot',
]);

/** Chrome's answer when no content script listens: nothing received the message. */
const NO_RECEIVER = /receiving end|establish connection/i;

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Page-level action via the content script. Unwraps the CommandResult: a
 * failed result THROWS (so the agent and the activity log see the error),
 * and click/type wait for a navigation they started (D17).
 */
export async function pageCommand(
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
    const run = async (): Promise<unknown> => {
      const r = (await openDialogs.guard(tabId, () =>
        sendToPage(tabId, { type: 'command', action, params: p, cmdId }, frameId),
      )) as CommandResult;
      if (!r.ok) throw new PageError(r.error.code, r.error.message, r.error.sensitive);
      return r.result;
    };
    // typing without submit never navigates: no settle wait (R42)
    const settles = SETTLING_ACTIONS.has(action) && !(action === 'type' && p.submit !== true);
    const result = settles ? await withInputOutcome(tabId, signal, run as () => Promise<object>) : await run();
    return withHandledDialog(tabId, started, result);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/** Run content.js in a frame that has none yet; says why when nothing can run there. */
async function injectContent(tabId: number, frameId: number, injectImmediately: boolean): Promise<void> {
  try {
    await chrome.scripting.executeScript({
      files: ['content.js'],
      target: { tabId, frameIds: [frameId] },
      injectImmediately,
    });
  } catch (e) {
    const m = messageOf(e);
    // about:, chrome://, data:, the Web Store: nothing can run there — say so instead of a timeout (dogfood)
    if (/cannot access|cannot be scripted|cannot script/i.test(m)) {
      // Chrome names the extension's own URL for about:blank — say which page it was (dogfood r2)
      const url = await chrome.tabs.get(tabId).then(
        (t) => t.url || t.pendingUrl || '?',
        () => '?',
      );
      throw new PageError(
        'PAGE_NOT_ACCESSIBLE',
        `the extension cannot script ${(await shownUrl(url)).slice(0, 120)} (not performed)`,
      );
    }
    if (ERROR_PAGE.test(m))
      throw new PageError('NAVIGATION_FAILED', `tab ${tabId} has no page to act on (not performed)`);
    if (/frame/i.test(m)) throw new PageError('FRAME_NOT_FOUND', `frameId ${frameId}: ${m}`);
    throw e;
  }
}

const wentAway = (action: string): PageError =>
  new PageError('COMMAND_CANCELLED', `the page went away before it answered "${action}" — it may have run`);

/** Send message to content script; if missing, inject and retry once. */
export async function sendToPage(tabId: number, command: PageCommand, frameId = 0): Promise<unknown> {
  // the config travels with the command (D49): the page never runs one unconfigured
  const msg: PageCommand = { ...command, config: swState.secretConfig ?? undefined };
  // always address ONE frame: once content.js runs in child frames (R6), a
  // broadcast would be answered by whichever frame replies first
  const send = async (): Promise<unknown> => {
    const reply: unknown = await chrome.tabs.sendMessage(tabId, msg, { frameId });
    // a tab closed mid-command answers undefined
    if (reply === undefined) throw wentAway(command.action);
    return reply;
  };
  try {
    return await send();
  } catch (error_) {
    if (!NO_RECEIVER.test(messageOf(error_)) && !REPEATABLE_ACTIONS.has(command.action)) throw wentAway(command.action);
  }
  // a frame that never finishes loading is still painted: its mask cannot wait for document_idle
  await injectContent(tabId, frameId, /_screenshot$/.test(command.action));
  try {
    return await send();
  } catch (error_) {
    if (!NO_RECEIVER.test(messageOf(error_))) throw error_;
    throw new PageError(
      'PAGE_NOT_ACCESSIBLE',
      'the page is being replaced by another one — browser_wait_for it, then repeat (not performed)',
    );
  }
}

/** Add the dialog an armed browser_handle_dialog answered while this command ran (R6). */
export function withHandledDialog(tabId: number, since: number, result: unknown): unknown {
  const d = dialogs.takeHandled(tabId, since);
  if (!d) return result;
  const dialog = { type: d.type, message: d.message, accepted: d.accepted, ...(d.error ? { error: d.error } : {}) };
  return result && typeof result === 'object' && !Array.isArray(result) ? { ...result, dialog } : { result, dialog };
}

/** browser_handle_dialog: arm a one-shot answer for the tab's NEXT dialog (R6). */
export async function armDialog(p: Record<string, unknown>): Promise<unknown> {
  const tabId = typeof p.tabId === 'number' ? p.tabId : await getActiveTabId();
  if (typeof p.accept !== 'boolean') throw new PageError('INVALID_PARAMS', 'pass accept: true|false');
  if (p.promptText !== undefined && typeof p.promptText !== 'string')
    throw new PageError('INVALID_PARAMS', 'promptText must be a string');
  const t = p.timeoutMs ?? 30_000;
  if (typeof t !== 'number' || !Number.isInteger(t) || t < 1_000 || t > 120_000) {
    throw new PageError('INVALID_PARAMS', 'timeoutMs must be an integer 1000..120000');
  }
  if (p.disarm === true) return { disarmed: dialogs.disarm(tabId) };
  return dialogs.arm(tabId, { accept: p.accept, promptText: p.promptText }, t);
}

export const FRAME_LIST_TIMEOUT_MS = 10_000;
const MAX_FRAME_URL = 150;

/** Child-frame URLs of ad/tracking slots carry kilobytes of query; the page and the path identify a frame. */
function frameUrl(url: string | undefined, frameId: number): string | undefined {
  if (!url || frameId === 0) return url;
  const bare = redactSecrets(url.split(/[?#]/)[0]!);
  return bare.length > MAX_FRAME_URL ? `${bare.slice(0, MAX_FRAME_URL)}…` : bare;
}

/** Frames of the tab (R6): frameId 0 = top. Pass frameId to page actions to act inside one. */
export async function frameList(tabId: number): Promise<unknown> {
  // injectImmediately: without it every frame is awaited until document_idle — one stalled ad frame hung the call 30 s (R27)
  const run = chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    injectImmediately: true,
    func: () => {
      let frameTitle: string | undefined;
      try {
        frameTitle = window.frameElement?.getAttribute('title') ?? undefined;
      } catch {
        frameTitle = undefined; // cross-origin parent
      }
      const where = [location.href, self.origin, ...Array.from(location.ancestorOrigins)];
      return { where, title: document.title, name: window.name, frameTitle };
    },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new PageError(
            'COMMAND_TIMEOUT',
            `a frame did not answer within ${FRAME_LIST_TIMEOUT_MS / 1000} s (busy page) — retry, or snapshot the top page`,
          ),
        ),
      FRAME_LIST_TIMEOUT_MS,
    );
  });
  const res = await Promise.race([run, timeout]).finally(() => clearTimeout(timer));
  return res.map((r) => {
    const f = (r.result ?? {}) as { where?: string[]; title?: string; name?: string; frameTitle?: string };
    const blocked = isBlockedFrame(f.where ?? [], blockedDomains());
    // like tab_list: a blocked frame shows only that it exists (A3)
    return {
      frameId: r.frameId,
      ...(blocked
        ? { blocked: true }
        : {
            url: frameUrl(f.where?.[0], r.frameId),
            title: f.title,
            name: f.name || undefined,
            frameTitle: f.frameTitle || undefined,
          }),
    };
  });
}
