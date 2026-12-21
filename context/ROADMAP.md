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

## 2. Backlog

Items tagged `[next-ext]` ship with the next extension bump (`packages/extension/public/manifest.json`) —
check this list before every extension release and clear the tag once shipped.

| Item | What | Why | Tag |
|---|---|---|---|
| R11 | Popup token field reflects D59: label "Token (optional)", placeholder "Only if the server runs with --token" (`packages/extension/popup/popup.html:84-85`); keep the 4001 "server rejected the token" message | Server token is off by default since D59 (server 0.5.0); the popup still says "Paste token from server banner", which no longer prints one by default | `[next-ext]` |
| R12 | Viewport-scoped snapshot: default `scope:"viewport"`, `scope:"full"` keeps today's output; node budget `limit`; `↑/↓ N omitted` markers; `ref` expands one subtree | Snapshots of long feeds burn agent context on off-screen nodes (idea from alibaba/qz-browser-agent) | `[next-ext]` |
| R13 | `expect: "navigation" \| "popup"` on `browser_click` / `browser_press`: listener armed before dispatch, popup returns `{tabId,url,title}`, never re-dispatch | Agents re-click when a click opens a tab or navigates, double-submitting | `[next-ext]` |
| R14 | `browser_script`: agent JS run server-side in `node:vm` with a `browser` object over the scenario `ctx.send`; `{ok,result,trace}`, journal, cancel, timeout + output cap | Loops/branches a declarative scenario cannot express, still zero context per step | |
| R15 | `browser_find`: all matches of a semantic target as `[{ref,role,name,rect,visible}]` | `AMBIGUOUS_TARGET` tells the agent there are many but not which | `[next-ext]` |
| R16 | Single-tool errors carry action evidence `NOT_DISPATCHED` / `DISPATCHED_UNCONFIRMED` | The agent cannot tell whether a retry is safe | `[next-ext]` |
| R17 | MCP `instructions`: short version-matched agent guide from the server | Every client gets the snapshot→ref→act→verify loop without a skill | |
| R18 | Store gate in CI before the `cws` job: no remote code / `eval` / `new Function` in the bundle | Catch CWS rejections before upload | |
| R19 | Tab ownership per MCP session (HTTP mode) | Two HTTP sessions can drive the same tab | `[next-ext]` |
| R20 | Dismissed "is being debugged" banner → `DEBUGGER_DISMISSED` instead of silent re-attach | Respect the user's cancel | `[next-ext]` |

## 3. Not taking from upstream

Managed-tab-only + idle auto-close model, raw CDP / `fetch` without CORS / network event store (break D8), in-extension LLM agent + chat + scheduled tasks, Go REST proxy, per-platform publishing CLIs.
