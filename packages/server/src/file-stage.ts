import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { tmpdir } from 'node:os';

import { ExtAgentError } from '@haipham22/browser-ext-agent-shared';

/**
 * Server-side staging for browser_attach_files (R10, D53 — supersedes the D52
 * allowlist): the agent copies the files it wants to attach into ITS OWN inbox
 * under a fixed root, and the server reads only from that inbox. Inboxes are
 * per MCP session (HTTP session id, or a per-process id for stdio, where one
 * process serves one client), so one session can never attach another's files.
 */

export const STAGE_ROOT = join(tmpdir(), 'mcp-attach-dir');
/** An inbox untouched for this long is swept, even if its session never ended cleanly. */
export const STAGE_TTL_MS = 24 * 60 * 60 * 1000;

/** Per-process id: a stdio server serves exactly one MCP client, so this IS its session. */
const BOOT_ID = randomUUID();

function inboxId(sessionId?: string): string {
  if (!sessionId) return BOOT_ID;
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 24);
}

/** The inbox dir of a session (not created — see ensureInbox). */
export function inboxDirOf(sessionId?: string): string {
  return join(STAGE_ROOT, inboxId(sessionId));
}

/** Remove every inbox whose dir mtime is older than the TTL. Never throws. */
export function sweepStaleInboxes(): void {
  let entries: string[];
  try {
    entries = readdirSync(STAGE_ROOT);
  } catch {
    return; // no root yet (or unreadable) — nothing to sweep
  }
  const now = Date.now();
  for (const name of entries) {
    const dir = join(STAGE_ROOT, name);
    try {
      if (now - statSync(dir).mtimeMs > STAGE_TTL_MS) rmSync(dir, { recursive: true, force: true });
    } catch {
      // raced with another server process sweeping the same inbox — skip
    }
  }
}

/** Create the session's inbox (and the root) if missing; returns its path. Refuses an inbox replaced by a link. */
export function ensureInbox(sessionId?: string): string {
  sweepStaleInboxes();
  const dir = inboxDirOf(sessionId);
  mkdirSync(dir, { recursive: true });
  if ([STAGE_ROOT, dir].some((d) => lstatSync(d).isSymbolicLink()))
    throw new ExtAgentError(
      'ATTACH_REFUSED',
      'the staging inbox was replaced by a link — remove the link and try again',
    );
  return dir;
}

/** Delete one inbox by its raw session id (HTTP session close). Never throws. */
export function removeInbox(sessionId: string): void {
  try {
    rmSync(join(STAGE_ROOT, inboxId(sessionId)), { recursive: true, force: true });
  } catch {
    // already gone or raced with the TTL sweep — nothing to do
  }
}

/** True when `file` is exactly inside `dir` (a shared prefix alone is not enough). */
export function insideDir(file: string, dir: string): boolean {
  return file.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}
