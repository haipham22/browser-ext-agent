/**
 * MAIN world (ROADMAP R6): announce alert/confirm/prompt BEFORE the native
 * dialog blocks the page, so the SW can fail the pending command with
 * DIALOG_OPEN at once instead of a 30s timeout. A debugger attached after the
 * dialog opened cannot answer it (verified), so this only reports — answering
 * needs browser_handle_dialog armed beforehand (CDP, handled in the SW).
 * Channel: dataset + plain Event, same as console-main.ts.
 */
type Kind = 'alert' | 'confirm' | 'prompt';

const announce = (phase: 'open' | 'closed', kind: Kind, message: unknown): void => {
  const text =
    typeof message === 'string' || typeof message === 'number' || typeof message === 'boolean' ? String(message) : '';
  document.documentElement.dataset.beaDialog = JSON.stringify({ phase, kind, message: text.slice(0, 4000) });
  document.dispatchEvent(new Event('bea-dialog'));
};

const wrapDialog = <K extends Kind>(kind: K): void => {
  const original = window[kind] as (...a: unknown[]) => unknown;
  // keep the native name/length so the page cannot tell much difference
  const wrapped = function (this: unknown, ...args: unknown[]): unknown {
    announce('open', kind, args[0]);
    try {
      return original.apply(this === undefined ? window : this, args);
    } finally {
      announce('closed', kind, args[0]);
    }
  };
  Object.defineProperty(wrapped, 'name', { value: kind });
  (window as unknown as Record<string, unknown>)[kind] = wrapped;
};
wrapDialog('alert');
wrapDialog('confirm');
wrapDialog('prompt');

export {}; // module scope: keeps these names out of console-main.ts's global scope
