import { ExtAgentError } from './errors.js';

/**
 * The tabs of one multi-step run (scenario, script). Steps used to go to whatever tab was active: two runs
 * typed into each other's page, and a run whose tab was closed submitted a form of the user's (dogfood round 3).
 */

/** Steps that name their own tab or need none. */
const TABLESS_ACTIONS: ReadonlySet<string> = new Set(['tab_new', 'tab_list', 'tab_select']);

const idIn = (v: unknown, key: string): number | undefined => {
  const id = (v as Record<string, unknown> | null | undefined)?.[key];
  return typeof id === 'number' ? id : undefined;
};

export class RunTabs {
  /** open tabs of this run, the current one last */
  private readonly open: number[] = [];
  private lost = false;

  /**
   * asked: the tabId the caller gave the whole run (navigate then stays in the run's tab instead of opening one).
   * active: the active tab when the run started; undefined = unknown, steps then go to the active tab.
   */
  constructor(
    private readonly asked: number | undefined,
    active?: number,
  ) {
    const first = asked ?? active;
    if (first !== undefined) this.open.push(first);
  }

  /** The tab to send a step to; undefined = let the step choose. Throws once every tab of the run is closed. */
  tabFor(action: string): number | undefined {
    if (TABLESS_ACTIONS.has(action)) return undefined;
    if (action === 'navigate') return this.asked === undefined ? undefined : this.open.at(-1);
    if (this.lost)
      throw new ExtAgentError(
        'TAB_NOT_FOUND',
        'the tab this run worked on is closed — navigate or select a tab first (not performed)',
      );
    return this.open.at(-1);
  }

  /** Follow what a successful step did; tabId = the tab it was sent to. */
  after(action: string, tabId: number | undefined, result: unknown): void {
    if (action === 'tab_close') return this.closed(idIn(result, 'closed'));
    if (action === 'navigate') return this.use(idIn(result, 'tabId'));
    if (action === 'tab_new') return this.use(idIn(result, 'id'));
    if (action === 'tab_select') return this.use(idIn(result, 'selected'));
    const r = result as { popup?: unknown; tabClosed?: unknown } | null | undefined;
    if (r?.tabClosed === true) this.closed(tabId);
    this.use(idIn(r?.popup, 'tabId') ?? idIn(r, 'openedTab'));
  }

  private use(id: number | undefined): void {
    if (id === undefined) return;
    this.remove(id);
    this.open.push(id);
    this.lost = false;
  }

  private closed(id: number | undefined): void {
    if (id !== undefined && this.remove(id) && this.open.length === 0) this.lost = true;
  }

  private remove(id: number): boolean {
    const i = this.open.indexOf(id);
    if (i >= 0) this.open.splice(i, 1);
    return i >= 0;
  }
}
