import type { DialogNotice } from '../shared/types.js';

const g = globalThis as { __beaDialogs?: boolean };

/** sendMessage is posted synchronously, before the native dialog blocks this thread. */
const notify = (d: Omit<DialogNotice, 'type'>): void =>
  void chrome.runtime.sendMessage({ type: 'dialog_notice', ...d } satisfies DialogNotice).catch(() => {});

/**
 * Isolated world side of dialog-main.ts: forward dialog open/close to the SW. Started at document_start by
 * capture-early.js (an alert while the page loads) or by content.js: two bundles in one world, so once per frame.
 */
export function watchDialogs(): void {
  if (g.__beaDialogs) return;
  g.__beaDialogs = true;
  document.addEventListener(
    'bea-dialog',
    () => {
      const raw = document.documentElement.dataset.beaDialog;
      if (!raw) return;
      try {
        notify(JSON.parse(raw) as Omit<DialogNotice, 'type'>);
      } catch {
        // malformed frame from the page -> ignore
      }
    },
    true,
  );
  // The page's own handlers run after this one, so whether Chrome will ask is not known yet: the SW checks whether
  // the page stops answering. Chrome never asks on a page nobody has touched.
  window.addEventListener('beforeunload', () => {
    if (navigator.userActivation?.hasBeenActive !== false) notify({ phase: 'open', kind: 'beforeunload', message: '' });
  });
}
