# Image for Docker MCP Toolkit / `docker mcp gateway`.
# Multi-stage: the builder bundles bin/mcp.js from source (it is not committed,
# D39); the runtime stage below stays minimal.
# on the build machine's own chip: the bundle is pure JS, and node crashes under arm64 emulation (D141)
FROM --platform=$BUILDPLATFORM node:24-alpine AS builder
WORKDIR /src
RUN npm install -g pnpm@11
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/server/package.json packages/server/
COPY packages/shared/package.json packages/shared/
COPY packages/extension/package.json packages/extension/
# root deps only (esbuild + what the bundle imports); scripts off: `prepare`
# needs the sources, copied in the next layer
RUN pnpm install --frozen-lockfile --ignore-scripts --filter browser-ext-agent
COPY packages/server/src packages/server/src
COPY packages/server/make-bin.mjs packages/server/
COPY packages/shared/src packages/shared/src
COPY packages/shared/revision.mjs packages/shared/
RUN node packages/server/make-bin.mjs
#
# node:24-alpine (same major as dev + CI) + tarball-extracted playwright-core: the bundle is pure JS
# and playwright-core only connects over CDP to the host's Chrome (it never
# launches browsers here), so no glibc, no browsers, no package manager in
# the image. Pins must be bumped together with packages/server/package.json.
FROM node:24-alpine
WORKDIR /app

COPY --from=builder /src/packages/server/bin/mcp.js /app/mcp.js
# the server reads its version here; without it, it says 0.0.0 and yields the port to any other server
COPY package.json /package.json

# wget+tar in one RUN so the tarball never lives in its own layer
RUN wget -qO /tmp/pc.tgz https://registry.npmjs.org/playwright-core/-/playwright-core-1.65.1.tgz \
  && mkdir -p /app/node_modules/playwright-core \
  && tar -xzf /tmp/pc.tgz -C /app/node_modules/playwright-core --strip-components=1 \
  && rm /tmp/pc.tgz

# 0.0.0.0 is required so the host's Chrome extension can reach the published
# port. The server's own token default is off (D59); this image presets
# EXT_TOKEN=auto (generated token, new per container unless a volume on
# /root/.config/browser-ext-agent). Override with -e EXT_TOKEN=<value>, or
# -e EXT_TOKEN=off to run without one.
ENV HOST=0.0.0.0 \
    PORT=8765 \
    EXT_TOKEN=auto

ENTRYPOINT ["node", "/app/mcp.js"]
# MCP over HTTP at /mcp on the same port (D31). CMD rather than ENV so that
# `docker exec -i <ct> node /app/mcp.js` still gets a stdio peer proxy. browser_script needs no flag: it runs in the
# extension's sandbox, not in this container (D76).
CMD ["--http"]
