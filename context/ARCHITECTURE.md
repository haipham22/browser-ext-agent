---
type: architecture
tier: T0
status: DRAFT
last_reviewed: "2026-12-21"
---

# ARCHITECTURE — browser-ext-agent

> **Thin but decisive.** Enough for the agent to decide while coding without asking. Not a 20-page HLD.
>
> **System size — rule #5: one app, one DB, one deploy place — no microservices.** §1 is exactly one row, §2 exactly one row, §3 says `—`.
> Multi-target projects: one folder per boundary/experience, declared in §1–§3 — **never spawn targets beyond that declared list.**
>
> Remove every `_TO_FILL_` marker once filled in.

---

## 1. Backend boundaries

<!-- Default: exactly ONE row named `app`; "Owns data" lists the entities from §6.
     Multi-target: one row per boundary — the name doubles as the code folder name.
     "Loop" column: which loop ships this boundary (per context/ROADMAP.md §1). -->

| Boundary | Job (1 line) | Owns data | Loop |
|---|---|---|---|
| `server` (npm `@haipham22/browser-ext-agent`) | Nhận tool call từ agent (MCP stdio), route qua WS tới extension | secret-config, pending command map | 1 |

## 2. Frontend experiences — web

<!-- Default: one row (or `—` when backend-only).
     Multi-target: one row per experience; the name = the code folder name.

     The "Design system" column is the SINGLE source mapping experience → design-system package.
     Value = the package name.

     · One design system → keep `—`; every check runs against the one token table, nothing to declare.
     · MULTIPLE packages → this column is MANDATORY on every row; empty means red. Two experiences
       sharing one package is normal.

     Example (two design systems):
     | admin-console | P-OWNER | calendar admin, reports | 1 | admin |
     | shop-web      | P-BUYER | booking, status view   | 2 | shop  | -->

| Experience | Persona | Exposed capability | Loop | Design system |
|---|---|---|---|---|
| `extension` (Chrome MV3: popup + service worker + content script) | P-OWNER (user, consent qua popup D9) | Điều khiển trang: click/type/scroll/snapshot/screenshot/console; secret redact (D8) | 1 | — |

## 3. Frontend experiences — mobile

<!-- No mobile → keep `—` and delete the table. "Design system" column: see §2. -->

| Experience | Platform | Persona | Loop | Design system |
|---|---|---|---|---|
| — | | | | — |

## 4. Diagram

```
Agent (Claude Code)
  | MCP stdio, or streamable HTTP POST /mcp on the WS port with --http (D31)
  v
server (1 process Node: WsServer + bridge + MCP)
  | WebSocket ws://host:8765 (dial-out tu extension, D3/D4)
  v
extension MV3 (service worker: WS client + router)
  | chrome.tabs / captureVisibleTab / tabs.sendMessage
  v
content script (snapshot + redact + actions + console capture)
  | DOM events trong trang
  v
web page
```
Response di nguoc lai dung duong nay.

<!-- ASCII or mermaid. Minimum need: user → app → DB → external services.
     Example:
       User ──► Next.js (Vercel) ──► Postgres (Neon)
                           ├──► Clerk (auth)
                           └──► Resend (email)

     Keep the topology: experience → BFF (if any) → boundary → datastore,
     plus notable external infrastructure. -->

## 5. Contracts between targets

<!-- Only when there is more than one target. One app → delete the table, write `—`:
     no boundary left to sign a contract across.
     Each row = one surface other sides depend on. This is also the source of
     BACKWARD-COMPATIBILITY-CHECKLIST.md §1 from loop 2 — changing here means changing the contract. -->

| Contract | Provider | Consumer | Kind | Loop |
|---|---|---|---|---|
| WS protocol (command/response, zod schema trong `packages/shared`) | server | extension | JSON qua WebSocket | 1 |
| MCP tools (23) | server | agent (Claude Code...) | stdio JSON-RPC, or streamable HTTP `/mcp` + `Authorization: Bearer <EXT_TOKEN>` (D31) | 1 |
| chrome.runtime messaging (PageCommand/CommandResult) | service worker | content script | chrome message | 1 |

