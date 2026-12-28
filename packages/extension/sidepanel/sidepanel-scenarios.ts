import type { SavedScenario } from '@haipham22/browser-ext-agent-shared';

import { STORAGE_KEYS } from '../src/shared/types.js';
import { syncNote } from './sidepanel-format.js';

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
function el(tag: string, cls?: string, text?: string): HTMLElement {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

/** Saved scenarios (R8, D42): read from storage.local; delete goes through the SW store. */
let localOnly: string[] = [];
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
      const where = localOnly.includes(s.name) ? ' · this browser only' : '';
      li.append(el('span', 'meta', `${s.steps.length} ${s.steps.length === 1 ? 'step' : 'steps'}${paramPart}${where}`));
      li.title = s.description;
      return li;
    }),
  );
}

async function renderSaved(): Promise<void> {
  const o = await chrome.storage.local.get([
    STORAGE_KEYS.SCENARIOS,
    STORAGE_KEYS.SCENARIO_SYNC,
    STORAGE_KEYS.SCENARIO_SYNC_STATE,
  ]);
  const on = o[STORAGE_KEYS.SCENARIO_SYNC] === true;
  const state = o[STORAGE_KEYS.SCENARIO_SYNC_STATE] as { localOnly?: string[]; error?: string } | undefined;
  localOnly = on ? (state?.localOnly ?? []) : [];
  byId<HTMLInputElement>('scen-sync').checked = on;
  byId('scen-sync-note').textContent = syncNote(on, state);
  renderScenarios(o[STORAGE_KEYS.SCENARIOS] as Record<string, SavedScenario> | undefined);
}

/** Renders the list and keeps it live; the switch only stores the choice — the SW does the mirroring (D116). */
export async function initScenarios(): Promise<void> {
  await renderSaved();
  const syncBox = byId<HTMLInputElement>('scen-sync');
  syncBox.addEventListener(
    'change',
    () => void chrome.storage.local.set({ [STORAGE_KEYS.SCENARIO_SYNC]: syncBox.checked }),
  );
  chrome.storage.local.onChanged.addListener((changes) => {
    if (
      changes[STORAGE_KEYS.SCENARIOS] ||
      changes[STORAGE_KEYS.SCENARIO_SYNC] ||
      changes[STORAGE_KEYS.SCENARIO_SYNC_STATE]
    )
      void renderSaved();
  });
}
