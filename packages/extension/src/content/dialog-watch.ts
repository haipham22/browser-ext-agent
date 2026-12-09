import type { DialogNotice } from '../shared/types.js';

/**
 * Isolated world side of dialog-main.ts: forward dialog open/close to the SW.
 * sendMessage is posted synchronously, before the native dialog blocks this thread.
 */
export function watchDialogs(): void {
  document.addEventListener(
    'bea-dialog',
    () => {
      const raw = document.documentElement.dataset.beaDialog;
      if (!raw) return;
      try {
        const d = JSON.parse(raw) as Omit<DialogNotice, 'type'>;
        void chrome.runtime.sendMessage({ type: 'dialog_notice', ...d } satisfies DialogNotice).catch(() => {});
      } catch {
        // malformed frame from the page -> ignore
      }
    },
    true,
  );
}
