.PHONY: build test check

build:
	pnpm install --frozen-lockfile
	pnpm build

test:
	pnpm test

check:
	pnpm lint
	pnpm format:check
	pnpm --filter @haipham22/browser-ext-agent-extension exec tsc --noEmit
	pnpm test

# --- context pack: standard targets (dev/build/check/migrate) ---
dev:
	pnpm dev:server

migrate:
	@echo "n/a — stateless server, no database"
