# Server 0.5.1 — orphan-process fix + version handover (spec for autonomous agent)

You are the project engineer for `browser-ext-agent`. Execute this spec end to end,
autonomously. Read `CLAUDE.md` and the `context/` pack first — they are the source
of truth. Log every design decision you make as a `D`-row in `context/DECISIONS.md`
(this work is decision **D60**; use the next free id for any extra decisions).

## Problem (why this release exists)

1. In stdio mode the server never watches stdin. When the MCP client (Claude Code)
   exits, stdin closes but the WS server keeps the event loop alive, so the process
   is orphaned forever and keeps holding the port (observed: 3 days).
2. When a NEWER server starts while an OLDER one owns the port, the newcomer can
   only become a proxy. There is no version exchange, so the old owner never yields.

## Already in the working tree (commit as part of this work)

Uncommitted changes in `packages/server/src/index.ts`, `src/peer-client.ts`,
`test/security.test.ts`: the owner's `4001` token-rejection close is now surfaced
once (`CLOSE_BAD_TOKEN = 4001`, `TOKEN_REJECTED_RETRY_MS = 30_000`, quiet proxy
retries after rejection). Keep these changes; extend, don't revert.

## Tasks

### A. stdio server exits when the MCP client goes away (root cause)

- In `packages/server/src/index.ts`, stdio mode only: on `process.stdin`
  `end`/`close`, run the existing `shutdown()` path.
- Do NOT apply to `--http` (daemon mode; stdin is closed from the start there).
- After this, no new orphan processes: the port is freed when the Claude Code
  session ends.

### B. Newer peer takes the port from an older owner

1. Peer advertises its version on connect: `?role=peer&version=<x.y.z>&http=<0|1>`
   (extend the existing `peerUrl()` in `peer-client.ts`; the owner reads its own
   version from `package.json` or an injected constant — make it overridable for
   tests).
2. Owner checks the peer AFTER the existing token check. If the peer's version is
   strictly newer (semver compare), the owner yields:
   - close its WS listener;
   - close the extension socket with close code `1012` (service restart) — the
     extension already reconnects with backoff on `1012`, no extension change;
   - close the peer socket with close code `4002` (handover) — the peer, on
     receiving `4002`, calls `becomeOwner()` immediately (no 2 s wait);
   - after ~1 s, the old owner converts itself to a proxy of the new owner; its
     MCP stdio session stays alive.
3. Yield rules (do not break HTTP):
   - An owner running `--http` yields ONLY to a peer with `http=1`; otherwise
     agents calling `/mcp` would lose their endpoint.
   - Equal versions → no yield (current behavior preserved). Older peer → no yield.
4. Security: only a peer that passed the token check may trigger a handover. With
   token off, local processes could already control the browser, so this opens no
   new hole.

### C. Old owners (≤ 0.5.0) — no auto-kill, instructions only

Do NOT kill foreign processes (an old owner may still serve a live session).
Instead: when a peer is rejected for a bad token, or the owner never answers the
version handshake, log one-time guidance to find and stop the old owner, e.g.
`lsof -i :8765` then `kill <pid>`. The existing `4001` rejection log already
exists in the working tree — add the `lsof`/`kill` hint to it. Do NOT add a
`--replace` flag (rejected: YAGNI).

### D. Tests, docs, release

Tests (add to `packages/server/test/`, name them clearly):

1. stdio: stdin `end`/`close` → process exits (and does NOT exit in `--http` mode).
2. Newer peer connects → owner yields: peer gets `4002`, becomes owner; old owner
   ends up proxying to it.
3. Same-version peer → no yield; older peer → no yield.
4. `--http` owner + stdio (`http=0`) newer peer → no yield.
5. Peer that failed the token check → no handover.

Docs (same-commit rule — dead docs are bugs):

- Append **D60** to `context/DECISIONS.md` (one row: decision / why / assumption /
  rollback). Fix any text in `context/ARCHITECTURE.md` (peer flow) or
  `context/TECHSTACK.md` that this change negates.
- README: mention the handover + stdin-exit behavior if the README describes
  multiple servers / token rejection.

Release (server track only — D55; the extension does NOT change):

- Bump root `package.json` to `0.5.1`.
- Prepend `## [0.5.1] (2026-12-21)` to `CHANGELOG.md` using the emoji-grouped
  template from CLAUDE.md (Features: stdin exit + handover; the `4001` rejection
  UX fix from the working tree goes under Bug Fixes).
- Commit the whole thing (may be split: feat commit(s) + `chore(release): server 0.5.1`).
- Push and tag `v0.5.1`. Run `npm publish` only if credentials are available;
  if it fails, stop and report — do not retry blindly.

## Constraints

- Repo law: `context/shared/CONVENTIONS.md`; new/changed doc and comment lines in
  English. Never edit `packages/server/bin/` (build output; project hook blocks it).
  Build with `pnpm -r build` instead.
- New env vars (if any) must be added to `deployment/.env.example` (names only).
- YAGNI/KISS: no flags beyond what this spec names, no generic plugin system.
- Verify honestly: report test output as-is; a failing test is a finding, not
  something to skip.

## Verification checklist (check every box before reporting done)

- [ ] `pnpm -r build` passes; `pnpm -C packages/server test` passes (old + new tests).
- [ ] Test 1: stdio server exits when stdin closes; `--http` server does not.
- [ ] Test 2: newer peer → owner yields, peer gets `4002` and owns the port
      immediately, old owner proxies; extension socket was closed with `1012`.
- [ ] Test 3: equal version → no yield; older version → no yield.
- [ ] Test 4: `--http` owner does not yield to a stdio peer.
- [ ] Test 5: token-rejected peer cannot trigger handover.
- [ ] Manual E2E once: start server A (old owner, version can be faked lower),
      start server B (newer) with one extension attached → B owns the port,
      extension reconnected to B, A still runs as proxy and its stdio MCP session
      still answers a tool call.
- [ ] `4001` rejection log includes the `lsof` / `kill` hint.
- [ ] D60 row exists in `context/DECISIONS.md`; ARCHITECTURE/TECHSTACK/README
      synced in the same commit.
- [ ] `CHANGELOG.md` has a `## [0.5.1]` entry with unique headings; root
      `package.json` = 0.5.1; extension manifest untouched; tag `v0.5.1` pushed.
- [ ] Working-tree `4001` changes are committed (not lost).
