## [extension 0.6.0] (2026-12-28)

Security release for the Chrome Web Store; no new permission. Update as soon as the store offers it. Works with server 0.6.0; use server 0.7.0 to get every fix.

### 🚀 Features

* **scenarios:** saved scenarios can follow your Chrome account, off until you switch it on in the side panel (`D116`)

### 🐞 Bug Fixes

* **security:** screenshots mask secret fields in every frame, dialog and closed shadow root, and give no picture when the page changes meanwhile (`D121`, `D126`)
* **security:** a password field stays secret after "show password"; payment and one-time-code fields are recognised by name and label too (`D121`)
* **security:** titles, dialogs, addresses, console lines and error texts are cleaned of secrets like the rest of an answer (`D120`)
* **security:** the activity log and saved flows no longer keep typed secrets. A saved flow with literal text under a CSS selector is now refused: use a `{{param}}` or a role + name target (`D122`, `D126`)
* **security:** the block list also covers blank, `blob:` and embedded pages, and an eval on a page that moved (`D123`, `D127`)
* **sessions:** a tab stays with its agent until the session ends, and is free at once when the server goes away (`D124`, `D128`)
* **script:** a script can no longer freeze Chrome with a flood of messages; `console` is not available in it, use `log()` (`D125`, `D129`)
* **dialogs:** "Leave site?" and an alert while a page loads are reported at once instead of after 15 to 30 seconds; a page can no longer fake a dialog to lock the agent out; no click runs later when you close a dialog (`D131`)
* **actions:** a click sent just as you switch tabs no longer lands on the other tab; a tab that closes meanwhile is reported as such (`D132`)
* **actions:** a click that leads to a dead server is an error, not a successful navigation; a blocked pop-up says how to open it (`D62`)
* **scenarios:** names may use letters of any language, and script calls are checked like single tool calls (`D134`)
* **redaction:** ordinary texts standing next to each other are no longer blanked as one key (`D137`)
* **popup:** an address that can never work is refused; typing a new address connects once, not twice
* **side panel:** the focused row stays visible when moving up with the keyboard
* **popup:** the background-tabs switch is greyed out while the agent is off (`D115`)

## [0.7.0] (2026-12-28)

Security release. Works with the store extension 0.5.0; most of the masking fixes are in extension 0.6.0.

**Upgrade notes:** the file in `SECRET_CONFIG_PATH` is now checked strictly. A missing or broken file, an unknown key, an invalid pattern, or a `blockedDomains` entry that is not one host (an address range such as `10.0.0.0/8`, a list, a regex) stops the server at start, with the reason on stderr. Before, the server started without the block.

### 🐞 Bug Fixes

* **security:** a mistake in the secret config stops the server instead of switching the block list off (`D123`, `D127`)
* **security:** `blockedDomains` entries are read the way people write them: full URL, `*.`, accents, IPv6 (`D123`)
* **sessions:** stdio agents sharing one server no longer act on each other's tabs, and a tab is not left locked behind an older server (`D124`, `D128`)
* **connection:** `127.0.0.1` works on a Mac too, not only `localhost` (`D133`)
* **upgrade:** agents already running keep working when a newer server takes the port. Restart agents still running 0.6.0 or older once (`D133`)
* **docker:** the image reports its real version, and a newer server beside it no longer cuts both off (`D133`)
* **startup:** a port used by another program is named, and "running" is printed only when it is true (`D133`)
* **scenarios:** step values are checked like single tool calls; names may use letters of any language (`D134`)
* **redaction:** ordinary names such as `desk-lamp-adjustable-…` are no longer blanked as API keys (`D135`)
* **attach:** an inbox folder replaced by a link is refused
* **errors:** clearer messages: code once, with advice; the value you typed; what a script threw

## [extension 0.5.0] (2026-12-23)

Extension release for the Chrome Web Store. Adds the `offscreen` permission, used only to host the sandbox page of `browser_script`. Use it with server 0.6.0 or newer to get every feature below.

### 🚀 Features

* **script:** run the agent's own script in a sandbox page with no extension APIs and no network (`D76`)
* **find:** list every element matching a role, name, text or selector, and say which ones are covered (`D64`, `D97`)
* **snapshot:** show what is on screen first, with markers for what was left out, including inside scrolling boxes (`D61`, `D77`, `D98`, `D104`)
* **actions:** wait for the page or popup an action opens (`D62`, `D72`)
* **sessions:** each agent session keeps its own tabs and does not steal focus from another (`D70`, `D103`)
* **console:** capture messages from page load while the extension is enabled (`D96`)
* **touch:** clicks send the full press sequence, and taps on touch pages (`D107`)

