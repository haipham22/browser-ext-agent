# Deployment — browser-ext-agent

"How to run this project" lives here, not in the repo root. Three rules:

1. `.env.example` is the ONE env file ever committed — variable NAMES and
   descriptions only, never real values. Copy it to `deployment/local/.env`,
   fill it in, and never commit that copy.
2. The real `.env` is never committed. Anything secret (credentials, keys,
   connection strings with passwords) stays out of git.
3. Local run artifacts live in `deployment/local/` — compose files, seed data,
   init SQL, dev Dockerfiles. The repo root stays clean.

There is no database in this stack: nothing to start before a test but the server, Chrome with the
extension, and a page to act on — `deployment/local/harness/` starts all three.

## Local seed (R61)

With a server running (`npx browser-ext-agent --http`, extension connected):

    node deployment/local/seed/seed.mjs [http://localhost:8765/mcp] [8811] [bearer-token]

It serves `deployment/local/seed/checkout.html` on 127.0.0.1:8811 (a checkout form, a 40-item inner scroll list,
a delayed `role=status` confirmation, a load-time console warning) and saves the scenario `seed-checkout`
(param `name`) so a manual or dogfood test starts with a page and a saved flow. The staging inbox is per MCP
session, so files are staged by each test itself.

## Live harness (D114)

Unit tests run on a fake DOM; the harness runs the real chain agent → MCP → WebSocket → extension → Chrome tab.
Needs a Chrome for Testing binary (`npx playwright install chromium` prints where it goes; Chrome stable ignores
`--load-extension`) and a build (`pnpm -r build`).

    CHROMIUM=<chrome-for-testing-binary> node deployment/local/harness/harness.mjs
    node deployment/local/harness/run-calls.mjs deployment/local/harness/smoke.json [maxChars] [port]
    node deployment/local/harness/failover-live.mjs [port]

- `harness.mjs` — `--http` server on `HARNESS_PORT` (8799), a fresh Chrome profile with the extension loaded,
  wired and switched on, and the pages of `harness/site/` on 127.0.0.1:`SITE_PORT` (8811). `MOBILE=1` = a
  390x844 touch viewport; `VW` / `VH` set the size; `SERVER_VERSION` fakes the server version (D60 handover);
  `nosrv` = Chrome only. Rebuild + restart it after an extension change, or every call fails EXTENSION_OUTDATED.
- `run-calls.mjs` — plays the agent: runs `[[tool, args], ...]` from a JSON file and prints each answer (exit
  line counts the errors). `smoke.json` walks the main tools in 14 calls; all 14 answer without an error.
- `failover-live.mjs` — a stdio server joins as proxy, calls through it, kills the owner and waits for the proxy
  to take the port (D23); with `SERVER_VERSION` newer it checks the proxy stays one (D60).
- `sonar-scan.sh` — local SonarQube scan, one project per package, quality gate awaited (D109). Needs
  `sonar-scanner` and a SonarQube at `SONAR_HOST_URL`; a temporary token is minted with
  `SONAR_ADMIN_USER` / `SONAR_ADMIN_PASSWORD` and revoked on exit.
