.PHONY: build test check

build:
	pnpm install --frozen-lockfile
	pnpm build

test:
	pnpm test

check:
	pnpm --filter @haipham22/browser-ext-agent-extension exec tsc --noEmit
	pnpm test
