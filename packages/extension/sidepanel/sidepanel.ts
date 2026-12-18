import type { SavedScenario } from '@haipham22/browser-ext-agent-shared';

import { STORAGE_KEYS, type ActivityEntry } from '../src/shared/types.js';

/**
 * Side panel: live view of every command the agent sent (D32). Reads the
 * ring buffer the SW keeps in storage.session; DOM built with textContent
 * only — params/results can carry page text, never inject it as HTML.
 */

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const list = $<HTMLUListElement>('list');
const filter = $<HTMLInputElement>('filter');
const expanded = new Set<string>();
let entries: ActivityEntry[] = [];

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
  return `${e.action} ${e.target} ${e.error ?? ''}`.toLowerCase().includes(q);
}

function renderEntry(e: ActivityEntry): HTMLElement {
  if (e.kind === 'connection') return el('li', 'conn', `${hhmmss(e.ts)} — ${e.target}`);
  const li = el('li', `cmd ${e.status}`);
  const row = el('div', 'row');
  row.append(
    el('span', 'time', hhmmss(e.ts)),
    el('span', 'st', STATUS_ICON[e.status]),
    el('span', 'action', e.action),
    el('span', 'target', e.target),
    el('span', 'ms', e.ms != null ? `${e.ms} ms` : ''),
  );
  li.append(row);
  li.title = e.target;
  if (expanded.has(e.id)) {
    if (e.params && Object.keys(e.params).length) li.append(el('pre', '', JSON.stringify(e.params, null, 2)));
    if (e.summary) li.append(el('pre', '', e.summary));
    if (e.error) li.append(el('pre', 'err', e.error));
  }
  li.addEventListener('click', () => {
    if (expanded.has(e.id)) expanded.delete(e.id);
    else expanded.add(e.id);
    render();
  });
  return li;
}

function render(): void {
  const q = filter.value.trim().toLowerCase();
  const shown = entries.filter((e) => matches(e, q)).reverse(); // newest first
  list.replaceChildren(...shown.map(renderEntry));
  const cmds = entries.filter((e) => e.kind === 'command').length;
  $('count').textContent = cmds ? `(${cmds})` : '';
  $('empty').style.display = shown.length ? 'none' : '';
}

/** Saved scenarios (R8, D42): read from storage.local; delete goes through the SW store. */
function renderScenarios(all: Record<string, SavedScenario> | undefined): void {
  const items = Object.values(all ?? {}).sort((a, b) => a.name.localeCompare(b.name));
  $('scen-count').textContent = items.length ? `(${items.length})` : '';
  $('scen-empty').style.display = items.length ? 'none' : '';
  $<HTMLUListElement>('scen-list').replaceChildren(
    ...items.map((s) => {
      const li = el('li', 'scen');
      const params = Object.keys(s.params);
      const del = el('button', '', 'Delete');
      del.title = `Delete scenario "${s.name}"`;
      del.addEventListener('click', () => {
        if (!confirm(`Delete saved scenario "${s.name}"?`)) return;
        void chrome.runtime.sendMessage({ type: 'scenario_delete', name: s.name });
      });
      const paramPart = params.length ? ` · ${params.join(', ')}` : '';
      li.append(
        el('span', 'name', s.name),
        el('span', 'desc', s.description),
        el('span', 'meta', `${s.steps.length} steps${paramPart}`),
        del,
      );
      li.title = s.description;
      return li;
    }),
  );
}

function renderStatus(status: unknown): void {
  $('dot').className = status === 'connected' ? 'dot on' : 'dot';
  $('dot').title = typeof status === 'string' ? status : 'disconnected';
}

async function init(): Promise<void> {
  const s = await chrome.storage.session.get([STORAGE_KEYS.ACTIVITY_LOG, STORAGE_KEYS.CONN_STATUS]);
  entries = (s[STORAGE_KEYS.ACTIVITY_LOG] as ActivityEntry[] | undefined) ?? [];
  renderStatus(s[STORAGE_KEYS.CONN_STATUS]);
  render();
  chrome.storage.session.onChanged.addListener((changes) => {
    const log = changes[STORAGE_KEYS.ACTIVITY_LOG];
    if (log) {
      entries = (log.newValue as ActivityEntry[] | undefined) ?? [];
      render();
    }
    const st = changes[STORAGE_KEYS.CONN_STATUS];
    if (st) renderStatus(st.newValue);
  });
  renderScenarios((await chrome.storage.local.get(STORAGE_KEYS.SCENARIOS))[STORAGE_KEYS.SCENARIOS]);
  chrome.storage.local.onChanged.addListener((changes) => {
    const sc = changes[STORAGE_KEYS.SCENARIOS];
    if (sc) renderScenarios(sc.newValue as Record<string, SavedScenario> | undefined);
  });
  filter.addEventListener('input', render);
  // the SW owns the buffer: ask it to clear so its in-memory copy matches
  $('clear').addEventListener('click', () => void chrome.runtime.sendMessage({ type: 'activity_clear' }));
}

void init();
