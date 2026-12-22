// Local seed data (R61): serves checkout.html on SEED_PORT and saves the "seed-checkout" scenario through a running
// `--http` server, so a dogfood / manual test starts with a page and a saved flow. Usage:
//   node deployment/local/seed/seed.mjs [mcpUrl=http://localhost:8765/mcp] [sitePort=8811]
// Keeps serving the page until Ctrl-C. Pass a bearer token with the MCP_TOKEN argument env if the server uses --token.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const here = new URL('.', import.meta.url);
const require = createRequire(new URL('../../../packages/server/package.json', import.meta.url));
const { Client } = await import(require.resolve('@modelcontextprotocol/sdk/client/index.js'));
const { StreamableHTTPClientTransport } = await import(
  require.resolve('@modelcontextprotocol/sdk/client/streamableHttp.js')
);

const [mcpUrl = 'http://localhost:8765/mcp', sitePort = '8811', token = ''] = process.argv.slice(2);
const page = readFileSync(new URL('checkout.html', here));
createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(page)).listen(
  Number(sitePort),
  '127.0.0.1',
);
const site = `http://127.0.0.1:${sitePort}/`;

const client = new Client({ name: 'seed', version: '0' });
const transport = new StreamableHTTPClientTransport(
  new URL(mcpUrl),
  token ? { requestInit: { headers: { authorization: `Bearer ${token}` } } } : {},
);
await client.connect(transport);
const r = await client.callTool({
  name: 'browser_scenario_save',
  arguments: {
    name: 'seed-checkout',
    description: 'Seed: fill and place the local checkout order',
    steps: [
      { action: 'navigate', params: { url: site } },
      { action: 'type', params: { target: { role: 'textbox', name: 'Name' }, text: '{{name}}' } },
      { action: 'select_option', params: { target: { role: 'combobox', name: 'Country' }, option: 'Japan' } },
      { action: 'set_checked', params: { target: { role: 'checkbox', name: 'I accept the terms' }, checked: true } },
      { action: 'click', params: { target: { role: 'button', name: 'Place order' } } },
      { action: 'wait_for', params: { state: 'text', text: 'Order placed' } },
    ],
    params: { name: 'customer name' },
    extract: "document.getElementById('done').textContent",
    overwrite: true,
  },
});
process.stdout.write(`seed site ${site}\nscenario: ${r.content.map((c) => c.text).join(' ')}\n`);
await transport.terminateSession().catch(() => {});
await client.close();
