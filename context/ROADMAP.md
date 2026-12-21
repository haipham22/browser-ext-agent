---
type: roadmap
tier: T0
status: ACTIVE
last_reviewed: "2026-12-21"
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
| R14 | `browser_script`: agent JS run server-side in `node:vm` over the scenario `ctx.send`, journaled + cancellable | D63 |
| R15 | `browser_find`: every match of a semantic target as `{ref, role, name, rect, visible, inViewport}` `[next-ext]` | D64 |
| R16 | Action evidence `[evidence: NOT_DISPATCHED \| DISPATCHED_UNCONFIRMED]` on single-tool action errors (server-only) | D65 |
| R17 | MCP `instructions`: version-matched agent guide (`mcp/agent-guide.ts`, 30 lines) | D66 |
| R18 | Store gate in CI before the `cws` job (`scripts/check-store-bundle.mjs` + pinned storecheck 0.1.0), readable unminified extension output, zod Function sinks shipped inert `[next-ext]` | D67 |
| R20 | Dismissed "is being debugged" banner → `DEBUGGER_DISMISSED`, no silent re-attach until the user toggles the extension `[next-ext]` | D69 |
| R11 | Popup token field reflects D59: "Token (optional)", placeholder "Only if the server runs with --token" `[next-ext]` | D59 |
| R19 | Tab ownership per MCP session: first page/tab change claims the tab, other sessions refused `TAB_OWNED` (reads open), released on session close / tab close / 10 min idle `[next-ext]` | D70 |

## 2. Backlog

Items tagged `[next-ext]` ship with the next extension bump (`packages/extension/public/manifest.json`) —
check this list before every extension release and clear the tag once shipped.

| Item | What | Why | Tag |
|---|---|---|---|
| R21 | `expect: "navigation"` on `browser_type` (submit) so a submit returns the new URL like click/press | Dogfood: a submit needed an extra tab_list call to learn where it landed | `[next-ext]` |
| R22 | Scenario step schema rejects unknown keys (`{action:"click", target:{…}}` without `params` currently fails later with a misleading INVALID_PARAMS) | Dogfood (user-picky) | |
| R23 | Viewport scope respects clipping by scroll containers (sidebar items hidden by `overflow` count as on screen) | Dogfood: MDN sidebar `ol (truncated, 90 more)` | `[next-ext]` |
| R24 | Web components: map custom-element roles (`sl-button`) to their ARIA role so `{role:"button"}` finds them | Dogfood (user-edge, Shoelace) | `[next-ext]` |
| R25 | Shrink the tool list (~27k chars): move repeated TARGET/evidence boilerplate into the MCP instructions once | Dogfood (user-newbie): listing tools cost more than three tasks | |

## 3. Not taking from upstream

Managed-tab-only + idle auto-close model, raw CDP / `fetch` without CORS / network event store (break D8), in-extension LLM agent + chat + scheduled tasks, Go REST proxy, per-platform publishing CLIs.
