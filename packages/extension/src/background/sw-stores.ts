import type { RunRecord, SavedScenario } from '@haipham22/browser-ext-agent-shared';
import { STORAGE_KEYS } from '../shared/types.js';
import { createScenarioStore, sha256Hex } from './scenario-store.js';
import { createRunJournal } from './run-journal.js';
import { compilePatterns } from '../content/redact.js';
import { redactSecretUrl } from './secret-urls.js';
import { hashOf, maskTyped, typedRecord } from './typed-secrets.js';
import { redactSecrets, swState } from './sw-state.js';
import { createScenarioSync } from './scenario-sync.js';

/** Extension-side stores: saved scenarios, the run journal, hashes of values typed into secret fields. */

// how many secret-field hashes are kept (session storage)
export const MAX_SECRET_HASHES = 200;

// D116: optional mirror of the saved scenarios in the Chrome account (chrome.storage.sync)
export const scenarioSync = createScenarioSync({ local: chrome.storage.local, sync: chrome.storage.sync });

const loadScenarios = async (): Promise<Record<string, SavedScenario>> =>
  ((await chrome.storage.local.get(STORAGE_KEYS.SCENARIOS))[STORAGE_KEYS.SCENARIOS] as
    Record<string, SavedScenario> | undefined) ?? {};

// saved scenarios (R8, D42): storage.local survives browser restarts
export const scenarios = createScenarioStore({
  load: loadScenarios,
  save: async (all) => {
    const before = await loadScenarios();
    await chrome.storage.local.set({ [STORAGE_KEYS.SCENARIOS]: all });
    // never fails the save: a sync problem is shown in the side panel
    await scenarioSync.afterLocalSave(before, all);
  },
  holdsTypedSecret: async (text) => (await maskTypedSecrets(text)) !== text,
  sensitivePatterns: () => compilePatterns(swState.secretConfig),
});

// checkpointed scenario runs (R9, D44): storage.local so a browser restart mid-run still shows up
export const runs = createRunJournal({
  load: async () =>
    ((await chrome.storage.local.get(STORAGE_KEYS.SCENARIO_RUNS))[STORAGE_KEYS.SCENARIO_RUNS] as
      RunRecord[] | undefined) ?? [],
  save: (all) => chrome.storage.local.set({ [STORAGE_KEYS.SCENARIO_RUNS]: all }),
});

async function typedRecords(): Promise<string[]> {
  return (
    ((await chrome.storage.session.get(STORAGE_KEYS.SENSITIVE_TYPED))[STORAGE_KEYS.SENSITIVE_TYPED] as
      string[] | undefined) ?? []
  );
}

export const secretHashes = async (): Promise<string[]> => (await typedRecords()).map(hashOf);

export const maskTypedSecrets = async (text: string): Promise<string> =>
  maskTyped(text, await typedRecords(), sha256Hex);

/** a URL as the agent may see it: typed secrets, passwords and sensitivePatterns masked */
export const shownUrl = async (url: string): Promise<string> =>
  redactSecretUrl(url, await secretHashes(), sha256Hex, redactSecrets);

/** D8: remember (as a hash) what went into a secret field so it can never be saved in a scenario. */
export async function rememberSecretTyped(text: string): Promise<void> {
  if (!text) return;
  const record = await typedRecord(text, sha256Hex);
  const list = (await typedRecords()).filter((x) => x !== record);
  list.push(record);
  await chrome.storage.session.set({ [STORAGE_KEYS.SENSITIVE_TYPED]: list.slice(-MAX_SECRET_HASHES) });
}
