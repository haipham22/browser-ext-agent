import { isBlockedUrl } from '@haipham22/browser-ext-agent-shared';
import { type PageTabChoice } from './background-tabs.js';
import { blockedDomains } from './page-tabs.js';
import { sendToPage } from './page-messaging.js';
import { type CommandResult } from '../shared/types.js';
import { BACKGROUND_CAPTURE_MS, PageError, debuggers, openDialogs } from './sw-state.js';

/** Screenshots: mask sensitive fields first (D8); active tab via captureVisibleTab, background tab over CDP (D46). */

/**
 * Screenshot: content script masks sensitive fields BEFORE the capture (D8),
 * then capture, then unmask. The active tab uses captureVisibleTab (the choice
 * is checked against the active tab, so it captures the right one — D18/D25);
 * an allowed background tab is captured over CDP `Page.captureScreenshot`
 * (captureVisibleTab would return the tab the user is looking at — R5, D46).
 */
export async function screenshot(choice: PageTabChoice): Promise<unknown> {
  const { tabId } = choice;
  const tab = await chrome.tabs.get(tabId);
  const frames = await childFrames(tabId);
  const blocked = (frames ?? []).filter((f) => isBlockedUrl(f.url, blockedDomains())).map((f) => f.id);
  const open = (frames ?? []).map((f) => f.id).filter((id) => !blocked.includes(id));
  try {
    const top = await prepareFrame(tabId, 0);
    await setFramesHidden(tabId, blocked, true);
    const answers = await Promise.all(open.map((id) => within(FRAME_MASK_MS, prepareFrame(tabId, id))));
    // a frame that did not confirm its mask may show a card field: hide the frames altogether
    if (!frames || answers.includes(undefined)) await prepareFrame(tabId, 0, { hideFrames: true });
    const cssWidth = typeof top.cssWidth === 'number' ? top.cssWidth : 0;
    const raw = choice.background ? await captureBackground(tabId) : await captureVisible(tab.windowId);
    return { dataUrl: await toCssPixels(raw, cssWidth) };
  } finally {
    await setFramesHidden(tabId, blocked, false);
    // a frame that went away took its mask with it
    await Promise.all(
      [0, ...open].map((id) =>
        within(FRAME_MASK_MS, sendToPage(tabId, { type: 'command', action: 'finish_screenshot', params: {} }, id)),
      ),
    );
  }
}

/** A busy or loading frame must not hold the screenshot. */
const FRAME_MASK_MS = 3_000;

/** undefined when the work failed or took too long */
async function within<T>(ms: number, work: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ms)));
  return Promise.race([work.catch(() => undefined), late]).finally(() => clearTimeout(timer));
}

/** Hide the secrets of one frame; throws unless the frame confirmed it. */
async function prepareFrame(
  tabId: number,
  frameId: number,
  params: Record<string, unknown> = {},
): Promise<{ cssWidth?: unknown }> {
  const r = (await sendToPage(
    tabId,
    { type: 'command', action: 'prepare_screenshot', params },
    frameId,
  )) as CommandResult;
  if (!r?.ok) throw new PageError(r?.error.code ?? 'COMMAND_TIMEOUT', r?.error.message ?? 'the page did not answer');
  return r.result ?? {};
}

/**
 * R52: a frame is judged by where it IS, not its iframe src — one that redirected onto a blocked domain, or sits
 * blocked inside a srcdoc frame, showed in the PNG. Every frame reports its location; blocked ones hide themselves,
 * the others mask their own secrets (a payment form's card fields sit in a frame). undefined = not known.
 */
async function childFrames(tabId: number): Promise<Array<{ id: number; url: string }> | undefined> {
  const where = await within(
    FRAME_MASK_MS,
    chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      injectImmediately: true,
      func: () => location.href,
    }),
  );
  return where?.filter((r) => r.frameId !== 0).map((r) => ({ id: r.frameId, url: String(r.result) }));
}

async function setFramesHidden(tabId: number, frameIds: number[], hidden: boolean): Promise<void> {
  if (!frameIds.length) return;
  await chrome.scripting
    .executeScript({
      target: { tabId, frameIds },
      func: (hide: boolean) => {
        const s = document.documentElement.style;
        if (hide) s.setProperty('opacity', '0', 'important');
        else s.removeProperty('opacity');
      },
      args: [hidden],
    })
    .catch(() => undefined);
}

/**
 * R54: captures come in DEVICE pixels (2560x1600 for a 1280x800 window on a 2x screen): scaled down to CSS pixels
 * so the image matches the rects snapshot / find report, and costs a quarter of the context. Aspect is kept.
 */
async function toCssPixels(dataUrl: string, cssWidth: number): Promise<string> {
  if (!cssWidth || typeof OffscreenCanvas === 'undefined') return dataUrl;
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const scale = cssWidth / bitmap.width;
  if (scale >= 0.95) return dataUrl;
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCodePoint(...bytes.subarray(i, i + 0x8000));
  return `data:image/png;base64,${btoa(bin)}`;
}

/** Chrome allows two captures per second: wait for the next slot instead of failing. */
async function captureVisible(windowId: number, retries = 3): Promise<string> {
  try {
    return await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
  } catch (e) {
    if (retries === 0 || !/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/.test(e instanceof Error ? e.message : String(e)))
      throw e;
    await new Promise((resolve) => setTimeout(resolve, 600));
    return captureVisible(windowId, retries - 1);
  }
}

/**
 * CDP screenshot of a tab that is not on screen (R5, D46). Bounded: a capture that gets no frame
 * would otherwise hang and hold the tab lane. One retry on a fresh attach — releasing the last hold
 * detaches, which drops the stuck capture.
 */
export async function captureBackground(tabId: number): Promise<string> {
  try {
    return await captureOnce(tabId);
  } catch (e) {
    if (!(e instanceof PageError) || e.code !== 'COMMAND_TIMEOUT') throw e;
    return captureOnce(tabId);
  }
}

export async function captureOnce(tabId: number): Promise<string> {
  const release = await debuggers.acquire(tabId);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const capture = chrome.debugger.sendCommand({ tabId }, 'Page.captureScreenshot', { format: 'png' });
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new PageError(
              'COMMAND_TIMEOUT',
              `background tab ${tabId} rendered no frame in ${BACKGROUND_CAPTURE_MS}ms — tab_select it, then screenshot`,
            ),
          ),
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