## 6. Core data model

<!-- Main entities + relations + important constraints. This is where the agent looks when unsure
     "why does this field exist", "is this unique". Write enough so nobody has to ask.
     Multi-target: one table block per data-owning boundary, headed `### <boundary>`. -->

| Entity | Key fields | Relations | Constraints |
|---|---|---|---|
| Command | id (uuid), action, params | — | action thuoc COMMAND_ACTIONS; response cung id |
| AgentResponse | id, ok, result?, error{code,message} | Command | error.code thuoc ERROR_CODES |
| SecretConfig | blockedDomains, blockedSelectors, sensitivePatterns | — | server pushes it to the extension on connect + every 25s (D8, D20); the SW keeps it in memory + `storage.session` (TRUSTED_CONTEXTS only) and attaches it to every page command — content scripts never read storage (D49) |
| SavedScenario (D33/D42) | name (unique), description, steps[], params (placeholder → hint), extract?, savedAt | steps ~ Command | stored in the extension (`chrome.storage.local` key `scenarios`); steps use R1 targets only (no ref, no tabId); per-run values are `{{param}}`; secret values never stored (D8) |
| ScenarioRun (D44) | runId, name (null = ad-hoc), state running/ok/stopped/interrupted, reason, startedAt/endedAt, steps[{action, state pending/intent/ok/failed, error code}] | 1 run per runSteps call | journal in the extension (`chrome.storage.local` key `scenarioRuns`, newest 20); no params/page text stored (D8) |

**Decided edge cases** (source: `PRD.md §7`):

