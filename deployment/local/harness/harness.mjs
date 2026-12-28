// Local server (--http) + Chrome for Testing with the unpacked extension (packages/extension/release), wired together
// and switched on, so tool calls reach a real tab with no clicks; also serves site/ on 127.0.0.1:SITE_PORT (8811).
// Stays up until Ctrl-C / SIGTERM.
//   CHROMIUM=<Chrome for Testing binary> [HARNESS_PORT=8799] [SERVER_VERSION=x.y.z] [VW=1280 VH=800 MOBILE=1] \
//     node deployment/local/harness/harness.mjs [nosrv]
// `nosrv` = Chrome only (start the server yourself). Build first: pnpm -r build.
/* global chrome -- the evaluate() callbacks run inside the extension, not in Node */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const { chromium } = createRequire(join(ROOT, 'package.json'))('playwright-core');
const PORT = process.env.HARNESS_PORT ?? '8799';
const SITE_PORT = Number(process.env.SITE_PORT ?? 8811);
if (!process.env.CHROMIUM) {
  console.error('[harness] set CHROMIUM to a Chrome for Testing binary (Chrome stable ignores --load-extension)');
  process.exit(1);
}

const srv =
  process.argv[2] === 'nosrv'
    ? null
    : spawn('node', [join(ROOT, 'packages/server/bin/mcp.js'), '--http', '--port', PORT], {
        stdio: ['ignore', 'inherit', 'inherit'],
      });
const site = createServer((req, res) => {
  const name = new URL(req.url ?? '/', 'http://x').pathname.replace(/^\/$/, '/index.html');
  // flat folder: no path that could climb out of site/
  if (!/^\/[\w.-]+\.html$/.test(name)) return res.writeHead(404).end();
  readFile(new URL('site' + name, import.meta.url), (err, body) =>
    err ? res.writeHead(404).end() : res.writeHead(200, { 'content-type': 'text/html' }).end(body),
  );
}).listen(SITE_PORT, '127.0.0.1');
const profile = join(tmpdir(), `bea-harness-profile-${PORT}`);
rmSync(profile, { recursive: true, force: true });
const ext = join(ROOT, 'packages/extension/release');
const mobile = process.env.MOBILE === '1';
const ctx = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROMIUM,
  headless: false,
  viewport: {
    width: Number(process.env.VW ?? (mobile ? 390 : 1280)),
    height: Number(process.env.VH ?? (mobile ? 844 : 800)),
  },
  ...(mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : {}),
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
await sw.evaluate(async (port) => {
  await chrome.storage.local.set({ serverUrl: `ws://localhost:${port}`, enabled: true });
}, PORT);
// the service worker re-reads 'enabled' only when the popup says so (the user's toggle)
const popup = await ctx.newPage();
await popup.goto(new URL('popup.html', sw.url()).href);
await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'popup_enabled_changed' }));
await popup.close();
console.error(`[harness] ext ${sw.url()} wired to ${PORT}`);

const stop = async () => {
  await ctx.close().catch(() => {});
  srv?.kill();
  site.close();
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