### 🐞 Bug Fixes

* **security:** more secrets hidden in screenshots, snapshots, saved flows and the side panel, including inside shadow roots (`D80`, `D99`, `D108`)
* **debugger:** a dismissed "being debugged" banner is respected instead of coming back (`D69`)
* **navigation:** a page that does not load is reported as an error (`D85`)
* **actions:** an input is never sent twice, and stays on the tab it was meant for (`D86`, `D94`, `D95`)
* **popup:** a changed server address applies at once, and a rejected token no longer flashes "connected" (`D85`, `D93`)

### ⚡ Performance Improvements

* **actions:** shorter wait after a click, and the snapshot comes back with the action (`D92`, `D106`)

## [0.6.0] (2026-12-23)

**Upgrade notes:** works with the store extension 0.4.2. Items marked † need the next extension release: with 0.4.2 `browser_find` and `browser_script` answer `EXTENSION_OUTDATED` and `expect` is ignored. Tool inputs are now strict: an unknown parameter is refused instead of ignored.

### 🚀 Features

* **script:** `browser_script` † runs the agent's own JavaScript (loops, conditions) in the extension's sandbox page, with no extension APIs and no network (`D63`, `D76`)
* **find:** `browser_find` † lists every element matching a role, name, text or selector (`D64`)
* **snapshot:** `browser_snapshot` takes `scope` — what is on screen (default) or the full page † (`D61`)
* **actions:** `expect: "navigation" | "popup"` † on click, press and type returns the page or popup that opened (`D62`, `D72`)
* **errors:** a failed action says whether it was dispatched, so the agent knows if a retry is safe (`D65`)
* **mcp:** usage instructions matching the server version are sent when an agent connects (`D66`)
* **sessions:** two agents no longer act on each other's tabs † (`D70`, `D103`, `D105`)
* **inputs:** unknown tool, scenario-step and script-call parameters are refused with the accepted names (`D81`, `D91`)
* **eval:** `browser_eval` returns at most 20,000 characters and says how to page through the rest (`D90`)

### 🐞 Bug Fixes

* **security:** a server bound to loopback refuses requests whose `Host` is not local, which blocks DNS rebinding (`D89`)
* **server:** malformed peer frames no longer crash the server, and sessions left behind by agents are reclaimed (`D73`, `D101`)
* **scenario:** runs stay on the tabs they started on and report an unknown outcome instead of repeating an input (`D86`, `D87`)

### ⚡ Performance Improvements

* **actions:** an action and its snapshot take one round trip †, so parallel calls answer as they finish (`D106`)

### ♻️ Code Refactoring

* **server:** split long files into tested modules; owner failover, tool handlers and logging have unit tests (`D109`, `D111`)

### 👷 CI

* **checks:** ESLint and Prettier in `make check`, and every pull request runs it with the store gate (`D67`, `D88`, `D112`)

## [0.5.1] (2026-12-21)

### 🚀 Features

* **server:** exit when the MCP client closes stdin — a stdio server now watches stdin `end`/`close` and runs its shutdown path, so a dead Claude Code session no longer leaves an orphaned process holding port 8765 for days; `--http` daemons (stdin closed from the start) are unaffected (`D60`)
* **server:** version handshake + port handover between servers — peers advertise `?role=peer&version=&http=`, the owner answers with an `owner_version` ack and yields the port to a strictly newer peer (checked after the token check): the extension socket is closed with `1012` and reconnects to the newcomer, the peer is closed with `4002` and binds the released port at once, and the old owner converts itself to a proxy ~1 s later with its MCP session alive; `--http` owners only yield to peers that serve `/mcp` too, equal or older versions never yield, and an owner older than the handshake (≤ 0.5.0) is never killed — the newer peer logs one-time `lsof`/`kill` guidance instead (`D60`)

### 🐞 Bug Fixes

* **server:** report the port owner's token rejection (close `4001`) once with fix guidance and a `lsof`/`kill` hint instead of a busy retry loop — a token-mismatched proxy backs off to 30 s and only re-dials to take the port if the owner dies (`D59`, `D60`)

## [0.5.0] (2026-12-21)

### 🚀 Features

* **server:** token is now off by default and only enabled with `--token` — bare `--token` / `EXT_TOKEN=auto` keeps the generated + persisted token (`~/.config/browser-ext-agent/token`), `--token <value>` / `EXT_TOKEN=<value>` uses that value; `--token`, `--host` and `--http` are independent (the "`--token off` only on localhost" refusal is gone), a token-less non-loopback bind only logs a WARN. **Upgrade note:** if you run `--http --host 0.0.0.0` (or any remote setup) without `--token`, add `--token` to keep `/mcp` and the WebSocket authenticated. The Docker image presets `EXT_TOKEN=auto`, so containers keep requiring a token (`D59`)

