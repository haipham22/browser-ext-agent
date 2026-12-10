// Bundle 3 entry (service-worker, content, popup) ra release/ cho Chrome load unpacked.
import { build } from 'esbuild';
import { mkdirSync, copyFileSync, cpSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { sourceRevision } from '../shared/revision.mjs';

const outdir = 'release';

mkdirSync(outdir, { recursive: true });

const common = {
  bundle: true,
  format: 'esm',
  target: 'chrome116',
  minify: true,
  sourcemap: 'external',
  outdir,
  logLevel: 'info',
  // shown in the popup header so a reload can be verified at a glance
  define: {
    __BUILD_TIME__: JSON.stringify(new Date().toTimeString().slice(0, 8)),
    // reported in the capabilities handshake; the server compares it with its own (D41)
    __BEA_REVISION__: JSON.stringify(sourceRevision(fileURLToPath(new URL('../..', import.meta.url)))),
  },
};

// content scripts are CLASSIC scripts: as esm their minified top-level names became globals —
// in the MAIN world shared by console-main.js, dialog-main.js AND the page, which collided
// (console-main called dialog-main's helper). iife keeps every name private.
const entries = [
  { in: 'src/background/service-worker.ts', out: 'service-worker' },
  { in: 'src/content/main.ts', out: 'content', format: 'iife' },
  { in: 'src/content/console-main.ts', out: 'console-main', format: 'iife' },
  { in: 'src/content/dialog-main.ts', out: 'dialog-main', format: 'iife' },
  { in: 'popup/popup.ts', out: 'popup' },
  { in: 'sidepanel/sidepanel.ts', out: 'sidepanel' },
];

for (const e of entries) {
  await build({ ...common, ...(e.format ? { format: e.format } : {}), entryPoints: [{ in: e.in, out: e.out }] });
}
copyFileSync('public/manifest.json', `${outdir}/manifest.json`);
copyFileSync('popup/popup.html', `${outdir}/popup.html`);
copyFileSync('sidepanel/sidepanel.html', `${outdir}/sidepanel.html`);
cpSync('public/icons', `${outdir}/icons`, { recursive: true });
console.log('extension compiled to', outdir);
