---
type: techstack
tier: T0
status: DRAFT
last_reviewed: "2026-12-22"
---

# TECHSTACK — browser-ext-agent

> Locked upfront, with a one-line reason in `DECISIONS.md`. Changing the stack after the lock breaks rule #1 — the trade-off must be logged.

---

## 1. Stack per target

<!-- Keep exactly ONE block below, named `app` — one app, one DB,
     one deploy place (rule #5), scaffold straight into the repo root per the stack skill.

     MULTI-TARGET PROJECTS ONLY: repeat the `### Target: <name>` block for every boundary/experience,
     named after the code folder. Keep the chosen choices + reasons even when they differ from the
     skill's default — don't swap Sequelize + Chakra for Prisma + shadcn just to match the skill.
     Delete rows the target doesn't use; add rows that exist in the project but aren't listed. -->

### Target: `server` (npm package, publish) và `extension` (Chrome MV3, không publish)

| Item | Choice | Version | Reason |
|---|---|---|---|
| Skill in use | custom | — | Browser-agent stack riêng, không thuộc Next/Nest/Go |
| Language | TypeScript (strict) | 7.1 (lint: 5.9, D145) | 1 ngôn ngữ cho cả 3 tầng — xem DECISIONS D2 |
| Runtime | Node.js | ≥ 20 (dev: 24); browser_script runs in the extension sandbox, not in Node (D76) | MCP SDK + ws run on Node; `npx` bin |
| WS server | `ws` | 8.18 | Nhẹ, chuẩn de-facto for Node WS |
| MCP SDK | `@modelcontextprotocol/sdk` | 1.x | Stdio transport + StreamableHTTPServerTransport (`--http`, D31), `server.registerTool()` API |
| Validation | zod | 4.6 | Protocol schema dùng chung server + extension |
| Extension target | Chrome MV3 | — | D5 |
| Bundler | esbuild | 0.28 | Bundle server (1 file) + extension 6 entries (extension unminified, zod Function sinks inert — D67) |
| Store gate | storecheck (exact) + scripts/check-store-bundle.mjs | 0.1.0 | CI cws job, before upload (D67) |
| Test runner | vitest | 5.1 | ESM-native, nhanh |
| Lint / format | ESLint + typescript-eslint (type-aware) · Prettier | 10 / 8 · 3 | Catches unawaited promises, one code style (D88) |
| Database | none | — | Server stateless |
| Deploy | npm publish (server); Chrome Web Store sau (extension) | — | D12 |

`Skill in use` = `custom` — không stack skill nào khớp browser-agent stack này.

## 2. Shared infrastructure

| Item | Choice | Version | Used by which target |
|---|---|---|---|
| Error tracking | none (v1) | — | — |
| Analytics | none (v1) | — | — |

## 3. Why this stack

TS xuyên suốt để protocol chia sẻ type giữa extension/server/agent-facing tool (D2); Node + `ws` vì agent chạy local qua stdio (D3/D12); Chrome MV3 vì user dùng Chrome-family (D5). Chi tiết từng quyết định xem DECISIONS D2–D14.

## 4. Version pinning

```
node >= 20 (dev: 24) · typescript 5.7 · zod 4.6 · ws 8.18 ·
@modelcontextprotocol/sdk 1.x · esbuild 0.28 · vitest 5.1 · @types/chrome 0.3
```

## 5. Command contract

| Command | What it does | Working? |
|---|---|---|
| `make dev` | `pnpm dev:server` (server + MCP stdio) | ✅ |
| `pnpm dev:server` | Chạy server (TS trực tiếp, node strip-types) | ✅ |
| `pnpm build` | Typecheck + bundle cả workspace | ✅ |
| `pnpm test` | vitest across all 3 packages (194 tests) | ✅ |
| `pnpm lint` | ESLint on the whole repo | ✅ |
| `pnpm format` / `pnpm format:check` | Prettier write / check (Markdown excluded) | ✅ |
| `make check` | lint + format check + extension typecheck + tests | ✅ |
| `node packages/server/release/index.js` | Chạy bin đúng như `npx` sẽ chạy | ✅ |
| `node packages/server/make-bin.mjs` | Bundle `packages/server/bin/mcp.js` (not committed, D39); also run by root `prepare` on `pnpm install` and on `npx github:...` installs | ✅ |
| `pnpm --filter extension exec node compile.mjs` | Bundle extension → `packages/extension/release/` (load unpacked) | ✅ |
| `make migrate` | n/a — không DB | — |
| `make deploy` | `pnpm publish` workspace server (D12) | ☐ khi lên npm |

## 6. Environment variables

Full list in `deployment/.env.example`.

| Variable | Used for | Target | Required? |
|---|---|---|---|
| PORT | WS port (default 8765) | server | No |
| HOST | Bind address (default localhost) | server | No |
| EXT_TOKEN | Shared secret (extension WS + Bearer for /mcp). Empty/`off` = no token (default, D59); `auto` = generate + persist `~/.config/browser-ext-agent/token` (D31); other = that value. Independent of HOST/MCP_HTTP | server + extension | No (off) |
| MCP_HTTP | `1`/`true` = phục vụ MCP qua HTTP `/mcp` thay vì stdio (D31) | server | No |
| SECRET_CONFIG_PATH | Đường dẫn secret-config.json (blockedDomains/sensitivePatterns) | server | No |
| SERVER_VERSION | Overrides the server's self-reported version (`pkgVersion`) — tests/E2E only, to fake an older/newer server for the peer handover (D60) | server | No |

## 7. Change log

| Date | Change | Reason |
|---|---|---|
| 2026-11-27 | Created from template | — |
| 2026-11-27 | Điền stack thật sau lần dựng v1 | Code v1 tồn tại |
| 2026-12-22 | Add ESLint + Prettier (D88) | ROADMAP R45 |
| 2026-12-21 | Add `SERVER_VERSION` env override for the peer version handshake (D60) | Server 0.5.1 handover |