| Situation | Handling |
|---|---|
| 2 connection extension | Moi nhat thang; cu bi close(4000), pending bi reject (EXTENSION_NOT_CONNECTED); server log `extension replaced by new connection` (>=3 lan/10s -> 1 canh bao contention). Client bi thay KHONG tu noi lai — popup bao "replaced", user toggle off/on de gianh lai (D30) |
| Server tra close(4001) sai token | Extension khong noi lai; popup bao token sai (D30) |
| `/mcp` missing/wrong Bearer (only when the server runs with `--token`), or any `Origin` header | 401 / 403 — a web page can never call /mcp (D31, D59) |
| WebSocket upgrade from a web page (`Origin` http/https/null) | Refused with 403 before the upgrade, even without a token; only no Origin (Node peer) or `chrome-extension://` / `moz-extension://` may connect; the token check stays after the upgrade so the extension still gets close 4001 (D50) |
| `apply_config` / `cancel` / `session_end` / `compat_status` (R28, server → extension) from a tool call, a scenario step or a peer | Server-internal only: the bridge refuses them (INVALID_PARAMS, never a 30s wait), scenario steps use an allowlist of page/tab actions (`SCENARIO_STEP_ACTIONS`), a peer's `apply_config` is dropped and it may cancel only its own commands; the SW also ignores an `apply_config` whose id is not `cfg-`/`ka-` (D50) |
| Page / tab on a blocked domain | Every page-touching command checks the tab's CURRENT url + pendingUrl (`background/domain-guard.ts`) -> `DOMAIN_BLOCKED` naming no url/title; navigate re-checks after redirects; tab_new checks its url; tab_list shows `{id, active, blocked}`; a content script refuses to act in a frame on a blocked domain; snapshots print a blocked iframe as `src=[blocked domain]` (D49) |
| `browser_eval` via the extension fails | CDP fallback only for EXTENSION_NOT_CONNECTED / EXTENSION_OUTDATED; the CDP path refuses blocked domains too (D51) |
| Proxy process and its owner (D23) | Proxy dials the host the owner is bound to (wildcard -> localhost); owner gone -> in-flight requests fail EXTENSION_NOT_CONNECTED at once; failed attempts back off 2s..30s, give up after 8 with an error log (D51) |
| Newer peer meets the port owner (D60) | The peer advertises `?version=&http=`; the owner answers with an `owner_version` ack when it declines, and YIELDS to a strictly newer peer (after the token check): extension socket closed `1012` (reconnects to the newcomer via its backoff), peer closed `4002` (= becomeOwner at once, binds the released port), its other proxies closed `1012` (they reconnect to the newcomer, D133), old owner converts to a proxy ~1 s later with its MCP session alive. A newcomer that still cannot bind the port (Docker publishes it) stops asking and stays a proxy (D133). An `--http` owner yields only to `http=1` peers; equal/older never yield |
| Older owner that cannot hand over (D60) | An owner ≤ 0.5.0 ignores the handshake params: it is never killed (may serve a live session), no `--replace` flag — the newer peer logs one-time guidance (`lsof -ti tcp:<port>`, then `kill <pid>`) when its handshake goes unanswered or the owner rejected its token (4001, D59) |
| MCP client goes away (stdio server) | stdin `end`/`close` -> the existing `shutdown()` -> process exit, port freed (D60); `--http` daemons never watch stdin (closed from the start) |
| `/mcp` sessions | Closed after 30 min without a request (an open SSE stream keeps it alive); more than 32 open -> 503 (D51) |
| Process `--http` thua race port (thanh proxy D23) | Log canh bao: /mcp khong phuc vu o process nay |
| Command timeout | 30s on the server (WsServer timer); extension never answers -> clean failure, and the server sends `cancel {id}` so the extension stops its waits / skips the queued command (D35) |
| Agent aborts the MCP request | `extra.signal` -> bridge -> `WsServer.cancel` -> `COMMAND_CANCELLED` + `cancel {id}` to the extension; a proxy forwards the cancel to the owner, a peer that disconnects cancels its in-flight commands (D35) |
| Two commands on the same tab (two sessions, or a new command while an old one still runs) | Extension runs them serially per tab lane (`background/command-queue.ts`); other tabs and tab_list/tab_new/tab_select run independently (D35) |
| Retry / undo | Input already dispatched is NEVER undone; the server NEVER retries a command on its own — the agent must inspect the page before re-sending after a timeout/cancel (D35) |
| Click on a covered / hidden / disabled element | Checked before clicking (`content/target.ts`): `ELEMENT_OBSCURED` / `ELEMENT_NOT_VISIBLE` / `ELEMENT_DISABLED` = not performed, safe to retry (D34) |
| Page rejects / reverts typed text | Value read back after 50ms (`content/type-verify.ts`): different -> `TYPE_VERIFY_FAILED` with the lengths only, never the value (D121), no submit; input mask -> `verified:"reformatted"` (D34) |
| Extension and server versions differ | Protocol range overlaps -> works; an action the extension lacks fails only that command; no overlap -> every command fails `EXTENSION_OUTDATED` naming the side to update. Local clone only: extension built from other sources than the tree -> `EXTENSION_OUTDATED` "rebuild + reload" (D41) |
| Extension mat ket noi giua command | Pending reject EXTENSION_NOT_CONNECTED; tool bao loi cho agent |
| Stale ref after navigation | Unknown ref (new page) -> ELEMENT_NOT_FOUND; element removed from the DOM -> REF_STALE -> agent takes a new snapshot, or uses a `target` ({role, name}) that survives navigation (D37) |
| wait_for not reached in time | `WAIT_TIMEOUT` naming the last observed state — distinct from COMMAND_TIMEOUT (extension silent); `timeoutMs` capped at 25s so it always fires before the 30s server deadline (D38) |
| Target matches several elements | Hidden matches dropped first; still >1 -> `AMBIGUOUS_TARGET` listing candidate refs — never picks one (D37) |
| Saving a scenario with a secret typed literally | Refused `SCENARIO_SECRET_VALUE`: target name looks secret, the target is a bare CSS selector (says nothing about the field), the text holds a card number, or any string of the flow (name and URL-decoded text included) matches sensitivePatterns or contains a value typed into a sensitive field this session (SW keeps SHA-256 + length + checksum, `typed-secrets.ts`) — it must become a `{{param}}` (D42, D122) |
| `SECRET_CONFIG_PATH` file missing, broken, with an unknown key, an unusable pattern, or an entry that names no single host | The server exits 1 with the reason; it never runs without the owner's guards (D123, D127) |
| Page, tab or frame changes while a screenshot or an eval runs | Checked again afterwards: no picture (`TAB_NOT_ACTIVE` / `COMMAND_CANCELLED`), no value (`DOMAIN_BLOCKED`) (D126, D127) |
| A command's answer or error carries a secret | `routeCommand` passes every answer through `redactResult`, `toCommandError` every error; text is redacted BEFORE it is cut. Raw on purpose: `browser_eval`'s value (D120) |
| Saved scenario step fails mid-run | Run stops (stopOnError default), reports `stopped at step N/M`, skips `extract`; steps already run are NOT undone and NOT retried (D35/D42) |
| Server or SW dies mid-scenario | Journal (intent before / result after each step) marks the run `interrupted` on SW start or socket loss; SW cancels orphaned commands; runner reports `interrupted` + `lastConfirmedStep` for unknown-outcome errors; `browser_scenario_runs` shows it after a restart; nothing is replayed (D44) |
| JS dialog (alert/confirm/prompt/beforeunload) | Armed beforehand with `browser_handle_dialog` -> answered over CDP, the triggering command reports `dialog`. Unarmed -> `dialog-main.ts` (alert / confirm / prompt) or `dialog-watch.ts` ("Leave site?") announces it before it blocks -> commands on that tab fail with `DIALOG_OPEN` and are not sent; the user must answer it (a late debugger attach cannot) (D43). The announcement can be faked by the page, so the SW first checks that the page no longer runs code (D131) |
| Command with a `tabId` that is not the active tab | Toggle off (default) -> `TAB_NOT_ACTIVE`, agent must `tab_select` (D25). Toggle on -> runs in that tab without activating it: input under CDP focus emulation, screenshot via `Page.captureScreenshot` (8s, one retry), debugging banner while it runs (D46) |
| Action inside an iframe | `browser_frames` -> frameId; page actions route to that frame (`tabs.sendMessage({frameId})`, content.js injected on demand), same- and cross-origin; trusted clicks top-frame only; unknown frame -> `FRAME_NOT_FOUND` (D43) |
| Select / checkbox the page reverts | Read back after 50ms -> `STATE_VERIFY_FAILED` (D43) |
| Trang qua dai | Snapshot cat 200 dong + note scroll-re-snapshot (D11) |
| Worker bi kill (MV3 idle) | WS activity giu worker song; wake-up -> syncConnection tu noi lai (D9), tru khi status cuoi la replaced/unauthorized (D30). Logic socket o `background/connection.ts` (1 connect tai 1 thoi diem, handler bo qua socket cu) |

