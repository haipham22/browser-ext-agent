import {
  ExtAgentError,
  prepareScenarioForSave,
  summarizeScenario,
  typedLiterals,
  type SavedScenario,
  type ScenarioSummary,
} from '@haipham22/browser-ext-agent-shared';

/**
 * Saved scenarios (R8, D42) — the extension is the store of record
 * (chrome.storage.local, key `scenarios`, map name -> scenario). Free of chrome.*
 * so it can be unit-tested; the SW plugs storage in as load/save.
 */

export interface ScenarioStoreDeps {
  load(): Promise<Record<string, SavedScenario>>;
  save(all: Record<string, SavedScenario>): Promise<unknown>;
  /** true when this exact text was typed into a sensitive field in this browser session (D8) */
  wasTypedIntoSecret(text: string): Promise<boolean>;
  /** user-configured sensitivePatterns (secret config, D8) */
  sensitivePatterns(): RegExp[];
  now?: () => number;
}

export interface ScenarioStore {
  save(input: unknown, overwrite: boolean): Promise<ScenarioSummary & { replaced: boolean }>;
  list(): Promise<ScenarioSummary[]>;
  get(name: string): Promise<SavedScenario>;
  remove(name: string): Promise<{ deleted: string }>;
}

export function createScenarioStore(deps: ScenarioStoreDeps): ScenarioStore {
  const now = deps.now ?? Date.now;
  // serialize read-modify-write: two saves in flight must not drop one
  let chain: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };

  async function refuseSecrets(s: SavedScenario): Promise<void> {
    for (const { step, text } of typedLiterals(s.steps)) {
      const pattern = deps.sensitivePatterns().some((re) => {
        re.lastIndex = 0; // patterns are compiled with the g flag
        return re.test(text);
      });
      if (pattern || (await deps.wasTypedIntoSecret(text))) {
        throw new ExtAgentError(
          'SCENARIO_SECRET_VALUE',
          `step ${step} (type): this value was typed into a secret field or matches a sensitive pattern — make it a {{param}}`,
        );
      }
    }
  }

  return {
    save: (input, overwrite) =>
      exclusive(async () => {
        const s = prepareScenarioForSave(input);
        await refuseSecrets(s);
        const all = await deps.load();
        const replaced = s.name in all;
        if (replaced && !overwrite) throw new ExtAgentError('SCENARIO_EXISTS', s.name);
        const stored: SavedScenario = { ...s, savedAt: now() };
        await deps.save({ ...all, [s.name]: stored });
        return { ...summarizeScenario(stored), replaced };
      }),
    list: async () =>
      Object.values(await deps.load())
        .map(summarizeScenario)
        .sort((a, b) => a.name.localeCompare(b.name)),
    get: async (name) => {
      const s = (await deps.load())[name];
      if (!s) throw new ExtAgentError('SCENARIO_NOT_FOUND', name);
      return s;
    },
    remove: (name) =>
      exclusive(async () => {
        const all = await deps.load();
        if (!(name in all)) throw new ExtAgentError('SCENARIO_NOT_FOUND', name);
        const rest = { ...all };
        delete rest[name];
        await deps.save(rest);
        return { deleted: name };
      }),
  };
}

/** SHA-256 hex — secrets typed this session are remembered only as hashes. */
export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
