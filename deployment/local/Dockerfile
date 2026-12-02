# Image for Docker MCP Toolkit / `docker mcp gateway`.
# Rebuild the bundle first so bin/mcp.js is fresh: `pnpm -r build`
# (bin/mcp.js is committed; this image does NOT re-build from src).
FROM node:22-slim
WORKDIR /app

COPY packages/server/bin/mcp.js /app/mcp.js

# playwright-core is the bundle's only esbuild external — lazy-loaded for the
# browser_eval CDP fallback (D21/D22); everything else is already bundled.
RUN corepack enable pnpm \
  && corepack pnpm init \
  && corepack pnpm add playwright-core@1.65.1 \
  && corepack pnpm store prune

# 0.0.0.0 is required so the host's Chrome extension can reach the published
# port — which per D13 makes EXT_TOKEN mandatory at runtime (no default here).
ENV HOST=0.0.0.0 \
    PORT=8765

ENTRYPOINT ["node", "/app/mcp.js"]
