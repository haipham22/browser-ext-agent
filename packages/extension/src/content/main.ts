import { STORAGE_KEYS, commandConfig, type PageCommand, type PageCancel } from '../shared/types.js';
import { startCapture, stopCapture } from './console-capture.js';
import { watchDialogs } from './dialog-watch.js';
import { runPageCommand } from './page-command.js';

/**
 * Content script: runs one command from the SW inside the page, returns a CommandResult.
 * The secret config rides on every command (D49): no window before it is loaded, and
 * content scripts no longer need storage.session (it stays TRUSTED_CONTEXTS).
 */

// running commands by server id — a PageCancel aborts their waits (R4)
const running = new Map<string, AbortController>();

chrome.runtime.onMessage.addListener((msg: PageCommand | PageCancel, _sender, sendResponse) => {
  if (msg?.type === 'cancel') {
    running.get(msg.cmdId)?.abort();
    return false;
  }
  if (msg?.type !== 'command') return false;
  const controller = new AbortController();
  if (msg.cmdId) running.set(msg.cmdId, controller);
  void (async () => {
    try {
      sendResponse(await runPageCommand(msg.action, msg.params ?? {}, controller.signal, commandConfig(msg)));
    } finally {
      if (msg.cmdId) running.delete(msg.cmdId);
    }
  })();
  return true; // keep message channel open for async sendResponse
});

watchDialogs();

// enabled flag lives in storage.local (survives extension reloads)
chrome.storage.local.onChanged.addListener((changes) => {
  const en = changes[STORAGE_KEYS.ENABLED];
  if (en) {
    if (en.newValue === true) startCapture();
    else stopCapture();
  }
});

// extension already enabled before this page loaded -> capture right away
chrome.storage.local.get(STORAGE_KEYS.ENABLED, (o) => {
  if (o[STORAGE_KEYS.ENABLED] === true) startCapture();
});
