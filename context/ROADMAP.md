---
type: roadmap
tier: T0
status: ACTIVE
last_reviewed: "2026-12-10"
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

_Empty — every item from the upstream review has shipped._

## 3. Not taking from upstream

Managed-tab-only + idle auto-close model, raw CDP / `fetch` without CORS / network event store (break D8), in-extension LLM agent + chat + scheduled tasks, Go REST proxy, per-platform publishing CLIs.
