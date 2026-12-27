import { type Command, ExtAgentError, secretConfigSchema, wireMessage } from '@haipham22/browser-ext-agent-shared';
import { STORAGE_KEYS } from '../shared/types.js';
import { CancelledError } from './command-queue.js';
import { FOCUS_ACTIONS, routeWithFocus } from './command-routes.js';
import { getActiveTabId } from './page-tabs.js';
import { TAB_CLOSED } from './page-navigation.js';
import { PageError, front, redactSecrets, swState } from './sw-state.js';
import { OFFSCREEN_PATH } from '../../sandbox/messages.js';
import { cleanDeep, maskFieldValues } from './activity-log-secrets.js';
import { maskTypedSecrets, rememberSecretTyped, shownUrl } from './sw-stores.js';

/** Per-command plumbing of the service worker: which lane / tab a command runs on, its follow-up snapshot, its error shape. */

// tab management never runs inside a page — no lane, runs immediately
// handle_dialog must not wait behind the command its dialog will block (R6)
const LANELESS_ACTIONS = new Set([
  'tab_list',
  'tab_new',
  'tab_select',
  'handle_dialog',
  'scenario_save',
  'scenario_list',
  'scenario_get',
  'scenario_delete',
  'run_begin',
  'run_end',
  'run_list',
  // browser_script: its browser.* calls take their own lanes (D76)
  'script_run',
]);

/** Lane = the tab the command will act on, resolved when it arrives. */
export async function laneFor(cmd: Command): Promise<string | null> {
  const p = cmd.params ?? {};
  if (LANELESS_ACTIONS.has(cmd.action)) return null;
  if (cmd.action === 'navigate' && p.tabId == null) return null; // opens a new tab
  if (typeof p.tabId === 'number') return `tab:${p.tabId}`;
  try {
    return `tab:${await getActiveTabId()}`;
  } catch {
    return null; // no active tab — the command itself reports NOT_ACTIVATED
  }
}

/**
 * R37/R46: an input action without a tabId runs on the tab that was active when it ARRIVED (its lane), not
 * whichever is active once its turn comes — a switch in between is refused (TAB_NOT_ACTIVE), never acted on.
 */
export function pinnedTab(cmd: Command, lane: string | null): number | undefined {
  if (!lane || cmd.params?.tabId != null || !FOCUS_ACTIONS.has(cmd.action)) return undefined;
  return Number(lane.slice('tab:'.length));
}

/** An activation this short before the command arrived: the agent decided while the other tab was in front. */
const SWITCH_WINDOW_MS = 50;

/** The user changed tabs just as an input without a tabId came in: nobody can tell which tab it was meant for. */
export function assertFrontSteady(pin: number | undefined, arrivedAt: number): void {
  if (pin === undefined || front.switchedAt < arrivedAt - SWITCH_WINDOW_MS) return;
  throw new PageError(
    'TAB_NOT_ACTIVE',
    'the user switched tabs just as this call arrived — not performed; look at the page again, or pass tabId',
  );
}

/**
 * R60: the snapshot a tool answer carries is taken in the SAME lane turn as its action — asked for afterwards it
 * queued behind every call fired meanwhile, so five parallel clicks all answered when the last one finished.
 * It reads the tab the action opened, else the one it acted on (R37/R51).
 */
export async function withFollowUpSnapshot(
  cmd: Command,
  acted: unknown,
  snap: Record<string, unknown>,
  pin: number | undefined,
  signal: AbortSignal,
): Promise<unknown> {
  if (!isRecord(acted)) return acted;
  const r = acted as { tabId?: unknown; openedTab?: unknown; tabClosed?: unknown };
  const reported = [r.openedTab, r.tabId].find((x): x is number => typeof x === 'number') ?? pin;
  let followUp: unknown;
  let closed = {};
  try {
    const params = { ...snap, tabId: snap.tabId ?? reported, session: cmd.params?.session };
    followUp = await routeWithFocus({ id: `${cmd.id}-snapshot`, action: 'snapshot', params }, signal);
  } catch (e) {
    const error = toCommandError(e);
    followUp = { error: error.message };
    // closed after the wait that follows an input, before this snapshot
    if (error.code === 'TAB_NOT_FOUND' && reported === pin && r.openedTab === undefined) closed = TAB_CLOSED;
  }
  return { ...acted, ...closed, followUpSnapshot: followUp };
}

/** The result names the tab it acted on, so the server snapshots that tab and the agent knows which one it was. */
export function withTabId(result: unknown, tabId: number | undefined): unknown {
  if (tabId === undefined || !isRecord(result) || 'tabId' in result) return result;
  return { ...result, tabId };
}

export async function handleApplyConfig(cmd: Command): Promise<void> {
  // only WsServer itself sends these (ids cfg-/ka-); the server already drops them from
  // tool calls and peers (A2) — this is a second fence, not the only one
  if (!/^(cfg|ka)-/.test(String(cmd.id))) {
    console.warn('[bea] apply_config with a foreign id ignored', cmd.id);
    return;
  }
  const parsed = secretConfigSchema.safeParse(cmd.params?.config);
  if (!parsed.success) return;
  swState.secretConfig = parsed.data;
  await chrome.storage.session.set({ [STORAGE_KEYS.SECRET_CONFIG]: parsed.data });
}

