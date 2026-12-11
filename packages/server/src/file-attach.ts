import { constants } from 'node:fs';
import { open, realpath, type FileHandle } from 'node:fs/promises';
import { basename, extname, isAbsolute, resolve, sep } from 'node:path';

import { ATTACH_LIMITS, ExtAgentError, type AttachFile } from '@haipham22/browser-ext-agent-shared';

/**
 * Server side of browser_attach_files (R10, D52): only files inside the
 * folders the server owner allowed are read. Paths are resolved through
 * realpath first, so neither ".." nor a symlink can reach outside them.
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

function inside(file: string, dir: string): boolean {
  return file.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

/** Allowed dirs as real paths; a dir that does not exist is skipped (it can hold nothing). */
async function realDirs(dirs: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  for (const d of dirs) {
    try {
      out.push(await realpath(d));
    } catch {
      // missing dir: nothing inside it can be attached anyway
    }
  }
  return out;
}

/**
 * Read files for the extension. A relative path is taken from the FIRST
 * allowed dir, so a scenario can store just a file name.
 */
export async function readAttachments(paths: readonly string[], dirs: readonly string[]): Promise<AttachFile[]> {
  if (dirs.length === 0) throw new ExtAgentError('ATTACH_DISABLED');
  if (paths.length === 0) throw new ExtAgentError('INVALID_PARAMS', 'paths is empty');
  if (paths.length > ATTACH_LIMITS.maxFiles) throw refused(`at most ${ATTACH_LIMITS.maxFiles} files per call`);
  const allowed = await realDirs(dirs);
  if (allowed.length === 0) throw refused('none of the allowed folders exists');
  const base = await realpath(dirs[0]!).catch(() => null);
  const files: AttachFile[] = [];
  let total = 0;
  for (const p of paths) {
    let asked: string;
    if (isAbsolute(p)) {
      asked = p;
    } else {
      if (!base) throw refused(`${p}: relative path but the first allowed folder does not exist`);
      asked = resolve(base, p);
    }
    let real: string;
    try {
      real = await realpath(asked);
    } catch {
      throw refused(`${p}: no such file`);
    }
    // the error never echoes the resolved path: it could reveal the layout outside the allowlist
    if (!allowed.some((d) => inside(real, d))) throw refused(`${p}: outside the allowed folders`);
    let fh: FileHandle;
    try {
      fh = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    } catch {
      throw refused(`${p}: cannot open`);
    }
    try {
      if (process.platform === 'linux') {
        // re-check the opened fd so a parent dir swap after realpath cannot escape the allowlist
        const opened = await realpath(`/proc/self/fd/${fh.fd}`);
        if (!allowed.some((d) => inside(opened, d))) throw refused(`${p}: outside the allowed folders`);
      }
      const st = await fh.stat();
      if (!st.isFile()) throw refused(`${p}: not a regular file`);
      if (st.size > ATTACH_LIMITS.maxFileBytes) throw refused(`${p}: ${st.size} bytes, limit ${ATTACH_LIMITS.maxFileBytes}`);
      const buf = await fh.readFile();
      if (buf.length > ATTACH_LIMITS.maxFileBytes) throw refused(`${p}: ${buf.length} bytes, limit ${ATTACH_LIMITS.maxFileBytes}`);
      total += buf.length;
      if (total > ATTACH_LIMITS.maxTotalBytes) throw refused(`files total over ${ATTACH_LIMITS.maxTotalBytes} bytes`);
      const name = basename(real);
      files.push({ name, mime: mimeOf(name), b64: buf.toString('base64') });
    } finally {
      await fh.close();
    }
  }
  return files;
}

/** attach_files params with paths -> the same params with file contents (any agent-given files are dropped). */
export async function withAttachments(
  params: Record<string, unknown>,
  dirs: readonly string[],
): Promise<Record<string, unknown>> {
  const { paths, files: _ignored, ...rest } = params;
  if (!Array.isArray(paths) || !paths.every((x) => typeof x === 'string')) {
    throw new ExtAgentError('INVALID_PARAMS', 'attach_files needs paths [string]');
  }
  return { ...rest, files: await readAttachments(paths as string[], dirs) };
}
