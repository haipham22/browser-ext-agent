# Idle task — ideas from alibaba/qz-browser-agent (R12–R20)

You are the project engineer for `browser-ext-agent`, working on a LOW-PRIORITY idle
task. Read `CLAUDE.md` and the whole `context/` pack first — they are the source of
truth. Work autonomously; decide and log, do not ask.

## Ground rules

- `docs/zcode-server-0.5.1.md` (decision D60, server 0.5.1) has priority. If it is
  not shipped yet, do NOT touch the files it changes (`packages/server/src/index.ts`,
  `peer-client.ts`, `ws-server.ts`); skip the items below that need them. Take your
  D-ids from the next free number after D60.
- One item = one branch `idle/r<N>-<slug>` from `main` = one or more commits. Do NOT
  push, tag, bump versions, publish or upload to Chrome Web Store — the owner reviews
  and releases. Leave each branch green (`pnpm -r build`, `pnpm -r test`).
- Never edit `packages/server/bin/` (build output, hook-blocked).
- Hard limits (do not reopen): no cookie / localStorage / network tools (D8; owner
  re-confirmed 2026-12-21), no in-extension LLM agent, no new manifest permissions,
  no `unsafe-eval` in the extension. Any item that would need one of these: drop it
  and log why in ROADMAP §3. Exception (owner, 2026-12-22, D76): `browser_script` alone may use the
  `offscreen` permission and `unsafe-eval` in the manifest sandbox CSP — R14 runs in the extension, not `node:vm`.
- Reference code: `git clone --depth 1 https://github.com/alibaba/qz-browser-agent /tmp/qz-review/repo`
  (Apache-2.0). Read only, never run its scripts. Re-implement ideas; if you copy
  code verbatim, keep its copyright/license notice.
- Same-commit doc rule: each shipped item adds its D-row, moves the ROADMAP row to §1,
  and fixes any ARCHITECTURE / TECHSTACK / README text it negates.

## Step 0 — housekeeping (first commit, on `idle/r12-roadmap`)

1. Fix `context/DECISIONS.md` L82 (D59): the validator finds 9 columns instead of 6
   — escape literal `|` as `\|` (e.g. in `rawToken.trim() || 'auto'`). Change nothing else.
2. Add rows R12–R20 below to `context/ROADMAP.md` §2. Tag `[next-ext]` on every item
   that changes `packages/extension/`.

## Items, in this order

| Item | What | Where | Notes |
|---|---|---|---|
| R12 | Viewport-scoped snapshot: default `scope:"viewport"` (viewport nodes + their ancestors), `scope:"full"` keeps today's output; BFS node budget (`limit`) instead of line paging; `↑ N omitted above` / `↓ N omitted below` markers; `(truncated, N more)` on cut nodes; pass a `ref`/`target` to expand only that subtree | `extension/src/content/snapshot.ts`, `browser_snapshot` schema | Reference: qz `src/capabilities/accessibility/` + `docs/benchmarks.md`. Measure snapshot size before/after on 3+ real pages (tinhte, a Facebook page, a docs site) and put the numbers in the D-row. Keep `offset` working for `scope:"full"`. `[next-ext]` |
| R13 | `expect: "navigation" \| "popup"` on `browser_click` / `browser_press`: arm the listener BEFORE dispatch; popup returns the new tab `{tabId,url,title}` (via `tabs.onCreated` + `openerTabId`); never re-dispatch on a failed wait | extension background + `element-tools.ts` | No new permission (`tabs` already granted). Domain guard (D58) applies to the new tab. `[next-ext]` |
| R14 | `browser_script`: agent sends JS, server runs it in `node:vm` with a `browser` object (`click`, `type`, `press`, `snapshot`, `waitFor`, `eval`, `tabs`...) that maps to the same `ctx.send` as `scenario-runner.ts`; top-level await/return; returns `{ok,result,trace}`; reuses the run journal (D44) and cancellation (D35); timeout + output size cap | `packages/server/src/mcp/` | Server-only, extension unchanged. D-row must state: `vm` is NOT a security boundary — accepted because the agent already has shell access (same argument as D56). No `require`/`fs`/`process` in the context. |
| R15 | `browser_find`: return ALL matches of a `{role,name,text,selector}` query as `[{ref,role,name,rect,visible}]` (`[]` when none) instead of only `AMBIGUOUS_TARGET` | content `locate.ts` + new tool | `[next-ext]` |
| R16 | Single-tool errors report action evidence: `NOT_DISPATCHED` / `DISPATCHED_UNCONFIRMED` / confirmed, so the agent knows whether a retry is safe (scenario steps already have `intent`/`ok`) | extension actions + server error mapping | `[next-ext]` |
| R17 | Version-matched agent guide: server sends MCP `instructions` (short: snapshot→ref→act→verify, scenario vs single tools, never replay) generated from its own version | `packages/server/src` | Server-only. Keep under ~60 lines. |
| R18 | Store gate in CI before the `cws` job: `storecheck` (pinned devDependency) + a script that rejects remote code / `eval` / `new Function` in the extension bundle | `scripts/`, `.github/workflows/npm-publish.yml` | Read qz `docs/store-code-audit.md`. Gate must fail the job, not warn. |
| R19 | Tab ownership per MCP session (HTTP mode): first page action claims a tab; another session may only read it; released on session close | server + extension | Larger — do it only if R12–R18 are done. Check D35/D56 first; if it conflicts, log and skip. |
| R20 | User dismissed the "is being debugged" banner → do not silently re-attach on the next command; return a clear error (`DEBUGGER_DISMISSED`) until the user re-enables | `extension/src/background/debugger-pool.ts` (already handles `onDetach`) | First verify current behavior and write what you find in the D-row; if it already behaves this way, close it as no-op. `[next-ext]` |

## For every item

- Tests in the matching package (`packages/*/test/`), named after the item. For
  extension behavior, add a real-browser check if the repo has a harness for it;
  otherwise write the manual check you did into the commit message.
- Update the tool descriptions (they are the agent's docs) and the README tool list.
- Report test output as it is; a failing test is a finding, not something to skip.

## When you stop (finished, blocked, or out of budget)

Write `docs/zcode-idle-qz-report.md` (English): per item — branch, state
(done / partial / skipped + reason), D-id, test result, before/after numbers for R12,
and open questions. Do not merge branches into `main`.
