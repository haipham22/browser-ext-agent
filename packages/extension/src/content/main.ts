import { STORAGE_KEYS, commandConfig, type PageCommand, type PageCancel } from '../shared/types.js';
import { startCapture, stopCapture } from './console-capture.js';
import { watchDialogs } from './dialog-watch.js';
import { runPageCommand } from './page-command.js';
import { watchPasswordFields } from './password-watch.js';

/**
 * Content script: runs one command from the SW inside the page, returns a CommandResult.
 * The secret config rides on every command (D49): no window before it is loaded, and
 * content scripts no longer need storage.session (it stays TRUSTED_CONTEXTS).
 */
function start(): void {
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
  watchPasswordFields();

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
}

// injected by the SW while the manifest's own copy was still waiting for document_idle: two listeners ran every
// command twice, and the second screenshot mask saved the first one's styles as the page's own
const g = globalThis as { __beaContent?: boolean };
if (!g.__beaContent) {
  g.__beaContent = true;
  start();
}
