---
type: roadmap
tier: T0
status: ACTIVE
last_reviewed: "2026-12-22"
---

# ROADMAP — browser-ext-agent

> Open backlog only. Shipped work is NOT listed here — its `D`-row in `DECISIONS.md` is the record
> (R1–R61 have all shipped). When an item ships, log its `D`-row and delete its line here.
> Items that touch a PRD §5 out-of-scope line follow the two-step PRD sync (fix §5 first, then §9 row).
> Code copied verbatim from [zxcHolmes/browser-agent](https://github.com/zxcHolmes/browser-agent)
> (Apache-2.0) keeps its copyright/license notice.

## 1. Next extension release

Extension changes since the last store build (0.4.2) are D61–D108 (every row marked `[next-ext]` /
touching `packages/extension`). Ship them with the next bump of `packages/extension/public/manifest.json`,
then reset this line to "none".

## 2. Backlog

| Item | What | Why | Tag |
|---|---|---|---|

Next free id: R62.

## 3. Not taking from upstream

Managed-tab-only + idle auto-close model, raw CDP / `fetch` without CORS / network event store (break D8), in-extension LLM agent + chat + scheduled tasks, Go REST proxy, per-platform publishing CLIs.
