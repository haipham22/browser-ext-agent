# deployment/local/ — what belongs here

Local run artifacts, committed so they are reproducible:

- `Dockerfile` — container image for the MCP server (a builder stage bundles
  `packages/server/bin/mcp.js` from source, the runtime stage adds
  `playwright-core`); run it directly with
  `docker run -p 8765:8765` (see `docs/docker-mcp-catalog.md`)
- `harness/` — live test rig: server + Chrome for Testing with the extension + sample pages, a call runner,
  a failover check and the SonarQube scan (see `../README.md`, D114)
- `seed/` — checkout page + saved scenario for manual tests (R61)
- `.env` — your filled-in copy of `../.env.example` (never committed)

Nothing here ships to production; the image built from this directory is the
runtime artifact, not a deployment target.

## Three things easy to forget

1. There is no database in this stack — no compose/init.sql applies.
2. `bin/mcp.js` is NOT committed (D39): the Dockerfile builds it from the
   sources in the build context — no `pnpm -r build` needed before `docker build`.
3. The extension connects to the HOST's published port (default 8765) — only
   one listener can own it; stop any local dev server first.
