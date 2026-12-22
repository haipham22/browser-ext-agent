import type { AgentResponse } from '@haipham22/browser-ext-agent-shared';

export interface PendingEntry {
  resolve: (r: AgentResponse) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Commands sent to the extension and still waiting for its reply (reply id = command id).
 * Each one times out on its own; onTimeout tells the extension to stop it too (R4).
 */
export class PendingCommands {
  private readonly entries = new Map<string, PendingEntry>();

  constructor(
    private readonly timeoutMs: number,
    private readonly onTimeout: (id: string) => void,
  ) {}

  /** timeoutMs: this command's own budget (script_run, D76); the default otherwise */
  add(id: string, resolve: PendingEntry['resolve'], reject: PendingEntry['reject'], timeoutMs = this.timeoutMs): void {
    // fail cleanly if an older command has the same id (should not happen)
    this.take(id)?.reject(new Error('COMMAND_TIMEOUT'));
    const timer = setTimeout(() => {
      this.entries.delete(id);
      this.onTimeout(id);
      reject(new Error('COMMAND_TIMEOUT'));
    }, timeoutMs);
    this.entries.set(id, { resolve, reject, timer });
  }

  /** The extension answered: true when someone was waiting for it. */
  settle(response: AgentResponse): boolean {
    const entry = this.take(response.id);
    entry?.resolve(response);
    return entry !== undefined;
  }

  /** Fail one command (caller gave up); true when it was still pending. */
  fail(id: string, code: string): boolean {
    const entry = this.take(id);
    entry?.reject(new Error(code));
    return entry !== undefined;
  }

  failAll(code: string): void {
    for (const id of this.entries.keys()) this.fail(id, code); // deleting the current key while iterating a Map is safe
  }

  private take(id: string): PendingEntry | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    clearTimeout(entry.timer);
    this.entries.delete(id);
    return entry;
  }
}