/** Chrome's refusal to attach the debugger to a chrome://, Web Store or other extension's page */
const CANNOT_ACT = /^cannot (access|attach to)/i;

/** A tab closed mid-command fails with whatever Chrome API was running: say what happened instead. */
export async function failureOf(
  cmd: Command,
  e: unknown,
  lane: string | null,
): Promise<{ code: string; message: string }> {
  const error = toCommandError(e);
  if (error.code !== 'COMMAND_TIMEOUT' || !lane) return error;
  const tabId = Number(lane.slice('tab:'.length));
  const open = await chrome.tabs.get(tabId).then(
    () => true,
    () => false,
  );
  if (open) return error;
  const message = `COMMAND_CANCELLED: tab ${tabId} was closed while "${cmd.action}" was running — it may have run`;
  return { code: 'COMMAND_CANCELLED', message };
}

export function toCommandError(e: unknown): { code: string; message: string } {
  let code =
    e instanceof PageError || e instanceof CancelledError || e instanceof ExtAgentError ? e.code : 'COMMAND_TIMEOUT';
  // chrome.tabs.* on a closed/unknown tab: not a timeout (dogfood)
  if (code === 'COMMAND_TIMEOUT' && e instanceof Error && /^No tab with id/i.test(e.message)) code = 'TAB_NOT_FOUND';
  if (code === 'COMMAND_TIMEOUT' && e instanceof Error && /parameter 'tabId'/.test(e.message))
    return {
      code: 'TAB_NOT_FOUND',
      message: 'TAB_NOT_FOUND: tabId is not a valid tab id — browser_tab_list shows them',
    };
  if (code === 'COMMAND_TIMEOUT' && e instanceof Error && CANNOT_ACT.test(e.message))
    return {
      code: 'PAGE_NOT_ACCESSIBLE',
      message: `PAGE_NOT_ACCESSIBLE: ${redactSecrets(e.message)} (not performed)`,
    };
  let message: string;
  if (e instanceof ExtAgentError) message = wireMessage(e);
  else if (e instanceof Error) message = e.message;
  else message = typeof e === 'string' ? e : JSON.stringify(e);
  // errors quote page text (candidate names, options, dialog messages): same redaction as the answer itself
  return { code, message: redactSecrets(message) };
}

// ---- browser_script (D76): agent JS in a sandboxed Worker, hosted by an offscreen document ----
let creatingDoc: Promise<void> | null = null;
export async function openScriptDoc(): Promise<void> {
  // hasDocument() is already true while the document loads and cannot receive messages yet
  if (!creatingDoc && (await chrome.offscreen.hasDocument())) return;
  creatingDoc ??= chrome.offscreen
    .createDocument({
      url: OFFSCREEN_PATH,
      reasons: [chrome.offscreen.Reason.IFRAME_SCRIPTING, chrome.offscreen.Reason.WORKERS],
      justification: "Runs the AI agent's browser_script code in a sandboxed Worker (no extension APIs, no network)",
    })
    .finally(() => (creatingDoc = null));
  await creatingDoc;
}

/** What the side panel stores of a command: no value typed into a secret field, wherever it stands (R52). */
export async function forActivityLog(cmd: Command): Promise<Command> {
  const params = await cleanDeep(maskFieldValues(cmd.action, cmd.params ?? {}), async (s, key) =>
    maskTypedSecrets(key === 'url' ? await shownUrl(s) : s),
  );
  return { ...cmd, params: params as Record<string, unknown> };
}

/** script_run answers ok:true with {ok:false} inside when the SCRIPT failed: row and journal step read as an error (dogfood r2/r4) */
export function outcomeOf(cmd: Command, result: unknown): { ok: true; result: unknown } | { ok: false; error: string } {
  const r = result as { ok?: boolean; error?: string } | undefined;
  if (cmd.action === 'script_run' && r?.ok === false) return { ok: false, error: String(r.error ?? 'script failed') };
  return { ok: true, result };
}

/** An answer can hold what was typed (a field's value read back by a script): the stored row must not. */
export async function outcomeForLog(outcome: ReturnType<typeof outcomeOf>): Promise<ReturnType<typeof outcomeOf>> {
  const shown = await cleanDeep(outcome, async (s, key) => (key === 'dataUrl' ? s : maskTypedSecrets(s)));
  return shown as ReturnType<typeof outcomeOf>;
}

export async function rememberIfSecretTyped(cmd: Command, result: unknown): Promise<void> {
  const sensitive = (result as { sensitive?: boolean } | undefined)?.sensitive === true;
  if (cmd.action === 'type' && sensitive && typeof cmd.params?.text === 'string')
    await rememberSecretTyped(cmd.params.text);
}

export async function getEnabled(): Promise<boolean> {
  // storage.local: enabled choice survives extension reloads (session storage
  // is wiped by a reload and the SW would never reconnect on its own)
  const o = await chrome.storage.local.get(STORAGE_KEYS.ENABLED);
  return o[STORAGE_KEYS.ENABLED] === true;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
