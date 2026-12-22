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
| R45 | ESLint (type-aware `typescript-eslint`) + Prettier, `pnpm lint` / `format` / `format:check`, both in `make check` | D88 |
| R43 | Loopback-bound server refuses a non-local `Host` on the WS upgrade and every HTTP request (421) | D89 |
| R40 | `browser_eval` value cut at 20000 chars with the total size and a slice hint (both extension and CDP paths) | D90 |
| R47 | Scenario steps and `browser.<method>` script calls refuse unknown params up front, naming the key and the known ones `[next-ext]` | D91 |
| R42 | Plain clicks wait 0.5 s (not 2 s) for a navigation to start; typing without submit does not wait at all `[next-ext]` | D92 |
| R41 | A wrong token never shows "connected" first; a URL or token typed in the popup is kept when the popup closes without leaving the field `[next-ext]` | D93 |
| R37 | Input actions without a tabId are pinned to the tab active when they arrived; their result carries that `tabId` and the auto-snapshot reads that tab `[next-ext]` | D94 |
| R46 | A call without `tabId` stays on the tab active when it arrived, and its result names that tab (answered with D94; per-session default tab not done) `[next-ext]` | D94 |
| R49 | A trusted click whose page is replaced between the address check and the press reports COMMAND_CANCELLED (evidence DISPATCHED_UNCONFIRMED), not `clicked` `[next-ext]` | D95 |
| R39 | Console logs and errors from page load are captured: a document_start capture script registered only while the extension is enabled `[next-ext]` | D96 |
| R44 | `browser_find` matches carry `covered`; a script cut off by a switch-off answers with the calls it finished `[next-ext]` | D97 |
| R48 | Entries cut off in a vertical inner scroller get a marker with its ref and the scroll call; activity-log rows name the agent session `[next-ext]` | D98 |
| R38 | Screenshot masking reaches open shadow roots and text split over several elements `[next-ext]` | D99 |

## 2. Backlog

Items tagged `[next-ext]` ship with the next extension bump (`packages/extension/public/manifest.json`) —
check this list before every extension release and clear the tag once shipped.

| Item | What | Why | Tag |
|---|---|---|---|
| R50 | A second session's tab_new / untargeted navigate pushes the first session's claimed tab to the background (its calls then fail TAB_NOT_ACTIVE); needs a per-session default tab (D68, R46) | Dogfood round 4 (user-breaker, user-rushed) | `[next-ext]` |
| R51 | A popup WINDOW left open takes untargeted actions (focused window's active tab) instead of the tab the agent just opened | Dogfood round 4 (user-edge) | `[next-ext]` |
| R52 | Remaining secret leaks: screenshot CSS ::before / attr() content, placeholders, iframes redirecting onto a blocked domain or nested in srcdoc; snapshot child lines of a split secret; side-panel params showing URLs with typed secrets; scenario_save keeping typed secrets in URLs / extract / eval and param descriptions; browser_eval reads page secrets (document it) | Dogfood round 4 (user-breaker) | `[next-ext]` |
| R53 | Touch-only widgets (touchstart / pointerType touch) cannot be operated; synthetic clicks report clientX/Y 0,0 | Dogfood round 4 (user-mobile) | `[next-ext]` |
| R54 | Screenshot size follows the real window, not the page viewport / emulated DPR | Dogfood round 4 (user-mobile) | `[next-ext]` |
| R55 | Console buffer (500 entries, 500 chars) drops and cuts silently — say how many were dropped / cut | Dogfood round 4 (user-edge) | `[next-ext]` |
| R56 | expect navigation/popup on a click that closes its own tab waits the full 10 s; a JS redirect later than the 0.5 s grace (D92) returns the old page with no hint | Dogfood round 4 (user-edge, user-rushed) | `[next-ext]` |
| R57 | Marker truthfulness: a partly visible inner-box item counted as page "omitted above" at scrollY 0; overflow:hidden clipped text and a closed bottom sheet as "scroll down"; find inViewport:true for rows clipped by their scroll box | Dogfood round 4 (user-edge, user-mobile) | `[next-ext]` |
| R58 | Error text: generic prefixes that mislead ("invalid command params" for a non-editable element), WAIT_TIMEOUT text without what was last seen, no evidence tag on EXTENSION_NOT_CONNECTED for snapshot / scenario / script, ATTACH_REFUSED not pointing to browser_attach_inbox, a replaced extension reported as "check server URL" | Dogfood round 4 (user-newbie, user-picky, user-edge) | |
| R59 | Untagged raw WS peers bypass TAB_OWNED (D70 residual); a session that closes without DELETE keeps its 60 s claim | Dogfood round 4 (user-breaker, user-rushed) | `[next-ext]` |
| R60 | type into a page replaced between queueing and dispatch has no page-replaced check (D95 covers trusted clicks only); calls fired together all answer when the last finishes | Dogfood round 4 (user-rushed) | `[next-ext]` |
| R61 | No seed script for local dogfood data (saved scenario + staged file) | Dogfood round 4 (all wave-2 roles) | |

## 3. Not taking from upstream

Managed-tab-only + idle auto-close model, raw CDP / `fetch` without CORS / network event store (break D8), in-extension LLM agent + chat + scheduled tasks, Go REST proxy, per-platform publishing CLIs.
