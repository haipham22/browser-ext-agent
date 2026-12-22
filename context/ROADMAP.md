---
type: roadmap
tier: T0
status: ACTIVE
last_reviewed: "2026-12-22"
---

# ROADMAP — browser-ext-agent

> Open backlog only. Items R1–R9 came from a review of
> [zxcHolmes/browser-agent](https://github.com/zxcHolmes/browser-agent) (Apache-2.0 —
> keep its copyright/license notice on any code copied verbatim; GPL-3.0 can include Apache-2.0).
> Each item logs its own `D`-row in `DECISIONS.md` when implemented; items that touch
> a PRD §5 out-of-scope line follow the two-step PRD sync (fix §5 first, then §9 row).
> When an item ships, move it to §1 as one line with its `D`-id — the details live in DECISIONS.

## 1. Done

| Item | What shipped | Decision |
|---|---|---|
| R1 | Semantic targets `{role, name, text, selector}`, `AMBIGUOUS_TARGET` | D37 |
| R2 | Pre-click checks (visible/enabled/occlusion) + type read-back | D34 |
| R3 | Richer `wait_for` states, `WAIT_TIMEOUT` | D38 |
| R4 | Cancellation + per-tab command queue | D35 |
| R5 | Opt-in background-tab input (focus emulation) + CDP screenshot | D46 |
| R6 | `press`, `select_option`, `set_checked`, `handle_dialog`, frames | D43 |
| R7 | Capabilities handshake, `EXTENSION_OUTDATED` | D41 |
| R8 | Saved scenarios + agent verify guidance | D42 |
| R9 | Checkpointed scenario runs, `browser_scenario_runs` | D44 |
| R10 | `browser_attach_files`: local files from allowed folders into a page (input / paste / drop), zero context cost | D52 |
| R12 | Viewport-scoped snapshot (`scope`, BFS `limit`, omitted/truncated markers, expand by ref) `[next-ext]` | D61 |
| R13 | expect `navigation` / `popup` on `browser_click` / `browser_press` `[next-ext]` | D62 |
| R14 | `browser_script`: agent JS run in the extension's sandbox page Worker (offscreen document), each call through the normal command pipeline, journaled + cancellable | D63, D76 |
| R15 | `browser_find`: every match of a semantic target as `{ref, role, name, rect, visible, inViewport}` `[next-ext]` | D64 |
| R16 | Action evidence `[evidence: NOT_DISPATCHED \| DISPATCHED_UNCONFIRMED]` on single-tool action errors (server-only) | D65 |
| R17 | MCP `instructions`: version-matched agent guide (`mcp/agent-guide.ts`, 30 lines) | D66 |
| R18 | Store gate in CI before the `cws` job (`scripts/check-store-bundle.mjs` + pinned storecheck 0.1.0), readable unminified extension output, zod Function sinks shipped inert `[next-ext]` | D67 |
| R20 | Dismissed "is being debugged" banner → `DEBUGGER_DISMISSED`, no silent re-attach until the user toggles the extension `[next-ext]` | D69 |
| R11 | Popup token field reflects D59: "Token (optional)", placeholder "Only if the server runs with --token" `[next-ext]` | D59 |
| R19 | Tab ownership per MCP session: first page/tab change claims the tab, other sessions refused `TAB_OWNED` (reads open), released on session close / tab close / 60 s idle `[next-ext]` | D70 |
| R21 | `expect` on `browser_type` (submit returns the new URL) `[next-ext]` | D72 |
| R22 | Strict scenario steps (unknown keys refused up front) | D72 |
| R23 | Viewport scope clips by scroll containers; unrendered content (closed `<details>`) leaves snapshots `[next-ext]` | D72 |
| R24 | Web-component roles (`sl-button` → button), host + inner control count once `[next-ext]` | D72 |
| R25 | Tool list trimmed: target/expect rules once (browser_click + instructions) | D72 |
| R26 | Viewport outline leaves out lines covered by an overlay (`⊘ N covered` footer) `[next-ext]` | D77 |
| R27 | `browser_frames` injects immediately + 10 s cap (no 30 s hang), child-frame URLs without query `[next-ext]` | D77 |
| R28 | Popup says why the agent's calls fail EXTENSION_OUTDATED (`compat_status` frame) `[next-ext]` | D81 |
| R29 | Code blocks are one line, paragraphs keep inline-link words, later full pages print their parents, last page marked end `[next-ext]` | D81 |
| R30 | Strict tool schemas, "required field is missing", failed script/scenario = isError, codes in every error, EXTENSION_NOT_ENABLED on switch-off `[next-ext]` | D81 |
| R31 | Side panel names rows by MCP tool `[next-ext]` | D81 |
| R32 | Popup status text coloured by state, amber waiting `[next-ext]` | D81 |
| R33 | `<select>` selection in snapshots; secret values echoed in result URLs masked `[next-ext]` | D81 |
| R34 | Icon-only controls named (title / svg title / alt / path), landmarks not named by their text, punctuation lines dropped `[next-ext]` | D81 |
| R35 | Unknown `browser.<name>` and eval with frameId refused with a clear INVALID_PARAMS `[next-ext]` | D81 |
| R36 | Cut-off journal step stays "intent" (outcome unknown) `[next-ext]` | D81 |

