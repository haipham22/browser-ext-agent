# Changelog

## Unreleased — security hardening

No wire-protocol change (`PROTOCOL_VERSION` unchanged). Rebuild and reload the extension, then restart the server.

### Security

- **WebSocket Origin check.** The server refuses a WebSocket upgrade (403) from any web page, even with `--token off`. Only the extension (`chrome-extension://`, `moz-extension://`) or a local program without an `Origin` header may connect. The extension token is compared in constant time. (D50)
- **Internal frames stay internal.** Tool calls can no longer send `apply_config` / `cancel`. `browser_scenario` steps accept only page and tab actions: config push, cancel, `run_*` and `scenario_*` are refused. A peer server cannot push config, and can cancel only its own commands. (D50)
- **blockedDomains everywhere.** Every command that reads or acts on a page checks the tab's current address, so `tab_new`, redirects and later commands no longer bypass the list. `tab_list` hides the url and title of blocked tabs. Blocked iframes cannot be used through `frameId`, and their `src` is hidden in snapshots. (D49)
- **`browser_eval` CDP fallback** now runs only when the extension is not connected or is outdated. It never runs after `DOMAIN_BLOCKED`, a JS error or a timeout, and it honours blockedDomains itself. (D51)
- **Console logs:** entries are redacted with `sensitivePatterns` and labelled `source: "page"` (untrusted). The in-page console hook stays inactive until the extension is enabled. (D49)
- **No unconfigured window:** the secret config travels with every page command. Content scripts can no longer read `chrome.storage.session` (activity log, secret hashes). (D49)
- **Activity log** masks typed text until the field is known not to be secret, and applies `sensitivePatterns`. (D49)
- **ReDoS guard** for `sensitivePatterns`: patterns over 200 characters, or with nested quantifiers, are skipped. Redaction input is capped at 100k characters. (D49)
- **LAN warning:** binding outside localhost prints a warning that traffic (token, snapshots, typed passwords) is unencrypted. README/SETUP describe the SSH-tunnel setup. (D51)
- WebSocket `maxPayload` is lowered to 32 MiB. (D50)

### Fixes

- `browser_scenario`: a step's own `tabId` (e.g. `tab_select {tabId: 5}`) is no longer overwritten by the run-wide one. (D50)
- Proxy mode connects to the host the owner is bound to (a LAN-IP bind used to loop forever). It backs off between attempts and gives up after 8. Requests in flight fail at once when the owner dies, instead of after 30s. (D51)
- `/mcp` sessions expire after 30 min idle and are capped at 32. (D51)
- Content scripts are bundled as IIFE, so the two MAIN-world scripts no longer share minified globals with each other or with the page. (D49)
