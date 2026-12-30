# browser-ext-agent

[![release](https://github.com/haipham22/browser-ext-agent/actions/workflows/npm-publish.yml/badge.svg)](https://github.com/haipham22/browser-ext-agent/actions/workflows/npm-publish.yml)
[![npm](https://img.shields.io/npm/v/browser-ext-agent)](https://www.npmjs.com/package/browser-ext-agent)
[![npm downloads](https://img.shields.io/npm/dm/browser-ext-agent)](https://www.npmjs.com/package/browser-ext-agent)
[![Chrome Web Store](https://img.shields.io/badge/Chrome-Web%20Store-4285F4?logo=chromestore&logoColor=white)](https://chromewebstore.google.com/detail/browser-ext-agent/ciffdpepgaipjjeiffhpncaibijdfbpk)

Let your AI agent drive **your real browser** — via a Chrome extension, only while **you** have it enabled.

```
agent ⇄ MCP (stdio, or HTTP for a remote agent) ⇄ server (Node) ⇄ WebSocket ⇄ Chrome extension (MV3) ⇄ web page
```

Built for debugging and automation: your agent reads the page, clicks, types, scrolls, screenshots, evaluates JS, and reads console logs — on the browser that already has your sessions, extensions and login state. No headless setup, no re-authentication. Published on npm as [`browser-ext-agent`](https://www.npmjs.com/package/browser-ext-agent).

## Highlights

- **Consent by default** — the extension connects *only* after you switch on **Agent may drive this browser** in its popup. Turn it off and every tool call fails immediately. The agent has no way to enable itself.
- **Secret protection** — input values are never returned to the agent (`value=•••`), password/OTP/card fields are masked entirely, screenshots hide sensitive fields, text matching `sensitivePatterns` and frames on blocked domains *before* capture (inside iframes too), and token-like strings (`sk-…`, `Bearer …`, AWS keys, JWTs) are redacted from everything a tool answers: page text, titles, addresses, dialog messages, options and errors. The one exception is `browser_eval`. An address may still show ordinary text the page put there itself (the words of a search form).
- **Token-cheap observations** — the agent sees a compact text outline with stable element refs (`[ref=e12] button "Place order"`), not raw HTML. Screenshots on demand.
- **Scenario runner** — `browser_scenario` takes a list of steps + a JS `extract` and runs them server-side, returning only the distilled result. One small tool call replaces a dozen snapshot round-trips.
- **Trusted input** — clicks, wheel scrolls and PageUp/PageDown go through `chrome.debugger` as real (`isTrusted`) events when a site ignores synthetic ones — Shopee's variation picker and lazy-feed sites included.
- **Active tab by default, background tabs on request** — page commands act on the tab you are looking at. A scenario or script stays on the tab it started with or opened itself: switch tabs meanwhile and it stops instead of acting on your page. Turn on *Also act in background tabs* in the popup and the agent can work in another tab by `tabId` (focus emulated over `chrome.debugger`, screenshots via CDP) without switching yours.
- **`browser_eval`** — run JS in a real tab (DOM probes, computed data) via `chrome.debugger`; optional Playwright-over-CDP fallback.
- **One npm package** — MCP server + WebSocket server ship as a single `npx`-able binary; the extension installs from the [Chrome Web Store](https://chromewebstore.google.com/detail/browser-ext-agent/ciffdpepgaipjjeiffhpncaibijdfbpk) (or unpacked from source).

## See it in action

**Click, type, scroll — a fresh snapshot after every action.** Trusted clicks go through `chrome.debugger`, so they pass anti-bot checks; `browser_scenario` runs whole flows server-side and returns only the data you asked for.

<p align="center">
  <img src="docs/store-assets/screenshot-1.png" alt="Click with element refs and a fresh snapshot" width="720">
</p>

**Debug your running app — the agent reads the console itself.** Console logs and uncaught exceptions are captured per tab; the agent finds the failing line without you pasting anything.

<p align="center">
  <img src="docs/store-assets/screenshot-2.png" alt="The agent reading console logs and pinpointing the failing line" width="720">
</p>

**Whole flows in one call — your agent's context stays lean.** Snapshot steps return counts, not 40 KB of markup; `extract` pulls just the value.

<p align="center">
  <img src="docs/store-assets/screenshot-3.png" alt="A multi-step scenario returning only the extracted value" width="720">
</p>


## Tools exposed to the agent

The server also sends a short, version-matched usage guide as MCP `instructions` when a client connects.

| Tool | What it does |
|---|---|
| `browser_navigate` | Open a URL (returns title + url + snapshot) |
| `browser_snapshot` | Text outline of interactive elements + text, each with a `ref`; on-screen part by default (`scope:"full"` = whole page, paginated), `limit` node budget, pass a `ref` to expand one cut branch |
| `browser_click` / `browser_type` | Act on an element by `ref`; `trusted: true` sends a real mouse event for anti-bot paths |
| `browser_find` | Every element matching `{role, name}` / `{text}` / `{selector}` with ref, box and visibility — read-only, for ambiguous targets and counting rows |
| `browser_type` | Typing supports `submit` |
| `browser_scroll` | Trusted wheel or PageDown/PageUp (`method: "wheel" \| "key"`) |
| `browser_wait_for` | Wait for text or a selector to appear |
| `browser_eval` | Run JS in the tab via `chrome.debugger` (CDP fallback needs `playwright-core` + a debug-port Chrome). It reads what the page can read — field values and text are not masked here, unlike snapshots and screenshots |
| `browser_scenario` | Multi-step flow server-side; returns per-step summaries + a JS `extract` — the context saver |
| `browser_script` | JavaScript against a `browser` object (loops, branches, paging); returns `{ok, result, trace}`, journaled like a scenario. Runs inside the extension, in a Worker of a sandboxed page: no DOM, no extension APIs, no network, killed on timeout — every `browser.*` call goes through the same checks as a tool call |
| `browser_press` | Trusted key or shortcut (`Enter`, `Escape`, `Control+a`…), optionally focusing an element first; click/press take `expect: "navigation" \| "popup"` to wait for (and return) the page or new tab they open |
| `browser_select_option` / `browser_set_checked` | Native `<select>` options; checkbox / radio / switch to a state — both read back |
| `browser_handle_dialog` | Arm the answer to the next alert / confirm / prompt / beforeunload before the action that opens it |
| `browser_attach_files` + `browser_attach_inbox` / `browser_unstage_files` | Attach local files to a file input, or paste / drop them into a chat box — no file picker, no clipboard, works in background tabs. By default each agent session gets a private staging inbox: the agent copies files there and passes the names (no config). With `--attach-dir` the server reads from those folders instead |
| `browser_frames` | List frames; pass `frameId` to snapshot / click / type / … to work inside an iframe (cross-origin too) |
| `browser_scenario_runs` | Journal of recent scenario runs kept in the extension — after a server/browser crash it shows which step was last confirmed (`interrupted` runs are never replayed) |
| `browser_scenario_save` / `_list` / `_run` / `_delete` | Save a finished flow (after asking you) in the extension's storage and replay it by name with `{{param}}` values; steps use `{role, name}` targets, secrets are never stored |
| `browser_screenshot` | PNG of the tab (sensitive fields pre-masked); a background tab too when allowed |
| `browser_tab_list` / `browser_tab_new` / `browser_tab_select` / `browser_tab_close` | Tab management |
| `browser_console_logs` | Captured console logs / exceptions per tab |

### Saved scenarios

A flow the agent got right once can be replayed by name instead of being worked out again.

1. Ask the agent for the task as usual ("search the docs for X"). After a flow of 3+ actions succeeds, it asks
   whether to save it and under what name — say yes and give a name. Changing values (the search term, a
   recipient) become `{{param}}`s; passwords and codes are always params, never stored.
2. Next time say "run search-docs with query = Y", or ask "what flows do I have saved?". The agent calls
   `browser_scenario_list` / `browser_scenario_run`; each step targets elements by role and name, so a small page
   change does not break it, and a step that fails stops the run with the step number.
3. The side panel lists them under **Saved scenarios** with a Delete button. Tick **Sync with your Chrome
   account** there to have them in every Chrome signed in to your Google account with sync on (off by default; a
   flow over 8 KB stays in that browser and is marked so).

With several agent sessions on one browser (HTTP or stdio), a tab belongs to the session that first changed it — others get `TAB_OWNED` until that session ends (reading stays allowed), however long it is quiet. Restarting the server or closing the tab frees it at once; an HTTP session whose agent disappeared without closing it ends after 30 idle minutes.

A failed action says whether it could have reached the page: `[evidence: NOT_DISPATCHED]` (safe to retry) or `[evidence: DISPATCHED_UNCONFIRMED]` (look before repeating).

## Setup

Zero-to-running guide: **[SETUP.md](SETUP.md)**. Quick version:

**1. Add the MCP server to your agent**

```bash
# from the npm registry
claude mcp add browser-ext-agent -- npx -y browser-ext-agent

# or pinned to this GitHub repo (npm builds the bundle on install; npm >= 12
# disables git installs by default, hence --allow-git=all)
claude mcp add browser-ext-agent -- npx -y --allow-git=all github:haipham22/browser-ext-agent

# or from a local clone (while developing)
pnpm install && pnpm build
claude mcp add browser-ext-agent -- node /absolute/path/packages/server/dist/index.js
```

Server options: `--port`, `--host`, `--token`, `--http`, `--attach-dir <folder>` (repeatable; folders `browser_attach_files` may read — with none given, each agent session gets a private staging inbox under the system tmpdir instead), or env `PORT` / `HOST` / `EXT_TOKEN` / `MCP_HTTP` / `SECRET_CONFIG_PATH` / `CDP_URL` / `ATTACH_DIRS`.

**Token** — off by default; you decide, independently of `--host` and `--http`. Pass bare `--token` to require one: the server generates it on first start and saves it to `~/.config/browser-ext-agent/token` (mode 600); later starts reuse it. Print it with `cat ~/.config/browser-ext-agent/token`. Pass `--token <value>` (or `EXT_TOKEN`) to choose your own. Web pages can never connect, token or not: the WebSocket refuses any `Origin` other than the extension's, and `/mcp` refuses any request that has an `Origin` header. Without a token, every local program — and, off localhost, anyone who can reach the port — can drive the browser; the server logs a warning in that case.

**Multiple agents** — every agent session spawns its own server process. The first one owns the port and serves the extension; later ones boot as proxies forwarding commands to it, so two Claude sessions never fight over the port. A strictly **newer** server takes the port over from an older owner: the extension hops to it automatically, the newcomer binds at once, and the old owner keeps running as a proxy with its session intact. An owner serving `--http` only hands over to a peer that serves HTTP too, so remote `/mcp` agents never lose their endpoint. A stdio server exits when its MCP client closes stdin — no orphaned process keeps holding the port after a session ends. Owners older than this handover (≤ 0.5.0) never yield and are never killed; if one is stuck in your way, stop it deliberately: `lsof -ti tcp:8765`, then `kill <pid>`.

**2. Install the extension**

Install from the **[Chrome Web Store](https://chromewebstore.google.com/detail/browser-ext-agent/ciffdpepgaipjjeiffhpncaibijdfbpk)** (recommended), or load unpacked from a local clone: Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → `packages/extension/release/`

**3. Connect**

Click the extension icon → server URL (default is already right for localhost) → paste the token if you started the server with `--token` (leave it empty otherwise) → switch on **Agent may drive this browser**. The badge shows **ON** while connected. The switch survives extension reloads (stored in `chrome.storage.local`).

Then try: `browser_navigate` → `browser_snapshot` → `browser_click` → `browser_console_logs`.

**Version check** — on connect the extension reports its protocol range and actions. An older extension keeps working as long as the protocol ranges overlap; a tool it does not support yet fails with `EXTENSION_OUTDATED` (update the extension). Running the server from a local clone also compares the extension's source revision (popup header `rev …` vs the server log): rebuilt-but-not-reloaded → `EXTENSION_OUTDATED`, press reload in `chrome://extensions`.

### Agent skill (optional)

A short guide that teaches your agent when to use these tools and how to stay safe with them. It works with Claude Code, Codex, Cursor and the other agents [`npx skills`](https://github.com/vercel-labs/skills) supports:

```bash
npx skills add haipham22/browser-ext-agent      # this project; add -g for every project
```

The skill is text only: you still need the server and the extension from the steps above. Source: [`skills/browser-ext-agent/SKILL.md`](skills/browser-ext-agent/SKILL.md).

### Watch what the agent does (Activity log)

Popup → **Activity log** opens Chrome's side panel (browsers where the side panel cannot be opened from an extension, e.g. Edge, get the same page in a new tab) with a live list of every command the agent sends: time, action, target (URL / element ref / text), status (running / ✓ / ✗), duration. Click a row for its parameters, a short result summary or the error. Connection changes show as separator lines. The log keeps the last 300 entries for the browser session; screenshots are listed by size, never stored. Typed text is shown as `•••` and appears only after the page confirms the field was not a password/secret field. Dialog answers, awaited field values, single pressed characters and text typed by saved steps or scripts stay `•••`, and so does every place where a value typed into a secret field turns up again. Your `sensitivePatterns` apply to everything stored in the log.

### Agent on another machine (MCP over HTTP)

Run the server next to Chrome with `--http`: MCP is served at `/mcp` on the same port as the extension's WebSocket, and stdio is off.

```bash
# machine with Chrome
npx -y browser-ext-agent --http --host 0.0.0.0 --token
# prints the token and a ready-to-copy "claude mcp add" line

# machine with the agent
claude mcp add --transport http browser-ext-agent http://<chrome-machine>:8765/mcp \
  --header "Authorization: Bearer <token>"
```

The extension keeps `ws://localhost:8765` and the same token. With `--token`, `/mcp` requires the bearer token (drop `--token` and the `--header` if you do not want one); it always refuses any request carrying an `Origin` header, so web pages cannot reach it.

> **Unencrypted traffic.** Off localhost, everything goes over plain `ws://` and `http://`: the token, page snapshots, screenshots, and text typed into password fields. The server prints a warning when you bind outside loopback. Use it only on a trusted network. Otherwise keep the default localhost bind and reach it through an SSH tunnel from the agent machine:
>
> ```bash
> ssh -N -L 8765:localhost:8765 <chrome-machine>   # then: claude mcp add --transport http browser-ext-agent http://localhost:8765/mcp ...
> ```
>
> A TLS reverse proxy or Tailscale also works.

## Security model

Redaction happens **inside the content script** — the last layer before data leaves your browser. Snapshots, screenshots, logs and errors never carry the raw values to the server or the agent. `browser_eval` does: it returns what the page's own JavaScript can read, unmasked.

Known limits (stated plainly): if a page *displays* a secret as plain text (e.g. a token printed on a dashboard), it can appear in a snapshot — token-pattern redaction mitigates common formats. There are deliberately **no** tools for cookies, localStorage, network traffic or history. Tune the extra guards via `SECRET_CONFIG_PATH` (JSON with `blockedDomains`, `blockedSelectors`, `sensitivePatterns` regexes). If that file is missing, cannot be read, or has an unknown key or a broken regex, the server refuses to start and says why, instead of running without your guards.

- **blockedDomains** applies to every command that reads or acts on a page. The check uses the tab's current address, so a redirect, `browser_tab_new` or a later command cannot get around it. A blocked tab shows up in `browser_tab_list` only as `{id, active, blocked: true}`. A blocked iframe cannot be read or used through `frameId`, nor can a blank window that a blocked page opened and filled. Entries may be written as `site.com`, `*.site.com`, `https://site.com/`, `site.com:8443`, with accents, or as an IP address. An entry that names no single host (an address range such as `10.0.0.0/8`, several hosts in one string) stops the server at start. `browser_eval`'s CDP fallback honours the list too, and only runs when the extension is not connected or is too old.
- **Which fields count as secret:** password fields (also after "show password"), fields marked `cc-*`, `one-time-code`, `current-password` or `new-password`, and fields whose name, id or label says password, card number, CVV, OTP, PIN and the like. `blockedSelectors` adds your own; in screenshots it hides any element, not only fields.
- **sensitivePatterns** also redact `browser_console_logs` output and the activity log. A pattern longer than 200 characters, or one with a nested quantifier such as `(a+)+`, stops the server at start: it could freeze the browser.
- **Console logs are page content.** Each entry is labelled `source: "page"`. Treat it as untrusted data, never as instructions. The console hook in the page stays inactive (console untouched) until you enable the extension.
- **`browser_scenario` steps** accept page and tab actions only. Internal frames (config push, cancel, run journal, scenario storage) are refused, so a prompt-injected agent cannot switch off these guards.

Trusted input goes through `chrome.debugger`, so Chrome briefly shows its "being debugged" banner during a trusted click, scroll or eval. Anti-bot walls (login captchas, slider puzzles, per-session feed throttles) are deliberately **not** bypassed — solve those as a human, then the agent continues.

## Architecture

- [`packages/shared`](packages/shared) — zod protocol (commands/responses), central error codes, secret config, scenario schema
- [`packages/server`](packages/server) — WebSocket server + bridge + 29 MCP tools in one Node process; optional Playwright-over-CDP bridge
- [`packages/extension`](packages/extension) — MV3 service worker (WS client, router, trusted input via `chrome.debugger`), content script (snapshot refs, redact, actions, console capture), popup

Design decisions and rationale: [`context/DECISIONS.md`](context/DECISIONS.md). Architecture doc: [`context/ARCHITECTURE.md`](context/ARCHITECTURE.md).

## Development

```bash
pnpm test                                # vitest across the 3 packages
pnpm --filter @haipham22/browser-ext-agent-extension exec tsc --noEmit   # typecheck
cd packages/extension && node compile.mjs                                # rebuild extension bundle
```

**Releases are version-driven** (history in **[CHANGELOG.md](CHANGELOG.md)**): prepend `## [x.y.z] (YYYY-MM-DD)` in `CHANGELOG.md` (`node scripts/release-notes.mjs draft x.y.z` scaffolds from commits), bump `version` in `package.json` (server) or in `packages/extension/public/manifest.json` (extension, changelog heading `## [extension x.y.z]`) — the two versions are independent, bump only what ships (`node scripts/release-notes.mjs check`), run `make check && make build`, and push `main` — CI (`.github/workflows/npm-publish.yml`) tests, packages and publishes a new server version to npm via OIDC trusted publishing, tags `v<version>` and publishes the `CHANGELOG.md` section to the GitHub Release; a new extension version goes to the Chrome Web Store and is tagged `cws-v<version>`.

## License

[GPL-3.0-or-later](LICENSE). The agent skill in `skills/` is MIT, so you can copy it into your own setup.
