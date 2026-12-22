import { rmSync } from 'node:fs';

import { log } from './log.js';

/**
 * D60, stdio mode: when the MCP client goes away its pipe closes; without this the WS server keeps the event
 * loop alive and the process holds the port forever.
 */
export function exitWhenStdinCloses(shutdown: () => void): void {
  let gone = false;
  const onGone = (): void => {
    if (gone) return;
    gone = true;
    log.info('stdin closed — the MCP client went away; shutting down');
    shutdown();
  };
  if (process.stdin.readableEnded || process.stdin.destroyed) onGone();
  else {
    process.stdin.once('end', onGone);
    process.stdin.once('close', onGone);
  }
}

/** Best effort: drop this process's staging inbox when it dies (D53) — the 24 h sweep catches the rest. */
export function removeOnExit(dir: string): void {
  process.on('exit', () => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // nothing to clean up
    }
  });
}