## 2. Backlog

Items tagged `[next-ext]` ship with the next extension bump (`packages/extension/public/manifest.json`) —
check this list before every extension release and clear the tag once shipped.

| Item | What | Why | Tag |
|---|---|---|---|
| R37 | An action result says when its snapshot shows a different page than the one acted on (tab navigated meanwhile) | Dogfood round 2 (user-rushed): a type result carried another page's outline | `[next-ext]` |
| R38 | Screenshot masking inside shadow DOM (and patterns split over text nodes) | D83 | `[next-ext]` |
| R39 | Console logs and exceptions from page load (capture starts at document_idle today) | Dogfood round 3: an empty log on a page that warned while loading | `[next-ext]` |
| R40 | Cap or page very large `browser_eval` results (3 MB went to the agent whole; `browser_script` cuts at 20000 chars) | Dogfood round 3 | |
| R41 | A wrong token logs "connected" before "unauthorized"; a token typed without leaving the field is lost when the popup closes | Dogfood round 3 (user-picky) | `[next-ext]` |
| R42 | Plain clicks and typing wait 2 s for a navigation that may start (D17) | Dogfood round 3: four personas called it slow | `[next-ext]` |
| R43 | Refuse non-local `Host` headers when bound to loopback (defence in depth, Origin already blocks rebinding) | Dogfood round 3 (user-breaker) | |
| R44 | `browser_find` says when a match is covered; a script cut off by a switch-off returns the calls it finished | Dogfood round 3 | `[next-ext]` |
| R45 | ESLint (`typescript-eslint` type-aware, `no-floating-promises` + `no-misused-promises`) and Prettier matching the current style, with `lint` / `format` scripts. Start only once the D85/D86 work is committed; the repo-wide format is its own commit, then rebuild + reload the extension (the source revision changes, D41) | No linter or formatter today; `tsc` does not catch a missing `await` | |
| R46 | A call without `tabId` goes to the session's own tab, or the result names the tab (with background tabs on, one agent clicked in the other agent's tab after its 60 s claim ran out) | Dogfood round 3 (P-SECOND-SESSION) | `[next-ext]` |
| R47 | Scenario steps and script calls refuse unknown params like the tools do (`amuont` was ignored) | Dogfood round 3 | |
| R48 | Vertical inner scrollers get a marker with their ref, like sideways ones; the activity log names the agent session | Dogfood round 3 | `[next-ext]` |
| R49 | A trusted click whose page is replaced in the few ms while it is dispatched still reports `clicked` | Dogfood round 3 (user-rushed) | `[next-ext]` |

## 3. Not taking from upstream

Managed-tab-only + idle auto-close model, raw CDP / `fetch` without CORS / network event store (break D8), in-extension LLM agent + chat + scheduled tasks, Go REST proxy, per-platform publishing CLIs.
