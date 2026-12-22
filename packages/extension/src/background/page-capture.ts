import { type PageTabChoice } from './background-tabs.js';
import { sendToPage } from './page-messaging.js';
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
  const prepared = (await sendToPage(tabId, { type: 'command', action: 'prepare_screenshot', params: {} })) as
    { result?: { cssWidth?: unknown } } | undefined;
  const cssWidth = typeof prepared?.result?.cssWidth === 'number' ? prepared.result.cssWidth : 0;
  try {
    const raw = choice.background ? await captureBackground(tabId) : await captureVisible(tab.windowId);
    return { dataUrl: await toCssPixels(raw, cssWidth) };
  } finally {
    await sendToPage(tabId, { type: 'command', action: 'finish_screenshot', params: {} });
  }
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
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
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
