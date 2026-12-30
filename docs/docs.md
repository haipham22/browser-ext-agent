---
title: Docs
description: Set up Browser Ext Agent by hand, change its options, protect your pages and fix common problems.
---

# Docs

The quickest way in is the [skill](../#setup): install it and your agent does most of the setup. This page is for doing it by hand, changing options and fixing problems. For what to ask once it works, read the [guide](../guide/).

- [Set it up by hand](#set-it-up-by-hand)
- [Server options](#server-options)
- [Ask for a token](#ask-for-a-token)
- [Block sites and hide more secrets](#block-sites-and-hide-more-secrets)
- [Agent on another machine](#agent-on-another-machine)
- [Work in background tabs](#work-in-background-tabs)
- [Save a flow and run it again](#save-a-flow-and-run-it-again)
- [Attach files](#attach-files)
- [See what the agent did](#see-what-the-agent-did)
- [All 29 tools](#all-29-tools)
- [Fix a problem](#fix-a-problem)

## Set it up by hand

You need Node 20 or later and Chrome 116 or later. Edge and Brave work too.

### 1. Add the server to your agent

Claude Code:

```bash
claude mcp add browser-ext-agent -- npx -y browser-ext-agent
```

Codex:

```bash
codex mcp add browser-ext-agent -- npx -y browser-ext-agent
```

Cursor and other agents, in their MCP settings file:

```json
{
  "mcpServers": {
    "browser-ext-agent": {
      "command": "npx",
      "args": ["-y", "browser-ext-agent"]
    }
  }
}
```

Start a new agent session afterwards, so the tools load.

### 2. Install the extension

Get it from the [Chrome Web Store](https://chromewebstore.google.com/detail/browser-ext-agent/ciffdpepgaipjjeiffhpncaibijdfbpk) and pin it. To build it from source instead, follow [SETUP.md](https://github.com/haipham22/browser-ext-agent/blob/main/SETUP.md).

### 3. Turn it on

Click the extension icon and switch on **Agent may drive this browser**. The badge reads ON while it is connected. The server address is already right when everything runs on one computer.

### 4. Try it

Ask your agent: “Open example.com in my browser and tell me what is on the page.”

## Server options

Put options at the end of the command that starts the server:

```bash
claude mcp add browser-ext-agent -- npx -y browser-ext-agent --port 9000
```

| Option | Environment variable | What it does |
| --- | --- | --- |
| `--port` | `PORT` | Port the extension connects to. Default 8765. Change the address in the popup to match. |
| `--host` | `HOST` | Address to listen on. Default localhost. |
| `--token` | `EXT_TOKEN` | Ask for a token. Off by default. |
| `--http` | `MCP_HTTP=1` | Serve agents over HTTP at `/mcp` instead of stdio. |
| `--attach-dir` | `ATTACH_DIRS` | Folder the agent may attach files from. Repeat it for more folders. |
| `--cdp` | `CDP_URL` | Chrome debugging address, a fallback for `browser_eval`. |
| none | `SECRET_CONFIG_PATH` | Your own rules for [blocked sites and secrets](#block-sites-and-hide-more-secrets). |

An option wins over its environment variable.

## Ask for a token

Web pages can never connect to the server. Without a token, though, any program on your computer can. To require one, add `--token`:

```bash
claude mcp add browser-ext-agent -- npx -y browser-ext-agent --token
```

The server makes a token on its first start and keeps using it. Print it, then paste it into the extension popup:

```bash
cat ~/.config/browser-ext-agent/token
```

## Block sites and hide more secrets

Input values, password fields and common key formats are masked without any setup. To add your own rules, save a JSON file:

```json
{
  "blockedDomains": ["mybank.com", "*.internal.example.com"],
  "blockedSelectors": [".customer-email"],
  "sensitivePatterns": ["ACME-[0-9]{8}"]
}
```

Then give the server its full path:

```bash
claude mcp add browser-ext-agent -e SECRET_CONFIG_PATH=/full/path/rules.json -- npx -y browser-ext-agent
```

- **blockedDomains**: the agent cannot open, read or act on these sites.
- **blockedSelectors**: elements to treat as secret. Screenshots hide them.
- **sensitivePatterns**: text to black out, as regular expressions of up to 200 characters.

If the file is missing or has a mistake, the server refuses to start and says why.

Two limits to know: `browser_eval` returns what the page’s own code can read, unmasked. And a page can print a secret in a form no pattern knows, so block the sites you never want touched.

## Agent on another machine

Run the server on the computer that has Chrome:

```bash
npx -y browser-ext-agent --http --token
```

On the agent’s computer, open an SSH tunnel and leave it running:

```bash
ssh -N -L 8765:localhost:8765 <chrome-machine>
```

Then add the server there:

```bash
claude mcp add --transport http browser-ext-agent http://localhost:8765/mcp --header "Authorization: Bearer <token>"
```

You can skip the tunnel by starting the server with `--host 0.0.0.0`, but then the token, page text and screenshots travel unencrypted. Do that only on a network you trust.

To run the server in a container, see [Docker](../docker-mcp-catalog/).

## Work in background tabs

The agent normally works only in the tab you are looking at. If you switch tabs in the middle of a flow, it stops. Turn on **Also act in background tabs** in the popup and it can work in another tab while you keep yours.

When several agents share one browser, a tab belongs to the agent that first acted on it. The others can only read it until that agent’s session ends.

## Save a flow and run it again

After a flow of three or more actions works, the agent asks whether to save it and under what name. Next time, say “run search-docs with query = invoices”. Values that change are filled in on each run, and passwords are never stored.

Saved flows are listed in the side panel, where you can delete them. Tick **Sync with your Chrome account** there to have them in your other Chromes. It is off by default.

## Attach files

Ask “Attach report.pdf to the chat I have open”. The agent copies the file to a private folder and hands it to the page, without reading it into the conversation. The limits are 10 files at a time, 10 MiB each and 20 MiB in total.

To let it attach straight from a folder of yours, start the server with `--attach-dir /full/path`.

## See what the agent did

Open the popup and click **Activity log**. It lists the last 300 commands with their time, target and result, and is cleared when you close the browser. Typed text is masked until the page confirms the field was not a secret one.

## All 29 tools

You never need to name these. Your agent picks them.

| For | Tools, each starting with `browser_` |
| --- | --- |
| Looking | `snapshot`, `find`, `screenshot`, `frames`, `console_logs`, `eval` |
| Acting | `navigate`, `click`, `type`, `press`, `select_option`, `set_checked`, `scroll`, `handle_dialog` |
| Waiting | `wait_for` |
| Files | `attach_inbox`, `attach_files`, `unstage_files` |
| Many steps at once | `scenario`, `script` |
| Saved flows | `scenario_save`, `scenario_list`, `scenario_run`, `scenario_runs`, `scenario_delete` |
| Tabs | `tab_list`, `tab_new`, `tab_select`, `tab_close` |

## Fix a problem

| What you see | What to do |
| --- | --- |
| The agent has no browser tools | Add the server, then start a new agent session. |
| `EXTENSION_NOT_CONNECTED` | Switch the extension on in its popup, and check that the address and token match the server. |
| The switch is on but the badge is empty | The server is not running on that port. Start an agent session and check the port in the popup. |
| `EXTENSION_OUTDATED` | The message says which side to update. |
| `TAB_NOT_ACTIVE` | Go to that tab, or turn on **Also act in background tabs**. |
| `TAB_OWNED` | Another agent is using that tab. End its session or close the tab. |
| `DIALOG_OPEN` | A page dialog is waiting. Answer it yourself. |
| Chrome says it is being debugged | Normal. Chrome shows this during real clicks, scrolls and scripts. |
| The server will not start with your rules file | Read the reason in its log and fix the file. |

Still stuck? [Open an issue](https://github.com/haipham22/browser-ext-agent/issues).
