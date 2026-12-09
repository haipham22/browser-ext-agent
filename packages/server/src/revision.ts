import { fileURLToPath } from 'node:url';

import { sourceRevision } from '../../shared/revision.mjs';

// src/, dist/ and bin/ all sit 3 levels below the repo root
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Revision of the extension sources next to this server (D41), or 'unknown'
 * when they are not on disk (npm/git install, Docker — only bin/ ships).
 * Known only in a local clone, where server and extension come from one tree,
 * so a mismatch there can only mean "rebuilt/edited but not reloaded".
 * Recomputed on every call: no server restart needed after a rebuild.
 */
export function localExtensionRevision(): string {
  return sourceRevision(ROOT);
}