## 7. Core flow

<!-- The most important end-to-end flow — the one that must run first, and the one every
     review walkthrough goes through. Write step by step, noting where it touches the DB,
     where it calls out, where it crosses a target boundary. -->

```
1. Agent goi MCP tool (vd browser_click {ref: e12})
2. registerTools handler -> bridge.sendCommand(action, params)
3. WsServer.dispatch: generate id, luu pending map, check the extension's capabilities handshake
   (incompatible -> EXTENSION_OUTDATED, D41), JSON qua WS toi extension
4. Service worker queues the command on its tab lane (command-queue, D35), then routeCommand:
   tab-level (navigate/tab_*) -> chrome.tabs; page-level (click/type/...) -> tabs.sendMessage
   to the content script (not injected yet -> executeScript, then retry once)
5. Content script handleAction -> pre-action checks (target.ts, D34) -> DOM events in the page;
   type reads the value back; returns CommandResult
6. SW ws.send({id, ok, result|error}) -> WsServer gỡ pending, resolve bridge
7. Tool format (withSnapshot tu kem snapshot sau navigate/click/type, D11)
   -> MCP content -> agent doc va quyet dinh buoc tiep theo
```

File attach (D52+D53): browser_attach_files is the one tool whose server side reads local
files — file-attach.ts puts base64 contents into the attach_files command, and content/attach.ts
hands them to the page as File/DataTransfer (input files, or a synthetic paste / drop). Two
sources: --attach-dir / ATTACH_DIRS given -> allowlist mode (D52, unchanged); none given ->
staging mode (D53): the agent copies files into its per-session inbox
`<tmpdir>/mcp-attach-dir/<session-hash>/` (file-stage.ts; browser_attach_inbox returns the path,
browser_unstage_files deletes from it) and only that inbox is readable — other sessions'
inboxes are unreachable. Inboxes die with the session (HTTP close, process exit) or after 24h
idle (swept at boot and on each inbox creation). Scenario steps store paths only.

