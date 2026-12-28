// Plays the agent: runs [[tool, args], ...] from a JSON file over the real /mcp endpoint and prints each answer.
//   node deployment/local/harness/run-calls.mjs <calls.json> [maxChars=1500] [port=8799]
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../../packages/server/package.json', import.meta.url));
const { Client } = await import(require.resolve('@modelcontextprotocol/sdk/client/index.js'));
const { StreamableHTTPClientTransport } = await import(
  require.resolve('@modelcontextprotocol/sdk/client/streamableHttp.js')
);

const [file, maxArg = '1500', port = '8799'] = process.argv.slice(2);
const max = Number(maxArg);
const out = (s) => process.stdout.write(s + '\n');
const c = new Client({ name: 'harness', version: '0' });
await c.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`)));
let failed = 0;
for (const [name, args] of JSON.parse(readFileSync(file, 'utf8'))) {
  const t = Date.now();
  try {
    const r = await c.callTool({ name, arguments: args ?? {} }, undefined, { timeout: 60000 });
    const text = r.content.map((x) => x.text ?? `[${x.type}]`).join('\n');
    if (r.isError) failed++;
    out(`=== ${name} ${JSON.stringify(args)} (${Date.now() - t}ms)${r.isError ? ' ERROR' : ''}\n${text.slice(0, max)}`);
  } catch (e) {
    failed++;
    out(`=== ${name} THREW ${e.message}`);
  }
}
await c.close();
out(`--- ${failed} call(s) answered an error`);
