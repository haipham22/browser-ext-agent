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
