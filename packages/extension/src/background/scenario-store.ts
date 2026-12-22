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

const secretAt = (where: string): ExtAgentError =>
  new ExtAgentError(
    'SCENARIO_SECRET_VALUE',
    `${where}: holds a value typed into a secret field or matching a sensitive pattern — make it a {{param}}`,
  );

/** Every string of a scenario with where it sits (step N, extract, description, param x). */
function stringsOf(s: SavedScenario): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const walk = (v: unknown, where: string): void => {
    if (typeof v === 'string') out.push([where, v]);
    else if (Array.isArray(v)) for (const x of v) walk(x, where);
    else if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x, where);
  };
  for (const [i, st] of s.steps.entries()) walk(st.params, `step ${i + 1} (${st.action})`);
  if (s.extract) walk(s.extract, 'extract');
  if (s.description) walk(s.description, 'description');
  for (const [k, d] of Object.entries(s.params)) walk(d, `param ${k}`);
  return out;
}

/** The string itself, the values inside it when it is a URL, and the quoted literals when it is code. */
function partsOf(text: string): string[] {
  const parts = [text];
  try {
    const u = new URL(text);
    parts.push(...u.searchParams.values(), ...u.pathname.split('/').map(decodeURIComponent), u.password);
    if (u.hash.length > 1) parts.push(...new URLSearchParams(u.hash.slice(1)).values());
  } catch {
    // not a URL
  }
  for (const m of text.matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/g)) parts.push(m[2]!);
  return parts.filter((x) => x.length >= 4);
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

  const matchesPattern = (text: string): boolean =>
    deps.sensitivePatterns().some((re) => {
      re.lastIndex = 0; // patterns are compiled with the g flag
      return re.test(text);
    });

  async function refuseSecrets(s: SavedScenario): Promise<void> {
    for (const { step, text } of typedLiterals(s.steps)) {
      if (matchesPattern(text) || (await deps.wasTypedIntoSecret(text))) {
        throw new ExtAgentError(
          'SCENARIO_SECRET_VALUE',
          `step ${step} (type): this value was typed into a secret field or matches a sensitive pattern — make it a {{param}}`,
        );
      }
    }
    // R52: a secret also hides in a URL, an extract / eval expression or a param description, not only in a type step
    for (const [where, text] of stringsOf(s)) {
      if (matchesPattern(text)) throw secretAt(where);
      for (const part of partsOf(text)) if (await deps.wasTypedIntoSecret(part)) throw secretAt(where);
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
