# Image for Docker MCP Toolkit / `docker mcp gateway`.
# Rebuild the bundle first so bin/mcp.js is fresh: `pnpm -r build`
# (bin/mcp.js is committed; this image does NOT re-build from src).
#
# node:22-alpine + tarball-extracted playwright-core: the bundle is pure JS
# and playwright-core only connects over CDP to the host's Chrome (it never
# launches browsers here), so no glibc, no browsers, no package manager in
# the image. Pins must be bumped together with packages/server/package.json.
FROM node:22-alpine
WORKDIR /app

COPY packages/server/bin/mcp.js /app/mcp.js

# wget+tar in one RUN so the tarball never lives in its own layer
RUN wget -qO /tmp/pc.tgz https://registry.npmjs.org/playwright-core/-/playwright-core-1.65.1.tgz \
  && mkdir -p /app/node_modules/playwright-core \
  && tar -xzf /tmp/pc.tgz -C /app/node_modules/playwright-core --strip-components=1 \
  && rm /tmp/pc.tgz

# 0.0.0.0 is required so the host's Chrome extension can reach the published
# port. No EXT_TOKEN -> auto-generated token (D31), new per container unless
# -e EXT_TOKEN=... or a volume on /root/.config/browser-ext-agent.
ENV HOST=0.0.0.0 \
    PORT=8765

ENTRYPOINT ["node", "/app/mcp.js"]
# MCP over HTTP at /mcp on the same port (D31). CMD rather than ENV so that
# `docker exec -i <ct> node /app/mcp.js` still gets a stdio peer proxy.
CMD ["--http"]
