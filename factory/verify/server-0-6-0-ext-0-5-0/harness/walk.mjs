// Prepare step 2: one core flow by hand, start to end. Run twice to prove the reset works.
import { home, startServer, startChrome, startSite, mcpHttp, realPort } from './lib.mjs';
const g = 'walk';
home(g, { fresh: true });
const before = realPort();
const site = await startSite(18701, `${import.meta.dirname}/pages`);
const srv = await startServer(g, 18702, { args: ['--token'] });
const fs = await import('node:fs');
const token = fs.readFileSync(`${home(g)}/home/.config/browser-ext-agent/token`, 'utf8').trim();
const b = await startChrome(g, { cdpPort: 18703, serverPort: 18702 });
const out = [['popup', await b.enable({ token })]];
const a = mcpHttp(18702, { token });
await a.init();
const call = async (n, x) => (out.push([n, x, (await a.call(n, x)).text]), out.at(-1)[2]);
await call('browser_navigate', { url: `${site.url}/order.html` });
await call('browser_type', { target: { role: 'textbox', name: 'Tên khách' }, text: 'VT-Nguyễn Thị Ánh (Kho #2)' });
await call('browser_select_option', { target: { role: 'combobox', name: 'Kho' }, option: 'Kho TP. Hồ Chí Minh (#2)' });
await call('browser_click', { target: { role: 'button', name: 'Đếm' } });
await call('browser_console_logs', {});
await call('browser_click', { target: { role: 'button', name: 'Lưu đơn' }, expect: 'navigation' });
await b.disable();
await call('browser_snapshot', {});
out.push(
  ['server received', site.requests.filter((r) => r.url === '/submit')],
  ['log', srv.log.replaceAll(token, '<token>')],
);
console.log(JSON.stringify(out, null, 1));
const mine = [process.pid, srv.child.pid, b.child.pid].filter((p) => realPort().includes(`p${p}\n`));
console.log(
  'port 8765 touched by us:',
  mine.length > 0,
  '| listener unchanged:',
  before.split('\n')[0] === realPort().split('\n')[0],
);
await b.stop();
await srv.stop();
await site.stop();
process.exit();
