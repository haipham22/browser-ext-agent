import { type DialogNotice } from '../shared/types.js';
import { OFFSCREEN_PATH, type ScriptEvent } from '../../sandbox/messages.js';
import { dialogs, openDialogs } from './sw-state.js';
import { scenarios } from './sw-stores.js';

export interface UiMessageHandlers {
  onScriptEvent(scriptId: string, msg: unknown): void;
  onToggle(): void;
  onEndpointChanged(): void;
  clearActivity(): void;
}

/** the notice passes through the page: anything else in `kind` would be its own text in an error */
const DIALOG_KINDS: ReadonlySet<string> = new Set(['alert', 'confirm', 'prompt', 'beforeunload']);

/** Messages from the popup, the side panel, content scripts (dialog notices) and the script offscreen document. */
export function listenUiMessages(h: UiMessageHandlers): void {
  chrome.runtime.onMessage.addListener((msg: { type?: string }, sender, sendResponse) => {
    if (msg?.type === 'script_event') {
      // only our own offscreen document relays a script's Worker (D76)
      if (sender.url === chrome.runtime.getURL(OFFSCREEN_PATH)) {
        const e = msg as ScriptEvent;
        h.onScriptEvent(String(e.scriptId), e.msg);
      }
      return false;
    }
    if (msg?.type === 'popup_enabled_changed') h.onToggle();
    if (msg?.type === 'popup_endpoint_changed') h.onEndpointChanged();
    if (msg?.type === 'activity_clear') h.clearActivity();
    if (msg?.type === 'dialog_notice' && sender.tab?.id != null) {
      const n = msg as DialogNotice;
      // an armed tab is answered over CDP — only unarmed dialogs block commands
      if (n.phase === 'closed') openDialogs.closed(sender.tab.id);
      else if (!dialogs.isArmed(sender.tab.id))
        openDialogs.opened(sender.tab.id, {
          kind: DIALOG_KINDS.has(n.kind) ? n.kind : 'dialog',
          message: String(n.message),
          frameId: sender.frameId,
        });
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
}
