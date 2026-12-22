# SETUP — from clone to running

Zero to your agent driving your browser: ~5 minutes.

## Prerequisites

| Need | Notes |
|---|---|
| Node.js ≥ 20 | [nodejs.org](https://nodejs.org) or `mise use node@20` |
| pnpm ≥ 9 | `corepack enable` (bundled with Node) or `npm i -g pnpm` |
| Chrome / Edge / Brave | Recent build (MV3 service worker + WebSocket keep-alive needs Chrome ≥ 116) |
| Claude Code (or any MCP client) | So the agent can call the tools |

## 1. Clone, install, compile

```bash
git clone https://github.com/haipham22/browser-ext-agent.git
cd browser-ext-agent
pnpm install
pnpm build                       # typecheck + bundle the server into packages/server/dist/
cd packages/extension && node compile.mjs   # bundle the extension into packages/extension/release/
cd ../..
```

## 2. Install the extension in Chrome

**From the Chrome Web Store (recommended):** install [Browser Ext Agent](https://chromewebstore.google.com/detail/browser-ext-agent/ciffdpepgaipjjeiffhpncaibijdfbpk) directly (skip step 1 if using `npx -y browser-ext-agent`).

**Or load unpacked (local development):**

1. Open `chrome://extensions`
2. Toggle **Developer mode** (top right)
3. **Load unpacked** → pick the `packages/extension/release/` folder
4. (Recommended) Pin the extension to the toolbar

## 3. Run the server

```bash
node packages/server/dist/index.js
```

Expected log (stderr): timestamped lines such as `07:53:05 INFO  listening ws=ws://localhost:8765 mcp=stdio` and `MCP ready transport=stdio`, then — when started from a terminal or with `--http` — a block listing the Server URL + token for the extension and the `claude mcp add` command for agents (with this machine's LAN IPs when bound to `0.0.0.0`). `extension connected` / `connection rejected: wrong token` / `agent connected` lines follow as clients come and go; `refused a WebSocket from origin …` means a web page tried to connect and was blocked. Bound outside loopback, the server also warns that traffic is unencrypted: use a trusted network, or an SSH tunnel (`ssh -N -L 8765:localhost:8765 <host>`) with the default localhost bind.

No token by default (D59). Add `--token` to require one: the first start generates it and saves it to `~/.config/browser-ext-agent/token`; later starts reuse it. Show it with `cat ~/.config/browser-ext-agent/token` — you paste it into the extension once.

Different port/bind:

```bash
node packages/server/dist/index.js --port 9000              # different port
node packages/server/dist/index.js --host 0.0.0.0 --token           # browser on another machine (auto token)
node packages/server/dist/index.js --host 0.0.0.0 --token <secret>  # ...or choose your own token
node packages/server/dist/index.js --http --host 0.0.0.0 --token    # agent on another machine: MCP at http://<host>:8765/mcp
node packages/server/dist/index.js --sandbox                         # also offer browser_script (agent JS in a locked-down child process, Node >= 22.13)
```

Env equivalents: `PORT`, `HOST`, `EXT_TOKEN`, `MCP_HTTP` (see `deployment/.env.example`); `--sandbox` is flag-only (D75) and a proxy server (D23) offers `browser_script` only if it was itself started with `--sandbox`. `--token`, `--host` and `--http` are independent: any combination runs; without a token the server only logs a warning.

## 4. Connect the extension to the server

Click the **Browser Ext Agent** icon in the toolbar:

- **Server URL**: keep the default `ws://localhost:8765` (change it if the server runs on another machine)
- **Token**: paste the server's token if it runs with `--token` (`cat ~/.config/browser-ext-agent/token`); leave empty otherwise
- Press **Enable** → badge shows **ON** when connected

> The extension is OFF by default. The agent cannot enable itself — by design, you are the gatekeeper.

## 5. Register the MCP server with your agent

From the npm registry (no clone needed):

```bash
claude mcp add browser-ext-agent -- npx -y browser-ext-agent
```

Or pinned to the GitHub repo — npm builds the self-contained bundle `packages/server/bin/mcp.js` on install via the `prepare` script, so the first run is slower. npm >= 12 refuses git installs by default (`EALLOWGIT`), hence `--allow-git=all`:

```bash
claude mcp add browser-ext-agent -- npx -y --allow-git=all github:haipham22/browser-ext-agent
```

Or from your local clone (useful while developing the server):

```bash
claude mcp add browser-ext-agent -- node /absolute/path/to/browser-ext-agent/packages/server/dist/index.js
```

## 6. Try it

In the agent session, call the tools in order:

```
browser_navigate  { "url": "https://example.com" }
browser_snapshot  {}
browser_click     { "ref": "e12" }        # ref comes from the snapshot
browser_console_logs {}
```

Real-world prompt example: *"Open news.ycombinator.com and list the newest stories"* — the agent will navigate → snapshot (paging through if the page is long) → read.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Tool returns `extension is not connected` | Server not running, or wrong URL/token in the popup — fix it, then Enable again |
| Tool returns `extension is turned off` | Open the popup, press **Enable** |
| Extension missing after Load unpacked | Check step 1 (does `release/manifest.json` exist?); note Google Chrome branded ≥137 blocks the `--load-extension` CLI flag — the UI button ("Load unpacked") is unaffected |
| Badge OFF despite Enable | Server isn't listening on that port — check the step-3 log |
| Snapshot footer shows `(... of N entries — next page ...)` | Long page — call `browser_snapshot {offset: <number from the footer>}` |
| Want to block sensitive domains | Create a JSON config (`blockedDomains`, `blockedSelectors`, `sensitivePatterns`) and start the server with `SECRET_CONFIG_PATH=/path/to/file.json` |

## Tests / development

```bash
pnpm test                                   # 16 unit tests
pnpm --filter @haipham22/browser-ext-agent-extension exec tsc --noEmit   # typecheck
cd packages/extension && node compile.mjs --watch  # rebuild the extension on change
pnpm dev:server                             # run the server from TS with auto-restart
```

Architecture: [`context/ARCHITECTURE.md`](context/ARCHITECTURE.md) · Design decisions: [`context/DECISIONS.md`](context/DECISIONS.md) · License: [MIT](LICENSE)
