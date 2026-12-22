# Docker — container image & Docker MCP Toolkit

How to run `@haipham22/browser-ext-agent` as a container, and the measured
status of the Docker MCP Toolkit (`docker mcp`) integration.

## TL;DR

- **Works**: run the container yourself; it serves MCP over HTTP at
  `/mcp` on the published port (§2, D31). The extension reaches the same port.
- **Does not work today**: the `docker mcp gateway` cannot host this server —
  its containers get **no published ports and no env** (verified against
  docker 29.10 / Docker MCP Toolkit, 2026-12-02). The extension needs a
  host-reachable `ws://localhost:8765`, so the gateway's stdio-only model
  cannot serve it. Details in §4.

## 1. Build the image

```bash
docker build -t haipham22/browser-ext-agent:dev -f deployment/local/Dockerfile .
```

A builder stage bundles `packages/server/bin/mcp.js` from source (the bundle is
not committed, D39); the runtime image ships that bundle plus `playwright-core` (its only esbuild external
— the lazy `browser_eval` CDP fallback, D21/D22). The container defaults
`HOST=0.0.0.0`, `EXT_TOKEN=auto` and runs with `--http --sandbox` (`browser_script` on — the container bounds it, D75). The image generates a
token into `/root/.config/browser-ext-agent/token` (D31) — it changes whenever
the container is recreated, so pass `-e EXT_TOKEN=...` or mount that directory
(`-e EXT_TOKEN=off` runs without a token; the server default outside the image
is off, D59).

## 2. The working path: `docker run` + MCP client over HTTP

```bash
docker run -d --name browser-ext-agent \
  -p 8765:8765 -e EXT_TOKEN=<your-token> \
  haipham22/browser-ext-agent:dev
```

Then register it with your MCP client (example: Claude Code) — from this host or
any machine that can reach the port:

```bash
claude mcp add --transport http browser-ext-agent http://localhost:8765/mcp \
  --header "Authorization: Bearer <your-token>"
```

The old stdio path still works (`claude mcp add browser-ext-agent -- docker exec -i
browser-ext-agent node /app/mcp.js --sandbox`): that process joins the container's
server as a peer proxy (D23) and reads the same token file. A proxy registers tools from
its own flags, so keep `--sandbox` there if the agent should get `browser_script` (D75).

Port rule: only one listener can own host port 8765. If a local `npx`/dev
server is already running, stop it first, or publish another host port
(`-p 8766:8765`) and set the extension config to `ws://localhost:8766`.

## 3. Catalog artifacts (deployment/mcp-catalog/)

`server.yaml` (docker/mcp-registry schema) + `tools.json` (generated from the
server's own `tools/list`) exist so the server can be contributed to the
official Docker MCP Catalog (PR to docker/mcp-registry) or used by other
catalog tooling that supports ports.

## 4. Why the `docker mcp gateway` cannot host it (measured 2026-12-02)

With the server registered via `file://` into a `docker mcp profile`, the
gateway started the container as:

```
docker run --rm -i --init --security-opt no-new-privileges --cpus 1 --memory 2Gb \
  --pull never -l docker-mcp-name=bea-test -l docker-mcp-transport=stdio \
  haipham22/browser-ext-agent:dev
```

No `-e` and no `-p`: no env, no published ports. At the time, with the image default
`HOST=0.0.0.0`, the missing `EXT_TOKEN` tripped the server's own D13 validation
and the process exited — the gateway logged `Can't start bea-test: ... initialize: EOF`.
(Since D31 the token is auto-generated, but the port problem below remains.)
Even with a working secret channel, the extension could never reach the WS
port inside an unpublished container, so the gateway model cannot serve this
server as-is. Re-check when docker mcp adds port support to server entries.
