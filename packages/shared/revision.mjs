// Source revision of the code that defines what the extension does (D41, ROADMAP R7).
// Node-only and outside src/ so the extension bundle never pulls in node:fs.
// Used at build time by packages/extension/compile.mjs and packages/server/make-bin.mjs,
// and at run time by the server when it runs from source.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

// shared protocol + extension sources: a change here changes extension behavior
const DIRS = ['packages/shared/src', 'packages/extension/src'];

function walk(dir, out) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.ts')) out.push(p);
  }
}

/** 12 hex chars; 'unknown' when the sources are not on disk (published tarball, runtime image). */
export function sourceRevision(root) {
  const files = [];
  for (const d of DIRS) {
    const abs = join(root, d);
    if (!existsSync(abs)) return 'unknown';
    walk(abs, files);
  }
  const h = createHash('sha256');
  for (const f of files.map((f) => relative(root, f).split('\\').join('/')).sort()) {
    h.update(f);
    h.update('\0');
    // CRLF checkouts must hash like LF ones
    h.update(readFileSync(join(root, f), 'utf8').replace(/\r\n/g, '\n'));
    h.update('\0');
  }
  return h.digest('hex').slice(0, 12);
}
