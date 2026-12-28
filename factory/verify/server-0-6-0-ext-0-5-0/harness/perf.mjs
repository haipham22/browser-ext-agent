// C59 and C60. Run on a quiet machine: no other tester, no other test browser.
import os from 'node:os';
import { home, startServer, startChrome, startSite, mcpHttp, save, sleep } from './lib.mjs';
const round = Number(process.argv[2] ?? 1);
const g = 'perf';
home(g, { fresh: true });
const html = (body) => (_q, res) => (
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }),
  res.end(`<!doctype html><meta charset=utf-8><title>VT đo</title>${body}`)
);
const rows = (n) => Array.from({ length: n }, (_, i) => `<p>VT dòng ${i} <button>Mở ${i}</button></p>`).join('');
const four = [1, 2, 3, 4]
  .map((i) => `<button onclick="this.dataset.n=1+(+this.dataset.n||0)">Bốn ${i}</button>`)
  .join('');
const site = await startSite(18901, import.meta.dirname, {
  '/small': html(rows(50)),
  '/big': html(rows(5000)),
  '/four': html(four),
});
const srv = await startServer(g, 18902);
const b = await startChrome(g, { cdpPort: 18903, serverPort: 18902 });
await b.enable();
const a = mcpHttp(18902);
await a.init();
const timed = async (name, args) => {
  const t = performance.now();
  const r = await a.call(name, args);
  if (r.isError) throw new Error(r.text);
  return Math.round(performance.now() - t);
};
const stats = (all) => {
  const s = [...all].sort((x, y) => x - y);
  return { n: s.length, median: (s[14] + s[15]) / 2, p95: s[Math.ceil(0.95 * s.length) - 1], max: s.at(-1), all };
};
const series = async (name, args, warm = 5) => {
  const out = [];
  for (let i = 0; i < warm + 30; i++) {
    const ms = await timed(name, args(i));
    if (i >= warm) out.push(ms);
  }
  return stats(out);
};
const env = {
  load: os.loadavg(),
  cpus: os.cpus().length,
  build: 'npm 0.6.0 + store 0.5.0',
  method: 'wall time of the HTTP tool call, one at a time, headless Chrome 159',
};
await a.call('browser_navigate', { url: `${site.url}/small` });
const click = await series('browser_click', (i) => ({ target: { role: 'button', name: `Mở ${i % 10}` } }));
save('C59', 'click.json', { ...env, limits: 'median<=1000 p95<=1500', click }, round);
await a.call('browser_navigate', { url: `${site.url}/big` });
const p = await b.attach('/big');
const elements = await p.eval('document.querySelectorAll("*").length');
const snapshot = await series('browser_snapshot', () => ({}));
await a.call('browser_navigate', { url: `${site.url}/four` });
const parallel = [];
for (let k = 0; k < 5; k++) {
  const t = performance.now();
  parallel.push(
    await Promise.all(
      [1, 2, 3, 4].map(async (i) => {
        const r = await a.call('browser_click', { target: { role: 'button', name: `Bốn ${i}` } });
        return { i, err: r.isError, ms: Math.round(performance.now() - t) };
      }),
    ),
  );
  await sleep(300);
}
save(
  'C60',
  'snapshot-parallel.json',
  { ...env, limits: 'p95<=2000; first answer <= half of last', elements, snapshot, parallel },
  round,
);
console.log(
  JSON.stringify(
    {
      load: env.load,
      click: { ...click, all: undefined },
      elements,
      snapshot: { ...snapshot, all: undefined },
      parallel: parallel.map((r) => r.map((x) => x.ms + (x.err ? 'E' : ''))),
    },
    null,
    1,
  ),
);
await b.stop();
await srv.stop();
await site.stop();
process.exit();
