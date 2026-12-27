import { constants, rmSync } from 'node:fs';
import { open, realpath, stat, type FileHandle } from 'node:fs/promises';
import { basename, extname, isAbsolute, resolve } from 'node:path';

import { ATTACH_LIMITS, ExtAgentError, type AttachFile } from '@haipham22/browser-ext-agent-shared';

import { insideDir } from './file-stage.js';

/**
 * Server side of browser_attach_files (R10, D53 - supersedes the D52 allowlist):
 * the agent copies files into its session inbox (file-stage.ts) and this module
 * reads from that inbox only - neither ".." nor a symlink can reach outside it.
 */

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

export function mimeOf(name: string): string {
  return MIME[extname(name).toLowerCase()] ?? 'application/octet-stream';
}

const refused = (detail: string): ExtAgentError => new ExtAgentError('ATTACH_REFUSED', detail);

/**
 * Read files for the extension. Allowlist mode (D52): dirs = --attach-dir
 * folders. Staging mode (D53): dirs = [the session inbox]. A relative path
 * starts at the FIRST dir, so a scenario can store just a file name.
 */
async function openInsideAllowed(
  p: string,
  base: string,
  allowed: readonly string[],
): Promise<{ real: string; fh: FileHandle }> {
  const asked = isAbsolute(p) ? p : resolve(base, p);
  let real: string;
  try {
    real = await realpath(asked);
  } catch {
    throw refused(`${p}: no such file`);
  }
  // the error never echoes the resolved path: it could reveal the layout outside the allowed set
  if (!allowed.some((d) => insideDir(real, d)))
    throw refused(
      `${p}: outside the allowed folders / inbox — call browser_attach_inbox, copy the file into that folder and pass its name`,
    );
  let fh: FileHandle;
  try {
    fh = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch {
    throw refused(`${p}: cannot open`);
  }
  return { real, fh };
}

async function readOneAttachment(
  p: string,
  base: string,
  allowed: readonly string[],
): Promise<{ file: AttachFile; bytes: number }> {
  const { real, fh } = await openInsideAllowed(p, base, allowed);
  try {
    if (process.platform === 'linux') {
      // re-check the opened fd so a parent dir swap after realpath cannot escape the inbox
      const opened = await realpath(`/proc/self/fd/${fh.fd}`);
      if (!allowed.some((d) => insideDir(opened, d)))
        throw refused(
          `${p}: outside the allowed folders / inbox — call browser_attach_inbox, copy the file into that folder and pass its name`,
        );
    }
    const st = await fh.stat();
    if (!st.isFile()) throw refused(`${p}: not a regular file`);
    if (st.size > ATTACH_LIMITS.maxFileBytes)
      throw refused(`${p}: ${st.size} bytes, limit ${ATTACH_LIMITS.maxFileBytes}`);
    const buf = await fh.readFile();
    if (buf.length > ATTACH_LIMITS.maxFileBytes)
      throw refused(`${p}: ${buf.length} bytes, limit ${ATTACH_LIMITS.maxFileBytes}`);
    const name = basename(real);
    return { file: { name, mime: mimeOf(name), b64: buf.toString('base64') }, bytes: buf.length };
  } finally {
    await fh.close();
  }
}

export async function readAttachments(paths: readonly string[], dirs: readonly string[]): Promise<AttachFile[]> {
  if (paths.length === 0) throw new ExtAgentError('INVALID_PARAMS', 'paths is empty');
  if (paths.length > ATTACH_LIMITS.maxFiles) throw refused(`at most ${ATTACH_LIMITS.maxFiles} files per call`);
  const allowed = (await Promise.all(dirs.map((d) => realpath(d).catch(() => null)))).filter(
    (d): d is string => d !== null,
  );
  if (allowed.length === 0) throw refused('none of the allowed folders exists');
  const base = allowed[0]!;
  const files: AttachFile[] = [];
  let total = 0;
  for (const p of paths) {
    const { file, bytes } = await readOneAttachment(p, base, allowed);
    total += bytes;
    if (total > ATTACH_LIMITS.maxTotalBytes) throw refused(`files total over ${ATTACH_LIMITS.maxTotalBytes} bytes`);
    files.push(file);
  }
  return files;
}

/**
 * Delete staged files from the session inbox. A relative path starts at the
 * inbox; absolute paths must stay inside it. Returns removed / not-found names.
 */
export async function unstageFiles(
  paths: readonly string[],
  dir: string,
): Promise<{ removed: string[]; missing: string[] }> {
  if (paths.length === 0) throw new ExtAgentError('INVALID_PARAMS', 'paths is empty');
  // realpath dir so symlinks like macOS /var -> /private/var match realpath(asked)
  const realDir = await realpath(dir).catch(() => resolve(dir));
  const removed: string[] = [];
  const missing: string[] = [];
  for (const p of paths) {
    if (/^file:|\0/i.test(p)) throw refused(`${JSON.stringify(p)}: pass a file name or a path`);
    const asked = isAbsolute(p) ? p : resolve(realDir, p);
    let real: string;
    try {
      real = await realpath(asked);
    } catch {
      missing.push(p);
      continue;
    }
    if (!insideDir(real, realDir)) throw refused(`${p}: not in this session's staging inbox`);
    try {
      const st = await stat(real);
      if (!st.isFile()) throw refused(`${p}: not a regular file`);
      rmSync(real, { force: true });
      removed.push(basename(real));
    } catch (e) {
      if (e instanceof ExtAgentError) throw e;
      missing.push(p);
    }
  }
  return { removed, missing };
}

/** attach_files params with paths -> the same params with file contents (any agent-given files are dropped). */
export async function withAttachments(
  params: Record<string, unknown>,
  dirs: readonly string[],
): Promise<Record<string, unknown>> {
  const { paths, ...rest } = params;
  delete rest.files;
  if (!Array.isArray(paths) || !paths.every((x) => typeof x === 'string')) {
    throw new ExtAgentError('INVALID_PARAMS', 'attach_files needs paths [string]');
  }
  return { ...rest, files: await readAttachments(paths, dirs) };
}
