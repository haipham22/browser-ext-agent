// Self-contained bin/mcp.js (bundles ws / MCP SDK / zod / shared). NOT committed
// (D39): it is built by the root `prepare` script — npm runs `prepare` when it
// installs from git, so `npx -y github:haipham22/browser-ext-agent` still works
// — by `pnpm -r build`, by CI before `npm publish`, and in the Docker builder.
// Paths are resolved from this file so it runs from any cwd (root prepare,
// package build). The shared package is aliased to its source: an npm install
// from git knows nothing about pnpm workspaces.
// Shebang + createRequire banner are required: npm symlinks the file directly.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

await build({
  entryPoints: [here('src/index.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: here('bin/mcp.js'),
  alias: { '@haipham22/browser-ext-agent-shared': here('../shared/src/index.ts') },
  // playwright-core cannot be bundled (CJS __dirname in ESM) — it ships in
  // dependencies, so the bin still works after npm install
  external: ['playwright-core'],
  banner: {
    js: [
      '#!/usr/bin/env node',
      "import { createRequire } from 'node:module';",
      'const require = createRequire(import.meta.url);',
    ].join('\n'),
  },
});
process.stdout.write('bin/mcp.js bundled\n');
