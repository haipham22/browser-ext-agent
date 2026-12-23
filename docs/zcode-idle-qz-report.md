# Idle task report — qz-browser-agent ideas (R12–R20) + backlog + dogfood

Date: 2026-12-21, updated 2026-12-22. Nothing tagged, bumped or published. All work lives on ONE branch,
`idle/r11-r19-backlog` (pushed to `origin`, 0 behind `main`); the per-item branches in the table were stacked and have
been folded into it — the Branch column is history. Merge `idle/r11-r19-backlog` to take everything.

## Items

| Item | Branch (history) | State | D-id | Tests |
|---|---|---|---|---|
| Step 0 | `idle/r12-roadmap` | done — D59 pipes escaped (validator clean), R12–R20 in ROADMAP | — | n/a |
| R12 viewport snapshot | `idle/r12-viewport-snapshot` | done | D61 (+D71, D72) | green |
| R13 `expect` navigation/popup | `idle/r13-expect-navigation-popup` | done | D62 | green |
| R14 `browser_script` | `idle/r14-browser-script` (+ D74/D75 on `idle/r11-r19-backlog`) | done; sandbox hardened after dogfood, moved to a `node --permission` child (D74, opt-in D75), then into the extension's sandbox page Worker (D76) | D63, D73, D74, D75, D76 | green |
| R15 `browser_find` | `idle/r15-browser-find` | done | D64 (+D71) | green |
| R16 action evidence | `idle/r16-action-evidence` | done (server-only; `[next-ext]` dropped) | D65 | green |
| R17 MCP instructions | `idle/r17-mcp-instructions` | done | D66 | green |
| R18 store gate | `idle/r18-store-gate` | done; the gate failed on the shipped bundle (zod Function sinks, minified code) — fixed | D67 | green |
| R19 tab ownership | first skipped (D68), then done on owner request | `idle/r11-r19-backlog` | D70 (+D72 TTL) | green |
| R20 dismissed debugger banner | `idle/r20-debugger-dismissed` | done (was NOT a no-op: it re-attached silently) | D69 | green |
| R11 popup token wording | `idle/r11-r19-backlog` | done | — (D59) | n/a |
| R21–R25 (from dogfood) | `idle/r11-r19-backlog` | done | D72 | green |
| R26–R27 (from dogfood) | `idle/r11-r19-backlog` | done | D77 | green |

Final test run (tip, after D77, 2026-12-22): shared 41, extension 107, server 113 — all passed; `pnpm -r build` clean.

## After the first report (on `idle/r11-r19-backlog`)

- D74: `browser_script` runs in a separate `node --permission --disallow-code-generation-from-strings` child per call
  (env `{}`, IPC only, SIGKILL on timeout/abort, 256 MB heap); replaces the in-process `node:vm` of D63/D73.
- D75: `browser_script` is registered only with `--sandbox` (flag only; refuses to start on Node < 22.13 instead of
  running unsandboxed); the Docker image runs `--http --sandbox`; `engines.node` back to >=20. A peer proxy offers the
  tool only if it was started with `--sandbox` itself.
- Refactors for readability: `service-worker.ts` and `ws-server.ts` split into modules; SonarQube smells in session code.
- D76 (owner request, 2026-12-22): `browser_script` now runs in the EXTENSION like qz — offscreen document + manifest
  sandbox page (null origin, CSP `connect-src 'none'`) + Blob Worker, `terminate()` on timeout/abort; every
  `browser.*` call runs through the normal command pipeline. Supersedes D74/D75: no node child, no `--sandbox` flag,
  Docker CMD back to `--http`. New manifest permission `offscreen` + `unsafe-eval` in the sandbox CSP (owner lifted
  those two hard limits for this feature); store gate allows exactly that one sink. Live E2E on Chromium: 10/10.
- D77: R26 (lines under an open drawer/modal leave the viewport outline, `⊘ N covered` footer) and R27
  (`browser_frames` injects immediately, 10 s cap instead of a 30 s hang, child-frame URLs without query).
  R26 checked in headless Chrome: open drawer → drawer only + `⊘ 7 covered`; closed → full page.

## R12 numbers (chars; old default = full-scope page 1)

| Page | old default | viewport (D61) | after D71/D72 | full page |
|---|---:|---:|---:|---:|
| tinhte.vn | 14,013 | 4,934 | — | 28,095 |
| facebook.com/Meta (logged out) | 14,569 | 6,869 | — | 14,569 |
| MDN JavaScript | 9,653 | 8,036 | 3,748 | 44,618 |

## Dogfood (2 waves × 3 roles, each role with its own server + Chrome for Testing)

- Plan 1 (server 0.5.1) manual E2E passed: stdio A (fake 0.5.0) → B (0.5.1) took the port, extension reconnected,
  A answered through the proxy and took the port back when B exited; stdin close freed the port.
- Wave 1 (edge / newbie / picky) → D71 + R21–R25 (D72). Wave 2 (rushed / breaker / mobile) → D73.
- Worst finding: `browser_script` sandbox escape to shell (user-breaker) — fixed in D73 with regression tests.
- Also fixed: 3 server crash/hang paths, a frozen tab after `while(true)` eval, wrong truncated counts, wrong codes
  for about:/unknown tabs, journal runs stuck "running", hidden content in outlines.

## Open

- Accepted with token off (D59 trust level, see D73): untagged peer frames bypass tab ownership; any local process can take
  the extension slot.
- SonarQube (scan of the tip, SCM off because of the worktree): 0 bugs, 1 intended vulnerability (the vm of D63/D73 — removed since D76: scripts run in the extension's sandbox Worker; re-scan),
  53 code smells, coverage server 70% / extension 57% (< 80 gate). Which smells to fix is waiting on the owner.
- Extension bundle is now unminified (~0.8 MB per entry, D67) — intended for store review.
