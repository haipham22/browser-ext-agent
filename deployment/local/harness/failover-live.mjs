// Multi-session check against a running harness owner (D23 / D60). A stdio server joins as proxy and calls through it.
//   node deployment/local/harness/failover-live.mjs [port=8799]           owner killed -> the proxy must take over
//   SERVER_VERSION=9.9.9 node .../failover-live.mjs                        newer stdio peer: stays proxy of an --http owner
import { execSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const port = process.argv[2] ?? '8799';
const bin = fileURLToPath(new URL('../../../packages/server/bin/mcp.js', import.meta.url));
const p = spawn('node', [bin, '--port', port], { stdio: ['pipe', 'pipe', 'pipe'] });
const waiters = new Map();
const logs = [];
let buf = '';
let id = 0;
p.stdout.on('data', (d) => {
  buf += d;
  for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
    try {
      const m = JSON.parse(buf.slice(0, i));
      waiters.get(m.id)?.(m);
    } catch {
      // not a JSON-RPC line
    }
  }
});
p.stderr.on('data', (d) => logs.push(...String(d).split('\n').filter(Boolean)));
const rpc = (method, params) =>
  new Promise((r) => {
    const n = ++id;
    waiters.set(n, r);
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
  });
const call = async (name, args) => {
  const t = Date.now();
  const r = await rpc('tools/call', { name, arguments: args });
  const txt = r.result?.content?.[0]?.text ?? JSON.stringify(r.error);
  return `${name} ${Date.now() - t}ms ${r.result?.isError ? 'ERROR ' : ''}${txt.slice(0, 140).replace(/\n/g, ' ')}`;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await rpc('initialize', {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'failover', version: '1' },
});
p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
await sleep(1500);
console.log('1 via proxy:', await call('browser_tab_list', {}));
let ok = true;
if (!process.env.SERVER_VERSION) {
  execSync(`pkill -f 'bin/mcp.js --http --port ${port}'`);
  console.log('owner killed');
  ok = false;
  for (let i = 0; i < 20 && !ok; i++) {
    await sleep(1000);
    const r = await call('browser_tab_list', {});
    if (!r.includes('ERROR')) {
      console.log(`2 owner again after ${i + 1}s:`, r);
      ok = true;
    }
  }
  if (!ok) console.log('2 the proxy never took over');
} else {
  await sleep(4000);
  console.log('2 still a proxy:', await call('browser_tab_list', {}));
}
console.log(logs.filter((l) => /proxy|owner|listening|handover|took the port|connected/i.test(l)).join('\n'));
p.kill();
process.exit(ok ? 0 : 1);
