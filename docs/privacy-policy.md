---
title: Privacy Policy
permalink: /privacy-policy.html
redirect_from:
  - /privacy-policy/
---

# Privacy Policy — Browser Ext Agent

Last updated: 2026-12-10

Browser Ext Agent is a developer tool: it connects an AI agent running on your
own machine to your own browser, so the agent can debug and test web apps while
you watch.

## What the extension handles

While you have enabled the extension, it reads **website content** from the
browser tabs you are viewing — page text (snapshots), console output,
screenshots, and results of scripts the agent runs in the page. This data is
transmitted **only to the server process running on your own machine** over a
local WebSocket (`localhost`). It exists so your agent can see and operate the
page you are working on.

Secrets (password-type inputs) are masked before snapshots and screenshots are
returned.

## What we collect

**Nothing.** The extension has no analytics, no telemetry, and no developer-side
servers. We never receive your browsing data, and there is no account or
registration.

## Sharing

No data is shared with, sold to, or transferred to any third party by us. Your
page data goes only to the local server process you chose to run.

## Retention

We retain nothing (there is nothing to retain). Data handled by the extension
lives only in your machine's memory and your local server process. Disable the
extension and the connection is cut immediately.

## Permissions

- `tabs` — list and switch browser tabs
- `scripting` — inject page helpers (snapshot, click, type) into the active tab
  (or a background tab, only if you turn that on)
- `debugger` — dispatch real `isTrusted` clicks during trusted-click commands,
  and (only with "Also act in background tabs" on) emulate focus / capture
  screenshots of background tabs (a visible "being debugged" banner appears while attached)
- `storage` — remember your Enable toggle, server URL and token locally
- `offscreen` — host the sandboxed page where `browser_script` code from your own
  agent runs (no extension APIs, no network access; closed when the script ends)
- host access to all sites — the tool drives whatever page you open; commands
  execute only on the active tab unless you turn on "Also act in background tabs"
  in the popup (off by default)

## Changes

Changes to this policy will be published on this page with a new date.

## Contact

Open an issue at
[github.com/haipham22/browser-ext-agent/issues](https://github.com/haipham22/browser-ext-agent/issues).
