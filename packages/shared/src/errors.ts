/**
 * Centralized error codes — every layer uses this table (CONVENTIONS §5).
 * Clients (extension / agent) map code -> message; do not invent new codes.
 */
export const ERROR_CODES = {
  EXTENSION_NOT_ENABLED:
    'extension is turned off — click the extension icon and switch on "Agent may drive this browser"',
  EXTENSION_NOT_CONNECTED:
    'extension is not connected to the server — in the extension popup, switch on "Agent may drive this browser" and check the server URL',
  NOT_ACTIVATED: 'extension is enabled but has no active browser session',
  COMMAND_TIMEOUT: 'command timed out on the browser side',
  EXTENSION_OUTDATED:
    'the loaded extension and this server are not compatible — the message says which side to update (or rebuild + reload the extension in chrome://extensions)',
  WAIT_TIMEOUT: 'the awaited condition was not reached in time — snapshot the page before waiting again',
  COMMAND_CANCELLED:
    'command was cancelled (server timeout or agent abort) — input already dispatched is NOT undone; inspect the page before repeating it',
  TAB_NOT_FOUND: 'that tab does not exist (closed, or a wrong tabId)',
  TAB_NOT_ACTIVE:
    'command targets a non-active tab — run tab_select first (or the user turns on "Also act in background tabs" in the extension popup)',
  REF_STALE: 'element ref is stale (the page changed or the element was removed) — take a new snapshot',
  ELEMENT_NOT_FOUND:
    'element not found for the given ref/target — an unknown/stale ref needs a new snapshot; for a target, browser_find (exact:false) lists close matches and browser_snapshot scope:"full" shows off-screen ones',
  AMBIGUOUS_TARGET:
    'target matches more than one element — narrow it (role + name, exact) or use one of the listed refs',
  ELEMENT_NOT_VISIBLE: 'element is not visible (zero size, hidden or display:none) — not performed, safe to retry',
  ELEMENT_DISABLED: 'element is disabled or read-only — not performed, safe to retry once it is enabled',
  ELEMENT_OBSCURED:
    'another element covers the target at its click point (overlay/modal/banner) — not performed, safe to retry after dismissing it',
  STATE_VERIFY_FAILED:
    'the control was changed but does not hold the requested state afterwards (page reverted it) — inspect before retrying',
  DIALOG_OPEN:
    'a JS dialog (alert/confirm/prompt) is open and blocks the page — it opened before browser_handle_dialog was armed, so the user must answer it in the browser; next time arm browser_handle_dialog before the action',
  PAGE_NOT_ACCESSIBLE:
    'the extension cannot read or act on this page (about:, chrome://, data:, the Web Store, other extensions) — not performed; navigate to an http(s) page first',
  TAB_OWNED:
    'another agent session is driving this tab — not performed; it stays theirs until that session ends, so (with background tabs on) use your own tab; reading it (snapshot / find) still works',
  DEBUGGER_DISMISSED:
    'the user closed the "is being debugged" banner on this tab — trusted input, eval and armed dialogs stay off there until they switch the extension off and on; ask the user, do not work around it',
  FRAME_NOT_FOUND: 'no frame with that frameId in the tab (it navigated or was removed) — call browser_frames again',
  TYPE_VERIFY_FAILED:
    'text was typed but the field holds a different value afterwards (page rejected/reverted it) — inspect before retrying',
  SCENARIO_NOT_FOUND: 'no saved scenario with that name — browser_scenario_list shows the saved ones',
  SCENARIO_EXISTS:
    'a scenario with that name is already saved — pick another name or pass overwrite:true (after asking the user)',
  RUN_INTERRUPTED:
    'this scenario run was already marked interrupted (connection lost / extension restarted) — its remaining steps are not executed; inspect the page and browser_scenario_runs before running again',
  SCENARIO_SECRET_VALUE:
    "a value that is, or may be, a secret would be stored in clear — make that step's text a {{param}} placeholder",
  DOMAIN_BLOCKED:
    'the user blocked this domain in the secret config — do not work around it; ask them if the task needs it',
  INVALID_URL: 'url must be http(s)',
  NAVIGATION_FAILED:
    "the page did not load: the tab shows the browser's own error page (server down, wrong host or port, no network) — check the URL, then navigate again",
  INVALID_PARAMS: 'the call was refused before anything ran — the message says what to change',
  SECRET_MASKED: 'field value is masked — reading is not allowed',
  EVAL_FAILED: 'page evaluation failed — see the message for the JS error',
  ATTACH_REFUSED:
    "file not attached: not in this session's staging inbox, not a regular file, missing, or over the size limits — the message says which",
  CDP_NOT_AVAILABLE:
    'Playwright bridge cannot reach Chrome DevTools — start Chrome with --remote-debugging-port=9222 or set CDP_URL',
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

/** Wire form used by the extension ("CODE: detail") — the server adds the human text once. */
export function wireMessage(e: ExtAgentError): string {
  return e.detail ? `${e.code}: ${e.detail}` : e.code;
}

function withCode(code: string, detail: string | undefined): string {
  if (!detail) return code;
  return detail.startsWith(`${code}:`) ? detail : `${code}: ${detail}`;
}

export class ExtAgentError extends Error {
  constructor(
    public readonly code: ErrorCode,
    public readonly detail?: string,
  ) {
    // the code is always in the text (R30): server-side refusals used to show none, page ones "CODE: …"
    super(`${ERROR_CODES[code]} (${withCode(code, detail)})`);
    this.name = 'ExtAgentError';
  }
}
