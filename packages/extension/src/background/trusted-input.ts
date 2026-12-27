import { ExtAgentError, parseKeyCombo, wireMessage } from '@haipham22/browser-ext-agent-shared';
import { type CommandResult } from '../shared/types.js';
import { pageCommand, sendToPage, withHandledDialog } from './page-messaging.js';
import { withInputOutcome } from './page-navigation.js';
import { getPageTabId } from './page-tabs.js';
import { CDP_EVALUATE, CDP_KEY, CDP_MOUSE, PageError, debuggers, openDialogs } from './sw-state.js';

/** Trusted (isTrusted) input and eval over chrome.debugger: key press, eval_js, trusted click, trusted scroll. */

/**
 * Trusted key press via chrome.debugger (R6): optional focus first (ref/target,
 * frame-aware), then keyDown/keyUp with modifiers. Waits for a navigation the
 * key started (Enter submitting a form), like click/type (D17).
 */
export async function press(cmdId: string, p: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
  const tabId = await getPageTabId(p);
  let k: ReturnType<typeof parseKeyCombo>;
  try {
    k = parseKeyCombo(typeof p.key === 'string' ? p.key : '');
  } catch (e) {
    throw e instanceof ExtAgentError ? new PageError(e.code, wireMessage(e)) : e;
  }
  let focused: unknown;
  if (p.ref != null || p.target != null) {
    focused = ((await pageCommand(cmdId, 'focus', p, signal)) as { focused?: string })?.focused;
  }
  const started = Date.now();
  const result = await withInputOutcome(tabId, signal, async () => {
    await sendKey(tabId, k, signal);
    return { pressed: String(p.key), ...(focused ? { focused } : {}) };
  });
  return withHandledDialog(tabId, started, result);
}

async function sendKey(tabId: number, k: ReturnType<typeof parseKeyCombo>, signal: AbortSignal): Promise<void> {
  const release = await debuggers.acquire(tabId);
  try {
    if (signal.aborted) throw new PageError('COMMAND_CANCELLED', 'cancelled before the key was sent (not performed)');
    const base = {
      modifiers: k.modifiers,
      key: k.key,
      code: k.code,
      windowsVirtualKeyCode: k.keyCode,
      nativeVirtualKeyCode: k.keyCode,
    };
    const send = (params: Record<string, unknown>): Promise<unknown> =>
      openDialogs.race(tabId, () => chrome.debugger.sendCommand({ tabId }, CDP_KEY, { ...base, ...params }));
    await send(k.text ? { type: 'keyDown', text: k.text, unmodifiedText: k.text } : { type: 'rawKeyDown' });
    await send({ type: 'keyUp' });
  } finally {
    release();
  }
}

/**
 * Trusted click via chrome.debugger Input (isTrusted=true) — anti-bot sites
 * (Shopee variations, captcha-protected flows) ignore synthetic .click()
 * from content scripts. Gets coordinates from content script then dispatches.
 */
export async function trustedClick(
  p: { ref?: unknown; target?: unknown; tabId?: unknown },
  signal: AbortSignal,
): Promise<unknown> {
  const tabId = await getPageTabId(p);
  const started = Date.now();
  // like an untrusted click: the next command must not reach the page this click is leaving
  const result = await withInputOutcome(tabId, signal, () => clickAtElement(tabId, p, signal));
  return withHandledDialog(tabId, started, result);
}

/** R49: replaced in the ms between the check and the press — it may have landed on the new page; no release */
const replacedMidClick = (): PageError =>
  new PageError(
    'COMMAND_CANCELLED',
    'the page was replaced while the click was being dispatched — the press may have reached the new page; inspect it before repeating',
  );

/** The address a tab shows or is already leaving for. */
async function addressOf(tabId: number): Promise<string | undefined> {
  const tab = await chrome.tabs.get(tabId);
  return tab.pendingUrl || tab.url;
}