### 🐞 Bug Fixes

* **server:** resolve inbox symlink in `unstageFiles` on macOS

### ♻️ Code Refactoring

* **quality:** resolve remaining SonarQube code smells across packages

### 📚 Documentation

* add Chrome Web Store listing link to README and SETUP

## [0.4.2] (2026-12-18)

### 🐞 Bug Fixes

* **security:** support `host:port` rules in `blockedDomains` (`isBlockedUrl`, honoring default ports `80`/`443` while host-only rules keep blocking all ports) and guard `browser_tab_select` / `browser_tab_close` against blocked domains so agents cannot focus or close protected tabs (`D58`)
* **mcp-http:** synthesize MCP `notifications/cancelled` when an HTTP client disconnects mid-request so `extra.signal` immediately cancels in-flight extension waits and interrupts running scenarios, and return `413 Payload Too Large` instead of resetting TCP on `>1 MB` request bodies (`D58`)
* **cli:** handle `--help` / `-h` cleanly (print full options + env vars and exit `0` instead of booting a live server) and report unknown flags without a raw Node stack trace (`D58`)
* **security:** replace nested-quantifier ReDoS guard regex with an O(n) linear scanner in `content/redact.ts`, harden `bearerOk` and `CONV_RE` against backtracking, parse `ws` `RawData` safely for `ArrayBuffer`/`Buffer[]`, and resolve absolute `git` paths in `scripts/release-notes.mjs`
* **extension-ui:** fix popup & sidepanel accessibility and narrow-viewport layout — add `pointer-events: none` on `.slider`, visible `:focus-visible` outlines on switches, light + dark WCAG AA contrast, `ws://`/`wss://` URL validation with auto-reconnect on change, 2-row `Saved scenarios` cards (zero horizontal overflow and on-screen `Delete` button at `320px`), clean empty/filter states, and disabled `Clear` when empty (`D58`)

### ♻️ Code Refactoring

* **mcp / quality:** migrate all 27 MCP tool registrations from deprecated `server.tool()` to `server.registerTool()` and `z.url()`, use `localeCompare` in scenario param sorting, reduce cognitive complexity below 15 across `shared`/`server`/`extension`/`scripts`, and add DOM unit tests for `snapshot`, `wait`, `actions`, and `controls`

## [0.4.1] (2026-12-15)

### 🚀 Features

