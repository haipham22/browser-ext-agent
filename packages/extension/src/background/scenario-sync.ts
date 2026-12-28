import type { SavedScenario } from '@haipham22/browser-ext-agent-shared';
import { STORAGE_KEYS } from '../shared/types.js';

/**
 * D116: saved scenarios follow the Chrome account. storage.local keeps the full map on every device (the store and
 * the side panel read only it); with sync on, each scenario is mirrored as its own chrome.storage.sync item, so a
 * save or delete on one device reaches the others. A scenario over the per-item quota stays on this device.
 */

export const SYNC_PREFIX = 'scenario:';
// chrome.storage.sync.QUOTA_BYTES_PER_ITEM counts the key plus the JSON value
export const SYNC_ITEM_MAX = 8192;

type Scenarios = Record<string, SavedScenario>;
export interface ScenarioSyncState {
  /** too big for one sync item: kept on this device only */
  localOnly: string[];
  /** last sync failure (quota, sync unavailable) */
  error?: string;
}
export interface AreaLike {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

const bytes = (s: string): number => new TextEncoder().encode(s).length;
export const fitsSync = (s: SavedScenario): boolean =>
  bytes(SYNC_PREFIX + s.name) + bytes(JSON.stringify(s)) <= SYNC_ITEM_MAX;

/**
 * Merge this device with what sync holds. `seen` = names this device saw in sync before: one of them missing from
 * sync now was deleted on another device; a local name never seen there is new here and is pushed.
 */
/** Each scenario sync holds, unless this device has a newer copy — which is then pushed. */
function mergeRemote(local: Scenarios, remote: Scenarios, push: SavedScenario[]): Scenarios {
  const merged: Scenarios = {};
  for (const [name, r] of Object.entries(remote)) {
    const l = local[name];
    const localNewer = l !== undefined && (l.savedAt ?? 0) > (r.savedAt ?? 0);
    merged[name] = localNewer ? l : r;
    if (localNewer && fitsSync(l)) push.push(l);
  }
  return merged;
}

export function reconcile(
  local: Scenarios,
  remote: Scenarios,
  seen: ReadonlySet<string>,
): { local: Scenarios; push: SavedScenario[]; localOnly: string[] } {
  const push: SavedScenario[] = [];
  const localOnly: string[] = [];
  const merged = mergeRemote(local, remote, push);
  for (const [name, l] of Object.entries(local)) {
    if (name in remote) continue;
    if (!fitsSync(l)) localOnly.push(name);
    else if (seen.has(name))
      continue; // deleted on another device
    else push.push(l);
    merged[name] = l;
  }
  return { local: merged, push, localOnly };
}

export function createScenarioSync(deps: { local: AreaLike; sync: AreaLike }) {
  const { local, sync } = deps;

  const enabled = async (): Promise<boolean> =>
    (await local.get(STORAGE_KEYS.SCENARIO_SYNC))[STORAGE_KEYS.SCENARIO_SYNC] === true;
  const remoteAll = async (): Promise<Scenarios> => {
    const out: Scenarios = {};
    for (const [k, v] of Object.entries(await sync.get(null)))
      if (k.startsWith(SYNC_PREFIX)) out[k.slice(SYNC_PREFIX.length)] = v as SavedScenario;
    return out;
  };
  const setState = (state: ScenarioSyncState): Promise<void> =>
    local.set({ [STORAGE_KEYS.SCENARIO_SYNC_STATE]: state });
  const failed = (e: unknown, localOnly: string[]): Promise<void> =>
    setState({ localOnly, error: e instanceof Error ? e.message : String(e) });

  /** After the store wrote `after` locally: mirror what changed (the store already refused secrets, D108). */
  async function afterLocalSave(before: Scenarios, after: Scenarios): Promise<void> {
    if (!(await enabled())) return;
    const localOnly = Object.values(after)
      .filter((s) => !fitsSync(s))
      .map((s) => s.name);
    try {
      const gone = Object.keys(before).filter((n) => !(n in after));
      const changed = Object.values(after).filter(
        (s) => fitsSync(s) && JSON.stringify(before[s.name]) !== JSON.stringify(s),
      );
      if (gone.length) await sync.remove(gone.map((n) => SYNC_PREFIX + n));
      if (changed.length) await sync.set(Object.fromEntries(changed.map((s) => [SYNC_PREFIX + s.name, s])));
      await remember(Object.keys(after).filter((n) => !localOnly.includes(n)));
      await setState({ localOnly });
    } catch (e) {
      await failed(e, localOnly);
    }
  }

  /** Switch-on, worker start, or a change arriving from another device: bring both sides level. */
  async function reconcileNow(): Promise<void> {
    if (!(await enabled())) return;
    const stored = await local.get([STORAGE_KEYS.SCENARIOS, STORAGE_KEYS.SCENARIO_SYNC_SEEN]);
    const current = (stored[STORAGE_KEYS.SCENARIOS] as Scenarios | undefined) ?? {};
    const seen = new Set((stored[STORAGE_KEYS.SCENARIO_SYNC_SEEN] as string[] | undefined) ?? []);
    let localOnly: string[] = [];
    try {
      const r = reconcile(current, await remoteAll(), seen);
      localOnly = r.localOnly;
      if (r.push.length) await sync.set(Object.fromEntries(r.push.map((s) => [SYNC_PREFIX + s.name, s])));
      // shortcut: not serialized with the store's own writes; a save landing in between is re-mirrored by its own afterLocalSave
      if (JSON.stringify(r.local) !== JSON.stringify(current)) await local.set({ [STORAGE_KEYS.SCENARIOS]: r.local });
      await remember(Object.keys(r.local).filter((n) => !localOnly.includes(n)));
      await setState({ localOnly });
    } catch (e) {
      await failed(e, localOnly);
    }
  }

  const remember = (names: string[]): Promise<void> => local.set({ [STORAGE_KEYS.SCENARIO_SYNC_SEEN]: names });

  /** Switch-off: this device keeps every scenario it has; the account copy stays for the other devices. */
  const forget = (): Promise<void> => local.remove([STORAGE_KEYS.SCENARIO_SYNC_SEEN, STORAGE_KEYS.SCENARIO_SYNC_STATE]);

  return { enabled, afterLocalSave, reconcileNow, forget };
}
export type ScenarioSync = ReturnType<typeof createScenarioSync>;