async function clickAtElement(
  tabId: number,
  p: { ref?: unknown; target?: unknown },
  signal: AbortSignal,
): Promise<object> {
  const target = { tabId };
  // attach FIRST: the debugging banner shifts the page — coords measured
  // before attach would be stale by the time the click lands
  const release = await debuggers.acquire(tabId);
  let clickedRef: string;
  try {
    const address = await addressOf(tabId);
    const reply = (await sendToPage(tabId, {
      type: 'command',
      action: 'click_coords',
      params: { ref: p.ref, target: p.target },
    })) as CommandResult;
    if (!reply.ok) throw new PageError(reply.error.code, reply.error.message);
    const coords = reply.result as { x: number; y: number; ref: string; tag?: string; touch?: boolean };
    clickedRef = coords.ref;
    // last point where nothing was dispatched yet — cancelled here = not performed
    if (signal.aborted) throw new PageError('COMMAND_CANCELLED', 'cancelled before the click was dispatched');
    // the coordinates belong to the page they were measured on
    if ((await addressOf(tabId)) !== address)
      throw new PageError('COMMAND_CANCELLED', 'the page was replaced before the click (not performed)');
    if (coords.touch) {
      // a tap: Chrome turns it into the touch, pointer and mouse events (and the click) a finger makes
      await chrome.debugger.sendCommand(target, 'Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: coords.x, y: coords.y }],
      });
      if ((await addressOf(tabId)) !== address) throw replacedMidClick();
      await openDialogs.race(tabId, () =>
        chrome.debugger.sendCommand(target, 'Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }),
      );
    } else {
      await chrome.debugger.sendCommand(target, CDP_MOUSE, {
        type: 'mouseMoved',
        x: coords.x,
        y: coords.y,
      });
      await chrome.debugger.sendCommand(target, CDP_MOUSE, {
        type: 'mousePressed',
        x: coords.x,
        y: coords.y,
        button: 'left',
        clickCount: 1,
      });
      // R49: replaced in the ms between the check and the press — it may have landed on the new page; no release
      if ((await addressOf(tabId)) !== address) throw replacedMidClick();
      // the release runs the page's click handler — an unarmed dialog blocks it
      await openDialogs.race(tabId, () =>
        chrome.debugger.sendCommand(target, CDP_MOUSE, {
          type: 'mouseReleased',
          x: coords.x,
          y: coords.y,
          button: 'left',
          clickCount: 1,
        }),
      );
    }
  } finally {
    release();
  }
  return { clicked: clickedRef, trusted: true, tag: 'coords-post-attach' };
}

/** PageDown/PageUp key events — some feeds respond to keys but not wheels */
async function pressPageKeys(target: chrome.debugger.Debuggee, up: boolean, amount: number): Promise<void> {
  const key = up ? 'PageUp' : 'PageDown';
  const vk = up ? 33 : 34;
  const event = { windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, key, code: key };
  const presses = Math.max(1, Math.round(amount / 600));
  for (let i = 0; i < presses; i++) {
    await chrome.debugger.sendCommand(target, CDP_KEY, { type: 'rawKeyDown', ...event });
    await chrome.debugger.sendCommand(target, CDP_KEY, { type: 'keyUp', ...event });
  }
}

/** One wheel event at the centre of the viewport. */
async function turnWheel(target: chrome.debugger.Debuggee, deltaX: number, deltaY: number): Promise<void> {
  const dims = (await chrome.debugger.sendCommand(target, CDP_EVALUATE, {
    expression: 'JSON.stringify({w: innerWidth, h: innerHeight})',
    returnByValue: true,
  })) as { result?: { value?: string } };
  const { w = 800, h = 600 } = JSON.parse(dims.result?.value ?? '{}') as { w?: number; h?: number };
  await chrome.debugger.sendCommand(target, CDP_MOUSE, {
    type: 'mouseWheel',
    x: Math.round(w / 2),
    y: Math.round(h / 2),
    deltaX,
    deltaY,
  });
}

async function readScroll(target: chrome.debugger.Debuggee, axis: 'scrollX' | 'scrollY'): Promise<number> {
  const reply = (await chrome.debugger.sendCommand(target, CDP_EVALUATE, {
    expression: `String(${axis})`,
    returnByValue: true,
  })) as { result?: { value?: string } };
  return Number(reply.result?.value ?? 0);
}

/**
 * Scroll via chrome.debugger wheel event — trusted input (isTrusted
 * true), unlike scrollBy from content script: lazy-feed sites (Facebook)
 * only hydrate when they see real user input.
 */
export async function trustedScroll(
  tabId: number,
  direction: string,
  amount?: number,
  method?: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const target = { tabId };
  const release = await debuggers.acquire(tabId);
  try {
    if (signal?.aborted) throw new PageError('COMMAND_CANCELLED', 'cancelled before scrolling');
    const sideways = direction === 'left' || direction === 'right';
    const axis = sideways ? 'scrollX' : 'scrollY';
    const distance = amount ?? 600;
    const before = await readScroll(target, axis);
    if (method === 'key') {
      await pressPageKeys(target, direction === 'up', distance);
    } else {
      const delta = direction === 'up' || direction === 'left' ? -distance : distance;
      await turnWheel(target, sideways ? delta : 0, sideways ? 0 : delta);
    }
    await new Promise((r) => setTimeout(r, 150));
    let after = await readScroll(target, axis);
    // a key scrolls smoothly: read until the page stands still
    for (let last = NaN, i = 0; method === 'key' && after !== last && i < 20; i++) {
      last = after;
      await new Promise((r) => setTimeout(r, 60));
      after = await readScroll(target, axis);
    }
    const moved = after !== before;
    const note =
      'the page did not move; a scrollable area at the centre of the viewport may have — pass its ref or target to scroll it on purpose';
    return { [axis]: after, before, moved, method: method ?? 'wheel', ...(moved || method === 'key' ? {} : { note }) };
  } finally {
    release();
  }
}
