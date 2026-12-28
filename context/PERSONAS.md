---
type: personas
tier: T0
status: LOCKED
last_reviewed: "2026-12-18"
---

# PERSONAS — browser-ext-agent

## Personas

| ID | Profile | Context | Granted capabilities | Main flow |
|---|---|---|---|---|
| `P-OWNER` | Solo developer using an AI coding agent (Claude Code / MCP client) daily | Runs local server (`--http` or stdio) + Chrome MV3 extension loaded in their real browser profile | Enable/disable extension in popup, configure WS URL + token + background tabs, view/clear Activity log & delete saved scenarios in sidepanel, invoke all public MCP browser tools via valid bearer token | Start server -> open popup -> enter URL/token -> toggle Enable -> drive real web page (navigate, snapshot, click, type, select, check, wait, console logs, attach files, save/run scenario) -> inspect Activity log in sidepanel -> toggle Disable |
| `P-SECOND-SESSION` | Second concurrent MCP HTTP client (another agent session on the same server) | Connects to `/mcp` with valid bearer token as a distinct MCP session | Own isolated staging inbox (`browser_attach_inbox`), own MCP session lifecycle, standard browser tools | Initialize second MCP session -> get private inbox -> cannot read/unstage `P-OWNER`'s staged files -> cannot cancel another peer's in-flight commands |
| `P-UNTRUSTED` | Untrusted web page or unauthenticated caller | Page open in a tab or script attempting unauthorized WS/HTTP access | Read-only page rendering only; zero server/extension control | Blocked from cross-origin `/mcp` (403), missing/wrong bearer token (401), web `Origin` WS upgrade (403), bad WS token (close 4001), internal actions (`apply_config`/`cancel`), blocked domains (`DOMAIN_BLOCKED`), secret values in snapshots/logs/scenarios (`SCENARIO_SECRET_VALUE`), and staging inbox escape (`ATTACH_REFUSED`) |

## Role x Action Authorization Matrix

| Action / Boundary | `P-OWNER` | `P-SECOND-SESSION` | `P-UNTRUSTED` |
|---|---|---|---|
| `POST /mcp` (valid bearer, no `Origin`) | Allow | Allow | Deny (401 / 403) |
| WS upgrade (`Origin: https://evil.test`) | — | — | Deny (403) |
| WS connect (wrong `?token=`) | — | — | Deny (close 4001) |
| Control browser while extension disabled | Deny (`EXTENSION_NOT_CONNECTED`) | Deny | Deny |
| Act on `blockedDomains` tab/URL | Deny (`DOMAIN_BLOCKED`) | Deny (`DOMAIN_BLOCKED`) | Deny |
| Send internal `apply_config` / `cancel` via scenario or tool | Deny (`INVALID_PARAMS`) | Deny (`INVALID_PARAMS`) | Deny |
| Save scenario with literal secret into password/OTP field | Deny (`SCENARIO_SECRET_VALUE`) | Deny (`SCENARIO_SECRET_VALUE`) | Deny |
| Read/unstage files outside own session inbox | Deny (`ATTACH_REFUSED`) | Deny (`ATTACH_REFUSED`) | Deny |
| Change a tab another session (HTTP or stdio) claimed (D70, D124) | Deny (`TAB_OWNED`) | Deny (`TAB_OWNED`) | Deny |
| Read (snapshot / find) a tab another session claimed | Allow | Allow | Deny |