Consent gate (D9): worker chi noi WS khi user bat; tool tra
EXTENSION_NOT_CONNECTED kem huong dan bat trong popup.

## 8. Module boundaries

<!-- How the code splits, who may call whom. Stops the agent from putting logic in the wrong place.
     Default — structure inside the single app at the repo root:
       app/       routing + layout
       features/  by feature: UI + hook + local state
       lib/       shared: db client, auth, utilities
       server/    business logic + DB access   ← the ONLY place that touches the DB
     Multi-target — the structure INSIDE each target folder (per that target's stack skill),
     plus the rule: a target never imports another target's code directly; go through the §5 contract. -->

| Directory | Contains | Callable by | Must not do |
|---|---|---|---|
| `skills/browser-ext-agent` | the agent skill, installed with `npx skills add haipham22/browser-ext-agent` (D143): setup, safety, when to use which tool; names checked by `packages/server/test/agent-guide.test.ts` | agents | no tool parameters (they live in the tool descriptions); no code |
| `packages/shared/src` | protocol zod schema, ERROR_CODES, SecretConfig/Scenario, target schema (D37), wait_for param rules (`wait.ts`, D38), capabilities frame + compare (`capabilities.ts`, D41), saved-scenario validate/fill (`scenarios.ts`, D42), key-combo parser (`keys.ts`, D43), run journal types + unknown-outcome codes (`runs.ts`, D44), the tabs a scenario/script run stays on (`run-tab.ts`, D87); `../revision.mjs` (node-only, build time) hashes the extension sources | server + extension | never imports code from the other 2 packages |
| `packages/server/src` | index (bin; stdio stdin-exit watch, D60; wiring only), owner-failover (owner/proxy lifecycle D23/D59/D60, D111), startup-log (version, token line, banner, extension events), config, ws-server (+ capabilities check, D41; port handover to a strictly newer peer, D60), ws-auth (WS Origin check D50, token compare, frame cap), ws-peer-socket (owner side of a peer link, internal frames dropped, D23/D73), pending-commands (reply/timeout/cancel table, R4), bridge, proxy-mode link to the owner + version handshake (`peer-client.ts`, D51/D60), mcp/tools, mcp-http (session expiry/cap, D51), secret-config, revision (local extension-source revision) | — | khong doi cham DOM/browser API |
| `packages/server/src/mcp` | 29 tool defs split by area — tools (navigate/snapshot/scroll/screenshot/frames/eval), element-tools (click/find/type/wait_for/press), form-tools (select/checked/dialog), attach-tools (inbox/attach/unstage), tab-tools (tabs, console logs) — withSnapshot / sendAction helpers; scenario tools + the shared step runner, journaled per step (`scenario-tools.ts`, D42/D44); `browser_script` runner (`script-runner.ts`, D76): opens/closes the journal run and sends ONE `script_run` (own `timeoutMs`, plumbed through bridge / pending-commands / peer-client) — the agent's JS runs in the extension, never on this machine | index | khong biet WS ton tai (chi qua bridge) |
| `packages/extension/src/background` | service worker (`service-worker.ts`: wiring only — connection, popup messages, bootstrap), the one command pipeline (`command-pipeline.ts`, D110: internal frames, lane, journal, route, activity log, answer; `execute()` is also used by browser_script calls), browser_script host (`script-host.ts`, D76: maps each Worker call to a fixed action, forces the script's session/tab/journal tag, trace, timeout → terminate + cancel in-flight calls), WS client (`connection.ts`), router + guards (`command-routes.ts`), shared singletons (`sw-state.ts`), stores (`sw-stores.ts`), page tab choice (`page-tabs.ts`), navigation waits (`page-navigation.ts`), content-script messaging (`page-messaging.ts`), screenshots (`page-capture.ts`), trusted input + eval over chrome.debugger (`trusted-input.ts`), expect (`expect-outcome.ts`, D62), tab ownership (`tab-owners.ts`, D70), per-tab queue + cancel (`command-queue.ts`, D35), navigate/screenshot/tab, activity log (`activity-log.ts`, D32), saved-scenario store (`scenario-store.ts`, D42) + optional Chrome-account mirror (`scenario-sync.ts`, D116), shared refcounted debugger attach (`debugger-pool.ts`), armed dialog answers (`dialog-arm.ts`), unarmed dialog tracking (`open-dialogs.ts`) (D43), scenario run journal (`run-journal.ts`, D44), opt-in background-tab choice + focus emulation (`background-tabs.ts`, D46), blockedDomains check per command (`domain-guard.ts`, D49) | — | never touches the DOM |
| `packages/extension/src/content` | `main.ts` (message wiring only) + `page-command.ts` (action dispatch, blocked-frame check, error codes, D111), snapshot, refs, role/name/visibility shared by snapshot + locator (`a11y.ts`), ref-or-target lookup (`locate.ts`, D37), wait_for states (`wait.ts`, D38), actions, pre-action checks (`target.ts`), type read-back (`type-verify.ts`) (D34), select/checkbox/focus (`controls.ts`), dialog announcements from the MAIN-world `dialog-main.ts` (`dialog-watch.ts`) (D43), redact, console-capture + its MAIN-world wrapper `console-main.ts` over `console-channel.ts` (inert until capture is on, D49; `capture-early.ts` turns it on at document_start, registered by the SW's `early-capture.ts` only while enabled, R39), `password-watch.ts` (fields that were a password once, D126), main (dispatcher + wait cancellation; config arrives with each command, D49) | service worker message | never calls the server directly; no network; never reads chrome.storage.session |
| `packages/extension/popup` | `popup-status.ts` (URL check + status text, D111); UI bat/tat + "Also act in background tabs" toggle (D46) + URL server + token + nut mo Activity log | — | khong route command |
| `packages/extension/sandbox` | browser_script runtime (D76): `offscreen.ts` (offscreen document, relay only), `script-sandbox.ts` (manifest sandbox page: null origin, CSP `default-src 'none'; connect-src 'none'`, `unsafe-eval` allowed here only; one Blob Worker per run, `terminate()` = hard stop), `worker-runtime.ts` (Worker source: `browser.*` proxy, the extension's ONE `new Function`, sanctioned by name in the store gate) | — | no chrome.* API in the sandbox/Worker; every call goes back to the SW and runs as a normal command |
| `packages/extension/sidepanel` | Side panel Activity log: doc ring buffer `activityLog` trong storage.session, render live (D32); saved scenarios list from storage.local (D42) | storage.session, storage.local | chi doc; Clear / Delete scenario gui message cho SW; khong route command |

Ground rules:
- Secret redact chi o content script (D8) — server/agent khong co code path thay ban goc.
- Content scripts are built as IIFE (`compile.mjs`): MAIN-world scripts share the page's global scope, so esm top-level names leaked and collided (D49).
- stdout cua server la kenh MCP stdio — log chi ra stderr qua `src/log.ts` (`HH:MM:SS LEVEL msg k=v`, mau chi khi TTY); banner "paste gi vao dau" o `src/banner.ts`.
- Token is off by default (D59); `--token` (bare = `auto`: generated once, saved to `~/.config/browser-ext-agent/token` (600), D31) or `--token <value>` turns it on for the extension WS, peer proxy and /mcp alike. Independent of `--host` / `--http`.
- Ref registry + console buffer song theo trang; navigation lam moi (D10/D11).

Ground rules that never change:
- Only **one layer** touches the DB. The UI never queries directly.
- Business logic does not live in components.
- External service calls go through one single place (easy to mock in tests, easy to swap when a provider breaks).

## 9. External services

| Service | Used for | If it breaks |
|---|---|---|
| npm registry | `npx -y` bin cho may khac (D12) | install/phan phoi bi tre; server van chay tu repo |
| Chrome extension platform (tabs/scripting/storage APIs) | moi hanh dong | tool tra loi loi ro rang; khong crash server |

## 10. Deliberately NOT doing

<!-- State it explicitly so the agent doesn't "helpfully" add: cache layer, queue, websocket, multi-tenant,
     i18n, dark mode... Not in this loop does not mean never — anything needed goes to ROADMAP. -->

- DB / ORM (server stateless)
- Auth user (token shared secret thoi, D13)
- Cookie/localStorage/network tools (D8 — phai co decision moi + redact)
- i18n, dark mode, multi-tenant

## 11. Change log

| Date | Change | Reason |
|---|---|---|
| 2026-11-27 | Created from template | — |
| 2026-11-27 | Điền kiến trúc v1 sau lần dựng đầu | Code v1 tồn tại |
| 2026-12-09 | Add cancel + per-tab lanes (D35), pre-click checks / type read-back (D34) | ROADMAP R2 + R4 |
| 2026-12-09 | Add semantic targets + shared a11y module, snapshot walks open shadow roots (D37) | ROADMAP R1 |
| 2026-12-09 | Add wait_for states + WAIT_TIMEOUT, shared param validation (D38) | ROADMAP R3 |
| 2026-12-09 | Add capabilities handshake + EXTENSION_OUTDATED (D41) | ROADMAP R7 |
| 2026-12-09 | Add saved scenarios: shared validator, server tools + runner, extension store, side panel list (D42) | ROADMAP R8 |
| 2026-12-09 | Add press / select_option / set_checked / handle_dialog / frames, shared debugger attach, per-frame routing (D43) | ROADMAP R6 |
| 2026-12-10 | Add checkpointed scenario runs: extension run journal, run tag on step commands, cancel orphans on socket loss, browser_scenario_runs (D44) | ROADMAP R9 |
| 2026-12-10 | Opt-in background-tab mode: focus emulation + CDP screenshot (D46) | ROADMAP R5 |
| 2026-12-11 | Add file attach: server-side allowlisted file read, attach_files page action (D52) | ROADMAP R10 |
| 2026-12-15 | Attach staging default: per-session inbox under the tmpdir replaces "empty = off"; browser_attach_inbox + browser_unstage_files (D53) | ROADMAP R10 |
| 2026-12-21 | Peer version handshake + port handover (4002/1012, `owner_version` ack, yield rules); stdio servers exit when stdin closes (D60) | Server 0.5.1: orphaned port holders + newer peer stuck as proxy |
| 2026-12-22 | browser_script moves into the extension: offscreen document + manifest sandbox page + Blob Worker; server sends one `script_run`; per-command `timeoutMs` on the wire; `--sandbox` flag and the node child process removed (D76) | Owner: run agent code in Chrome like qz instead of on the host |
