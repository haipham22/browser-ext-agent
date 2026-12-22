/** Replacements within this window that count as two clients fighting. */
const CONTENTION_WINDOW_MS = 10_000;
const CONTENTION_THRESHOLD = 3;

/** Warns once when extension sockets keep replacing each other (two clients fighting, D30). */
export class ContentionTracker {
  private times: number[] = [];
  private warned = false;

  constructor(private readonly onContention: () => void) {}

  replaced(now = Date.now()): void {
    this.times = this.times.filter((t) => now - t < CONTENTION_WINDOW_MS);
    if (this.times.length === 0) this.warned = false; // quiet period ended
    this.times.push(now);
    if (!this.warned && this.times.length >= CONTENTION_THRESHOLD) {
      this.warned = true;
      this.onContention();
    }
  }
}
