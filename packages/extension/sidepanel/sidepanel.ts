import type { SavedScenario } from '@haipham22/browser-ext-agent-shared';

import { STORAGE_KEYS, type ActivityEntry } from '../src/shared/types.js';

/**
 * Side panel: live view of every command the agent sent (D32). Reads the
 * ring buffer the SW keeps in storage.session; DOM built with textContent
 * only — params/results can carry page text, never inject it as HTML.
 */

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const list = byId<HTMLUListElement>('list');
const filter = byId<HTMLInputElement>('filter');
const expanded = new Set<string>();
let entries: ActivityEntry[] = [];

/** The log shows what the agent called (R31): wire actions are named after their MCP tool. */
const TOOL_NAME: Record<string, string> = {
  eval_js: 'browser_eval',
  frame_list: 'browser_frames',
  scenario_get: 'browser_scenario_run',
  script_run: 'browser_script',
  run_begin: 'run start',
  run_end: 'run end',
  run_list: 'browser_scenario_runs',
};
const toolName = (action: string): string => TOOL_NAME[action] ?? `browser_${action}`;

const STATUS_ICON: Record<ActivityEntry['status'], string> = { running: '⏳', ok: '✓', error: '✗', info: '' };

function hhmmss(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour12: false });
}

function el(tag: string, cls?: string, text?: string): HTMLElement {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function matches(e: ActivityEntry, q: string): boolean {
  if (!q) return true;
  return `${e.action} ${toolName(e.action)} ${e.session ? `agent ${e.session}` : ''} ${e.target} ${e.error ?? ''}`
    .toLowerCase()
    .includes(q);
}

function renderEntry(e: ActivityEntry): HTMLElement {
  if (e.kind === 'connection') return el('li', 'conn', `${hhmmss(e.ts)} · ${e.target}`);
  const li = el('li', `cmd ${e.status}`);
  const row = el('div', 'row');
  row.append(
    el('span', 'time', hhmmss(e.ts)),
    el('span', 'st', STATUS_ICON[e.status]),
    el('span', 'action', toolName(e.action)),
    ...(e.session ? [el('span', 'session', `agent ${e.session}`)] : []),
    el('span', 'target', e.target),
    el('span', 'ms', e.ms != null ? `${e.ms} ms` : ''),
  );
  li.append(row);
  li.title = e.target;
  li.dataset.id = e.id;
  li.tabIndex = 0;
  li.setAttribute('role', 'button');
  li.setAttribute('aria-expanded', String(expanded.has(e.id)));
  if (expanded.has(e.id)) {
    if (e.params && Object.keys(e.params).length) li.append(el('pre', '', JSON.stringify(e.params, null, 2)));
    if (e.summary) li.append(el('pre', '', e.summary));
    if (e.error) li.append(el('pre', 'err', e.error));
  }
  const toggle = (): void => {
    if (expanded.has(e.id)) expanded.delete(e.id);
    else expanded.add(e.id);
    render();
  };
  li.addEventListener('click', toggle);
  li.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    ev.preventDefault();
    toggle();
  });
  return li;
}

let stale = false;
const selecting = (): boolean => {
  const s = document.getSelection();
  return !!s && !s.isCollapsed && list.contains(s.anchorNode);
};

const rowOf = (id: string | undefined): HTMLElement | null =>
  id ? list.querySelector<HTMLElement>(`li[data-id="${CSS.escape(id)}"]`) : null;

/** New rows arrive on top while the user reads: keep keyboard focus, and the row being read where it is. */
function keepPlace(rebuild: () => void): void {
  const focused = document.activeElement?.closest<HTMLElement>('#list li')?.dataset.id;
  let anchor = focused && expanded.has(focused) ? focused : undefined;
  if (!anchor && window.scrollY > 0) {
    const top = document.querySelector('header')!.getBoundingClientRect().bottom;
    anchor = [...list.querySelectorAll<HTMLElement>('li[data-id]')].find(
      (li) => li.getBoundingClientRect().bottom > top,
    )?.dataset.id;
  }
  const before = rowOf(anchor)?.getBoundingClientRect().top;
  rebuild();
  rowOf(focused)?.focus({ preventScroll: true });
  const after = rowOf(anchor)?.getBoundingClientRect().top;
  if (before !== undefined && after !== undefined) window.scrollBy(0, after - before);
}

function render(): void {
  const q = filter.value.trim().toLowerCase();
  const shown = entries.filter((e) => matches(e, q)).reverse(); // newest first
  keepPlace(() => list.replaceChildren(...shown.map(renderEntry)));
  const cmds = entries.filter((e) => e.kind === 'command').length;
  const shownCmds = shown.filter((e) => e.kind === 'command').length;
  const count = q ? `(${shownCmds} of ${cmds})` : `(${cmds})`;
  byId('count').textContent = cmds ? count : '';
  byId<HTMLButtonElement>('clear').disabled = entries.length === 0;
  const emptyEl = byId('empty');
  emptyEl.textContent = q && entries.length > 0 ? 'No matching entries.' : 'No agent commands yet.';
  // connection rows alone are not agent activity: keep the empty hint visible
  emptyEl.style.display = shown.some((e) => e.kind === 'command') ? 'none' : '';
}

