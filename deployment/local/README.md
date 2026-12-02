# deployment/local/ — what belongs here

Local run artifacts, committed so they are reproducible:

- `Dockerfile` — container image for the MCP server (self-contained
  `packages/server/bin/mcp.js` + `playwright-core`); run it directly with
  `docker run -p 8765:8765` (see `docs/docker-mcp-catalog.md`)
- `.env` — your filled-in copy of `../.env.example` (never committed)

Nothing here ships to production; the image built from this directory is the
runtime artifact, not a deployment target.

## Three things easy to forget

1. There is no database in this stack — no compose/init.sql applies.
2. `bin/mcp.js` is committed and baked into the image: run `pnpm -r build`
   before `docker build`, or you ship a stale bundle.
3. The extension connects to the HOST's published port (default 8765) — only
   one listener can own it; stop any local dev server first.

## Three things easy to forget

1. The dev command must start the database itself (compose up, wait, migrate,
   seed). Users never run compose by hand.
2. Seed data is a testing prerequisite, not an afterthought — realistic data
   from `context/PRD.md` first, tests second.
3. One compose file for the whole system, not one per service — one command up,
   one command down.
