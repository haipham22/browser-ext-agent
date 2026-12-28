import { ExtAgentError } from '@haipham22/browser-ext-agent-shared';

/**
 * Tab ownership per MCP session (ROADMAP R19, D70): the first page action of a
 * session claims the tab; another session's page actions on it are refused
 * (reads stay open). The claim lasts as long as the session: it is released by the
 * server's session_end frame, by closing the tab, or when the server connection drops
 * (a restarted server has no sessions left). It used to expire after 60 s without an
 * action, which handed a waiting agent's half-filled form to another one.
 * In memory only: an SW restart drops every claim (fail open, like D35's queue).
 */

/** Focusing another tab is refused only while the front tab's session acted this recently. */
export const FOCUS_IDLE_MS = 60_000;
/** R50: opening a tab is refused only while another session acted on the front tab this recently — a restarted agent (a new session) is not locked out of navigate for a minute */
export const FOCUS_GUARD_MS = 15_000;

/** Commands that change a page or a tab — the ones a claim protects. */
export const OWNED_ACTIONS: ReadonlySet<string> = new Set([
  'navigate',
  'click',
  'type',
  'press',
  'select_option',
  'set_checked',
  'scroll',
  'attach_files',
  'eval_js',
  'handle_dialog',
  'tab_close',
  // focusing another session's tab moves the user's view and turns its commands into TAB_NOT_ACTIVE (dogfood)
  'tab_select',
]);

export interface TabOwners {
  /** claim tabId for session, or throw TAB_OWNED when another live session holds it */
  claim(tabId: number, session: string): void;
  owns(tabId: number, session: string): boolean;
  /** another session acted on tabId within ms */
  busyFor(tabId: number, session: string, ms: number): boolean;
  release(session: string): number;
  releaseAll(): void;
  forget(tabId: number): void;
}

export const tabOwned = (tabId: number, idleS: number): ExtAgentError =>
  new ExtAgentError(
    'TAB_OWNED',
    `tab ${tabId} is driven by another agent session (last action ${idleS}s ago) — not performed; it frees when that session ends, its server restarts or the tab is closed; with background tabs on in the extension popup you can open your own tab (browser_tab_new) and pass its tabId`,
  );

export function createTabOwners(now: () => number = Date.now): TabOwners {
  const owners = new Map<number, { session: string; at: number }>();
  // a command still running when its session ended must not claim the tab again: nobody would release it
  const ended = new Set<string>();
  return {
    owns: (tabId, session) => owners.get(tabId)?.session === session,
    busyFor(tabId, session, ms) {
      const o = owners.get(tabId);
      return !!o && o.session !== session && now() - o.at < ms;
    },
    claim(tabId, session) {
      const o = owners.get(tabId);
      if (o && o.session !== session) throw tabOwned(tabId, Math.round((now() - o.at) / 1000));
      if (!ended.has(session)) owners.set(tabId, { session, at: now() });
    },
    release(session) {
      ended.add(session);
      let n = 0;
      for (const [tabId, o] of owners) if (o.session === session && owners.delete(tabId)) n++;
      return n;
    },
    releaseAll() {
      owners.clear();
      ended.clear();
    },
    forget(tabId) {
      owners.delete(tabId);
    },
  };
}