* **attach:** default file attach to a per-session staging inbox instead of "empty = off" — each MCP session gets a private inbox under `<tmpdir>/mcp-attach-dir/<session-hash>/` (copy files there, pass the names; `browser_attach_inbox` returns the path, `browser_unstage_files` cleans up, inboxes die with the session or after 24h idle, other sessions' inboxes are unreachable); `--attach-dir` / `ATTACH_DIRS` keep the D52 allowlist behavior and `ATTACH_DISABLED` is removed (`D53`)

### 👷 CI

* **release:** decouple server (npm) and extension (CWS) release versions — `release-notes.mjs check` returns the server version, the cws job dedupes on a `cws-v<x.y.z>` tag, so a manifest bump no longer forces a server release and vice versa (`D55`)

## [0.4.0] (2026-12-11)

### 🚀 Features

* **attach:** add `browser_attach_files` tool and `attach_files` page action to read local files from server-allowlisted folders (`--attach-dir` repeatable / `ATTACH_DIRS`, default off → `ATTACH_DISABLED`) and deliver them to `<input type="file">`, synthetic `paste` (`ClipboardEvent`), or `drop` (`DragEvent`) targets with zero agent context cost, background-tab support, and `attach_files` scenario steps storing `paths` / `{{param}}` only (`R10`, `D52`)

### 🐞 Bug Fixes

* **attach:** open attachments with `O_RDONLY | O_NOFOLLOW`, verify `fh.stat()` (plus `/proc/self/fd` `realpath` re-check on Linux) and post-read byte caps (`≤10` files, `≤10 MiB` each, `≤20 MiB` total) without echoing resolved paths, catch malformed base64 in `content/attach.ts`, avoid double `resolveElement` in `auto` mode, and require `target` on saved `attach_files` scenario steps (`D52`)
* **server:** refuse WebSocket upgrades (`403`) from non-extension browser `Origin` headers even with `--token off`, compare extension tokens with `timingSafeEqual`, lower `maxPayload` to 32 MiB, block tool/peer access to internal `apply_config` / `cancel` frames, restrict `browser_scenario` steps to `SCENARIO_STEP_ACTIONS`, preserve per-step `tabId`, and return `EXTENSION_OUTDATED` when an older port owner rejects an unknown peer action (`D50`, `D52`)
* **server:** restrict `browser_eval` Playwright CDP fallback to `EXTENSION_NOT_CONNECTED` / `EXTENSION_OUTDATED` while enforcing `blockedDomains`, dial the port owner's actual bind host in peer-proxy mode with `2s..30s` backoff (max 8 attempts) and immediate in-flight rejection on disconnect, warn on unencrypted off-loopback binds (`ssh -L` guidance), and cap `/mcp` HTTP sessions at 32 with 30-minute idle expiry (`D51`)
* **extension:** enforce `blockedDomains` across all page-touching commands (`url` + `pendingUrl`), post-redirect `navigate`, `tab_new`, `tab_list` (`{id, active, blocked: true}`), and content-script frames (`[blocked domain]` iframe `src`); pass secret config inline with every `PageCommand` and lock `chrome.storage.session` back to `TRUSTED_CONTEXTS`; redact `console_logs` (`source: "page"`) and hook MAIN-world console only while enabled; mask typed text in the activity log until verified non-sensitive; guard `sensitivePatterns` against ReDoS (`≤200` chars, no nested quantifiers, `100k` input cap); and bundle content scripts as IIFE to prevent MAIN-world global collisions (`D49`)
* **docs:** serve the privacy policy at canonical `/privacy-policy.html` with pretty-URL redirect for Chrome Web Store validation and log `<all_urls>` host-permission rationale (`D47`, `D48`)

### ♻️ Code Refactoring

* **mcp / extension:** split `packages/server/src/mcp/tools.ts` (`element-tools.ts`, `tool-helpers.ts`), `scenario-tools.ts` (`scenario-runner.ts`), and `packages/extension/src/background/activity-log.ts` (`activity-log-params.ts`) under 200 lines per module, add root `Makefile` (`build`, `test`, `check`), and translate remaining source comments to English

## [0.3.0] (2026-12-10)

### 🚀 Features

* **targets:** add semantic element targets (`{role, name, text, exact}` and `{selector}`) across open shadow DOM for `click`/`type` and controls, sharing role/name resolution with snapshot outlines and failing ambiguous matches with `AMBIGUOUS_TARGET` (`R1`, `D37`)
* **actions:** add pre-click scroll-into-view and visibility/enabled/occlusion checks (`ELEMENT_NOT_VISIBLE`, `ELEMENT_DISABLED`, `ELEMENT_OBSCURED`), `contenteditable` typing, and 50ms value read-back verification (`exact` / `reformatted` / `TYPE_VERIFY_FAILED`) (`R2`, `D34`)
* **wait:** expand `browser_wait_for` with `attached`, `visible`, `hidden`, `absent`, `enabled`, `value`, `text`, and `url` states (100ms polling, up to 25s) and structured `WAIT_TIMEOUT` errors (`R3`, `D38`)
* **queue:** add per-tab serial command lanes in the service worker and `cancel {id}` propagation on MCP request abort or server timeout (`COMMAND_CANCELLED`) (`R4`, `D35`)
* **background-tabs:** add opt-in *"Also act in background tabs"* popup toggle enabling CDP focus emulation (`Emulation.setFocusEmulationEnabled`) for background input and `Page.captureScreenshot` without switching the active tab (`R5`, `D46`)
* **controls / dialogs / frames:** add `browser_press` (trusted CDP key combos), `browser_select_option`, `browser_set_checked`, one-shot `browser_handle_dialog` (with `DIALOG_OPEN` fast-fail on unarmed dialogs), `browser_frames` + cross-origin `frameId` routing, and a shared ref-counted `debugger-pool` (`R6`, `D43`)
* **handshake:** send extension `capabilities` frame on WebSocket open with protocol-range compatibility, per-action gating, and local `implementationRevision` rebuild detection (`EXTENSION_OUTDATED`) (`R7`, `D41`)
* **scenarios:** add `browser_scenario_save`, `_list`, `_run`, and `_delete` stored in `chrome.storage.local` with `{{param}}` placeholders, side-panel management, and 3-layer secret refusal (`SCENARIO_SECRET_VALUE`) (`R8`, `D33`, `D42`)
* **scenario-runs:** keep a 20-run checkpointed journal in extension storage (`browser_scenario_runs`) recording per-step `intent` / `ok` / `failed` states and `lastConfirmedStep`, cancelling orphaned commands on socket loss (`R9`, `D44`)

### 🐞 Bug Fixes

* **extension:** stop probing for navigation after the 2s post-click/type grace window unless a navigation started, cutting non-navigating action latency from ~12s to ~2s (`D36`)

### 👷 CI

* **build / docker:** stop committing generated `packages/server/bin/mcp.js` (build via root `prepare` / `pnpm -r build` and block hand edits via `.claude` hook) and upgrade Docker builder/runtime stages to `node:24-alpine` (`D39`, `D40`, `D45`)

## [0.2.2] (2026-12-09)

### 🚀 Features

* **server:** add ISO-timestamped log lines and a startup connection banner printing ready-to-paste token, extension URL, and `claude mcp add` commands

## [0.2.1] (2026-12-09)

### 🚀 Features

* **extension:** add **Agent activity** Chrome side panel (with new-tab fallback) streaming a 300-entry live ring buffer of commands, targets, status, duration, and connection changes (`D32`)

## [0.2.0] (2026-12-09)

### 🚀 Features

* **server:** serve streamable HTTP MCP transport at `/mcp` (`--http` / `MCP_HTTP=1`) on the same port as the extension WebSocket with `Authorization: Bearer <token>`, and enable auto-generated persistent tokens (`~/.config/browser-ext-agent/token`, mode `0600`) by default (`D31`)
* **extension:** adopt 16/48/128 Chrome Web Store icon set in `manifest.json` (`D29`)

### 🐞 Bug Fixes

* **extension:** prevent 1s WebSocket reconnect loops via single-flight connection state and stop auto-reconnecting on close codes `4000` (replaced) and `4001` (unauthorized) (`D30`)
* **server / extension:** surface raw `eval_js` envelope when expressions evaluate to `undefined` and keep the popup toggle input in the accessibility tree (`opacity: 0`)

### ⚡ Performance Improvements

* **extension:** minify esbuild bundles with external sourcemaps, reducing `content.js` from 2.7 MB to 463 KB

## [0.1.5] (2026-12-02)

### 🐞 Bug Fixes

* **server:** stop double-wrapping command responses forwarded by the port owner to peer-proxy MCP servers

### ⚡ Performance Improvements

* **docker:** switch runtime image to multi-arch `node:22-alpine` (`linux/amd64`, `linux/arm64`) with tarball-extracted `playwright-core`, shrinking uncompressed size from 442 MB to 259 MB (`D28`)

## [0.1.4] (2026-12-02)

### 🚀 Features

* **docker / release:** add `deployment/local/Dockerfile`, Docker MCP catalog metadata (`deployment/mcp-catalog/`), CI multi-arch Docker Hub push on release, and Chrome Web Store Upload API helper scripts (`scripts/cws-*.sh`) (`D26`, `D27`)

### 🐞 Bug Fixes

* **server:** forward `EXT_TOKEN` in peer-proxy WebSocket handshakes (`D23`) and upgrade workspace dependencies to Zod 4, Vitest 4, and esbuild 0.28

## [0.1.3] (2026-12-01)

### 🚀 Features

* **extension:** restrict page-level commands to the active tab (`TAB_NOT_ACTIVE`) and collapse popup Enable/Disable buttons into a single toggle switch (`D25`)
* **docs / license:** switch repository license from MIT to `GPL-3.0-or-later` (`D24`) and deploy GitHub Pages privacy policy for Chrome Web Store listing

## [0.1.2] (2026-11-27)

### 🚀 Features

* **server:** add multi-session peer-proxy mode so secondary MCP server processes forward over `role=peer` WebSockets instead of failing with `EADDRINUSE`, auto-promoting if the port owner exits (`D23`)
* **ci:** create GitHub Releases automatically in `.github/workflows/npm-publish.yml`

## [0.1.1] (2026-11-27)

### 🐞 Bug Fixes

* **packaging / ci:** drop unpacked extension files from the published npm tarball and configure `repository.url` + `id-token: write` for npm OIDC provenance validation

## [0.1.0] (2026-11-27)

### 🚀 Features

* **core:** initial public release of `browser-ext-agent` — single-package MCP stdio + WebSocket server and Chrome MV3 extension with popup Enable consent gate (`D9`), content-script secret redaction and pre-capture screenshot masking (`D8`), paginated `[ref=eN]` accessibility snapshots (`D11`), trusted `chrome.debugger` clicks and wheel/key scrolling, `browser_eval` (`chrome.debugger` + lazy Playwright CDP fallback, `D21`, `D22`), `browser_scenario` multi-step runner, persistent `storage.local` Enabled state (`D19`), and 25s WebSocket keep-alive (`D20`)
