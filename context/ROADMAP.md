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

## 2. Backlog

Items tagged `[next-ext]` ship with the next extension bump (`packages/extension/public/manifest.json`) —
check this list before every extension release and clear the tag once shipped.

| Item | What | Why | Tag |
|---|---|---|---|
| R28 | Popup shows "outdated — rebuild/reload" when the server answers EXTENSION_OUTDATED (it says "connected" while every call fails; the connect-time check and the per-call revision check also disagree after a source edit) | Dogfood D79 (user-edge) | `[next-ext]` |
| R29 | Full snapshots of code-heavy pages: one line per code token on MDN (4904 entries), prose loses its inline links ("(e.g., , , , etc.)"), offset pages start mid-tree without parent lines, no end marker on the last page | Dogfood D79 (user-edge) | `[next-ext]` |
| R30 | One error shape for every tool: schema rejections are raw zod text ("Invalid input at option" = missing), unknown top-level keys are ignored (`timeout` vs `timeoutMs` waited 10 s) while scenario steps are strict, `browser_script` failures are not `isError`, a script without `return` gives `result:null` silently, wait_for timeout text ('page not "text"'), a disabled extension reads "check server URL" | Dogfood D79 (user-picky, user-edge, user-newbie) | — |
| R31 | Activity log: MCP tool names instead of wire actions (`eval_js`, `scenario_get`, `run_begin`), typed values masked like the snapshot (email shows in clear), schema-rejected calls logged | Dogfood D79 (user-picky) | `[next-ext]` |
| R32 | Popup states distinguishable beyond the 8 px dot (status text colour / icon for replaced, unauthorized, waiting) | Dogfood D79 (user-picky) | `[next-ext]` |
| R34 | Unnamed controls in snapshots (HN upvote arrows, tinhte icon buttons, MDN "Log in" link): fall back to title / svg <title> / href path; banner names run together ("Navigation MenuSign in…") | Dogfood D80 (user-mobile) | `[next-ext]` |
| R35 | Calls that ignore their frame: `browser_eval` / `browser.eval` with `frameId` run in the top frame silently — refuse or route; attach refusals and unknown `browser.<name>` in scripts carry no error code | Dogfood D80 (user-breaker) | `[next-ext]` |
| R36 | Interrupted scenario runs: the cut-off step reads "failed" though it may have run (use "unknown"); "not journaled (extension predates R9)" shown for a revision mismatch | Dogfood D80 (user-rushed) | `[next-ext]` |
| R33 | A value typed into a sensitive field is echoed back unredacted when the page puts it in a URL or text (GET form → `navigation.url`, scenario `extracted`); the selected option of a `<select>` is not shown in snapshots | Dogfood D79 (user-newbie) | `[next-ext]` |

## 3. Not taking from upstream

Managed-tab-only + idle auto-close model, raw CDP / `fetch` without CORS / network event store (break D8), in-extension LLM agent + chat + scheduled tasks, Go REST proxy, per-platform publishing CLIs.
