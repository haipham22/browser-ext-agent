import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** Persisted auto token: stable across restarts so the popup is filled once (D31). */
export const DEFAULT_TOKEN_FILE = join(homedir(), '.config', 'browser-ext-agent', 'token');

export interface AutoToken {
  token: string;
  /** true when this call created the token */
  generated: boolean;
  /** false when the file could not be written (read-only FS) — token changes on restart */
  persisted: boolean;
  path: string;
}

function readToken(path: string): string | null {
  try {
    const t = readFileSync(path, 'utf8').trim();
    return t || null;
  } catch {
    return null;
  }
}

export function resolveAutoToken(path: string = DEFAULT_TOKEN_FILE): AutoToken {
  const existing = readToken(path);
  if (existing) return { token: existing, generated: false, persisted: true, path };

  const token = randomBytes(32).toString('base64url');
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    // 'wx': two processes booting together (peer proxies, D23) must not both write
    writeFileSync(path, token + '\n', { mode: 0o600, flag: 'wx' });
    return { token, generated: true, persisted: true, path };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
      const winner = readToken(path);
      if (winner) return { token: winner, generated: false, persisted: true, path };
    }
    return { token, generated: true, persisted: false, path };
  }
}
