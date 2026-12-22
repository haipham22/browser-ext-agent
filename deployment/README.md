# Deployment — browser-ext-agent

"How to run this project" lives here, not in the repo root. Three rules:

1. `.env.example` is the ONE env file ever committed — variable NAMES and
   descriptions only, never real values. Copy it to `deployment/local/.env`,
   fill it in, and never commit that copy.
2. The real `.env` is never committed. Anything secret (credentials, keys,
   connection strings with passwords) stays out of git.
3. Local run artifacts live in `deployment/local/` — compose files, seed data,
   init SQL, dev Dockerfiles. The repo root stays clean.

Each stack's dev command owns its database startup: `pnpm dev` starts Postgres
itself (compose up, wait-for-ready, migrate, seed). Users never run compose by
hand and never guess a startup order.

Seed data is a prerequisite for testing, not an afterthought. Seed from the
sample-data section of `context/PRD.md` so tests exercise realistic data.

## Local seed (R61)

With a server running (`npx browser-ext-agent --http`, extension connected):

    node deployment/local/seed/seed.mjs [http://localhost:8765/mcp] [8811] [bearer-token]

It serves `deployment/local/seed/checkout.html` on 127.0.0.1:8811 (a checkout form, a 40-item inner scroll list,
a delayed `role=status` confirmation, a load-time console warning) and saves the scenario `seed-checkout`
(param `name`) so a manual or dogfood test starts with a page and a saved flow. The staging inbox is per MCP
session, so files are staged by each test itself.
