---
title: Privacy Policy
permalink: /privacy-policy.html
redirect_from:
  - /privacy-policy/
  - /privacy/
---

# Privacy Policy — Browser Ext Agent

Last updated: 2026-12-27

Browser Ext Agent is a developer tool: it connects an AI agent running on your
own machine to your own browser, so the agent can debug and test web apps while
you watch.

## What the extension handles

While you have enabled the extension, it reads **website content** from the
browser tabs you are viewing — page text (snapshots), console output,
screenshots, and results of scripts the agent runs in the page. Console output is
recorded in every open web page from the moment it loads, held in that page's memory,
and sent only when the agent asks for it. This data is
transmitted **only to the server address set in the popup**, over a WebSocket. By
default that is the server process on your own machine (`localhost`); if you enter
the address of another machine, the data goes there instead. It exists so your
agent can see and operate the page you are working on.

Values of input fields, and text that looks like a token or key, are masked in
snapshots; password, one-time-code and card fields are also hidden in screenshots,
inside embedded frames too.
Masking cannot recognise every secret a page displays, and it does not apply to
the results of JavaScript your agent runs in the page (`browser_eval`).

## What we collect

**Nothing.** The extension has no analytics, no telemetry, and no developer-side
servers. We never receive your browsing data, and there is no account or
registration.

## Sharing

No data is shared with, sold to, or transferred to any third party by us. The
server passes page data to the AI agent you connected to it. If that agent uses a
cloud AI provider, the data it reads may be sent to that provider under the
provider's own terms; choose an agent you trust.

## Retention

We, the developers, retain nothing, because we receive nothing. The extension keeps
the following in Chrome's extension storage on your own device:

- **Settings** — the Enable and "Also act in background tabs" toggles, server URL
  and token. Kept until you change them or remove the extension.
- **Saved flows** — only the flows saved for replay: their steps, including page
  addresses and typed text. Values typed into secret fields are refused. Kept until
  you delete them in the side panel or remove the extension. Off by default: if you
  tick *Sync with your Chrome account* in the side panel, each saved flow is also
  copied to Chrome's own sync storage, so it appears in every Chrome signed in to your
  Google account with sync on. Google stores that copy under its Chrome sync terms;
  we never receive it. Unticking stops the copying; flows already synced stay in your
  account until you delete them.
- **Recent flow runs** — the last 20 runs: flow name, step types, status, times and
  error codes. No page content.
- **Activity log** — the last 300 agent commands: target, parameters, status and a
  short result summary, which can include short pieces of page text. Cleared when
  the browser closes, or when you press Clear in the side panel.
- **Session safeguards** — the masking rules sent by your server, and one-way hashes
  of values typed into secret fields, each with the value's length and a short
  checksum, used to keep those values out of saved flows and the activity log. Cleared
  when the browser closes.

Turning the extension off cuts the connection immediately. Removing it deletes
everything listed above.

## Permissions

- `tabs` — list and switch browser tabs
- `scripting` — inject page helpers (snapshot, click, type) into the active tab
  (or a background tab, only if you turn that on), and record console output from
  page load while the extension is enabled
- `debugger` — dispatch real `isTrusted` clicks, key presses and scrolls, run
  JavaScript your agent asks for in the page, answer page dialogs, and (only
  with "Also act in background tabs" on) emulate focus / capture screenshots of
  background tabs (a visible "being debugged" banner appears while attached)
- `storage` — keep the items listed under Retention on your device, and (only if you
  turn it on) sync saved flows through your Chrome account
- `sidePanel` — show the activity log and your saved flows, so you can see what the
  agent does and delete flows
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