/** Saved scenarios (R8, D42): read from storage.local; delete goes through the SW store. */
function renderScenarios(all: Record<string, SavedScenario> | undefined): void {
  const items = Object.values(all ?? {}).sort((a, b) => a.name.localeCompare(b.name));
  byId('scen-count').textContent = items.length ? `(${items.length})` : '';
  byId('scen-empty').style.display = items.length ? 'none' : '';
  byId<HTMLUListElement>('scen-list').replaceChildren(
    ...items.map((s) => {
      const li = el('li', 'scen');
      const params = Object.keys(s.params);
      const del = el('button', '', 'Delete');
      del.title = `Delete scenario "${s.name}"`;
      del.setAttribute('aria-label', del.title);
      del.addEventListener('click', () => {
        if (!confirm(`Delete saved scenario "${s.name}"?`)) return;
        void chrome.runtime.sendMessage({ type: 'scenario_delete', name: s.name });
        document.querySelector<HTMLElement>('#scenarios summary')?.focus(); // this button is about to go
      });
      const head = el('div', 'scen-head');
      head.append(el('span', 'name', s.name), del);
      const paramPart = params.length ? ` · ${params.join(', ')}` : '';
      li.append(head);
      if (s.description) li.append(el('span', 'desc', s.description));
      li.append(el('span', 'meta', `${s.steps.length} ${s.steps.length === 1 ? 'step' : 'steps'}${paramPart}`));
      li.title = s.description;
      return li;
    }),
  );
}

function describeConnection(
  enabled: boolean,
  status: unknown,
  issue: unknown,
): { state: 'on' | 'off' | 'wait' | 'err'; text: string } {
  if (!enabled) return { state: 'off', text: 'Switched off in the popup: the agent cannot act.' };
  switch (status) {
    case 'connected':
      return { state: 'on', text: '' };
    case 'unauthorized':
      return { state: 'err', text: 'The server rejected the token. Update it in the popup.' };
    case 'replaced':
      return { state: 'err', text: 'Replaced by another client. Toggle off/on in the popup to take over.' };
    case 'outdated':
      return {
        state: 'err',
        text: `The agent's calls fail: ${typeof issue === 'string' ? issue : 'extension and server versions differ'}`,
      };
    default:
      return { state: 'wait', text: 'Waiting for the server. Check that it runs and the URL in the popup.' };
  }
}

async function renderStatus(): Promise<void> {
  const [s, l] = await Promise.all([
    chrome.storage.session.get([STORAGE_KEYS.CONN_STATUS, STORAGE_KEYS.COMPAT_ISSUE]),
    chrome.storage.local.get(STORAGE_KEYS.ENABLED),
  ]);
  const { state, text } = describeConnection(
    l[STORAGE_KEYS.ENABLED] === true,
    s[STORAGE_KEYS.CONN_STATUS],
    s[STORAGE_KEYS.COMPAT_ISSUE],
  );
  byId('dot').className = `dot ${state}`;
  const line = byId('conn');
  line.dataset.state = state;
  line.textContent = text;
  line.hidden = !text;
}

async function init(): Promise<void> {
  const s = await chrome.storage.session.get(STORAGE_KEYS.ACTIVITY_LOG);
  entries = (s[STORAGE_KEYS.ACTIVITY_LOG] as ActivityEntry[] | undefined) ?? [];
  await renderStatus();
  render();
  chrome.storage.session.onChanged.addListener((changes) => {
    const log = changes[STORAGE_KEYS.ACTIVITY_LOG];
    if (log) {
      entries = (log.newValue as ActivityEntry[] | undefined) ?? [];
      // rebuilding the rows would drop the text the user is selecting to copy
      if (selecting()) stale = true;
      else render();
    }
    if (changes[STORAGE_KEYS.CONN_STATUS] || changes[STORAGE_KEYS.COMPAT_ISSUE]) void renderStatus();
  });
  const saved = await chrome.storage.local.get(STORAGE_KEYS.SCENARIOS);
  renderScenarios(saved[STORAGE_KEYS.SCENARIOS] as Record<string, SavedScenario> | undefined);
  chrome.storage.local.onChanged.addListener((changes) => {
    const sc = changes[STORAGE_KEYS.SCENARIOS];
    if (sc) renderScenarios(sc.newValue as Record<string, SavedScenario> | undefined);
    if (changes[STORAGE_KEYS.ENABLED]) void renderStatus();
  });
  document.addEventListener('selectionchange', () => {
    if (!stale || selecting()) return;
    stale = false;
    render();
  });
  filter.addEventListener('input', render);
  // the SW owns the buffer: ask it to clear so its in-memory copy matches
  byId('clear').addEventListener('click', () => {
    void chrome.runtime.sendMessage({ type: 'activity_clear' });
    filter.focus(); // the button is about to be disabled
  });
}

await init();
