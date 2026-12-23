// Bundle 3 entry (service-worker, content, popup) ra release/ cho Chrome load unpacked.
import { build } from 'esbuild';
import { mkdirSync, copyFileSync, cpSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { sourceRevision } from '../shared/revision.mjs';

const outdir = 'release';

mkdirSync(outdir, { recursive: true });

// D67: zod's JIT and its eval probe alias Function. MV3's CSP already blocks them, but a store
// reviewer sees a code-generation sink — ship them inert. A zod upgrade that moves them fails here.
const ZOD_SINK = 'const F = Function;';
const zodNoFunction = {
  name: 'zod-no-function',
  setup(b) {
    b.onLoad({ filter: /[\\/]zod[\\/]v4[\\/]core[\\/](compile|doc|util)\.js$/ }, (args) => {
      const src = readFileSync(args.path, 'utf8');
      const n = src.split(ZOD_SINK).length - 1;
      if (n !== 1)
        throw new Error(
          `zod patch (D67): expected one "${ZOD_SINK}" in ${args.path}, found ${n} — re-review the zod upgrade`,
        );
      return {
        contents: src.replace(
          ZOD_SINK,
          'const F = function () { throw new EvalError("code generation disabled (D67)"); };',
        ),
        loader: 'js',
      };
    });
  },
};

const common = {
  bundle: true,
  format: 'esm',
  target: 'chrome116',
  // readable output for the store review (D67): minified bundles without maps are a Red Titanium warning
  minify: false,
  plugins: [zodNoFunction],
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
  { in: 'src/content/capture-early.ts', out: 'capture-early', format: 'iife' },
  { in: 'src/content/console-main.ts', out: 'console-main', format: 'iife' },
  { in: 'src/content/dialog-main.ts', out: 'dialog-main', format: 'iife' },
  { in: 'popup/popup.ts', out: 'popup' },
  { in: 'sidepanel/sidepanel.ts', out: 'sidepanel' },
  // browser_script (D76): offscreen relay + the manifest sandbox page that hosts the Worker
  { in: 'sandbox/offscreen.ts', out: 'offscreen' },
  { in: 'sandbox/script-sandbox.ts', out: 'script-sandbox', format: 'iife' },
];

for (const e of entries) {
  await build({ ...common, ...(e.format ? { format: e.format } : {}), entryPoints: [{ in: e.in, out: e.out }] });
}
copyFileSync('public/manifest.json', `${outdir}/manifest.json`);
copyFileSync('popup/popup.html', `${outdir}/popup.html`);
copyFileSync('sidepanel/sidepanel.html', `${outdir}/sidepanel.html`);
copyFileSync('sandbox/offscreen.html', `${outdir}/offscreen.html`);
copyFileSync('sandbox/script-sandbox.html', `${outdir}/script-sandbox.html`);
cpSync('public/icons', `${outdir}/icons`, { recursive: true });
console.log('extension compiled to', outdir);
