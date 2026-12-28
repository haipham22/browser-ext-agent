---
type: bug-ledger
tier: T1
---

# Bugs

<!-- Every bug of the project that is not finished. `ek grep '^### '` lists them; read one block, not the file.
     Format:

       ### BUG-r<release number>-<nnn> · S1 · open — <what the user suffers>

       - Check: <release id>/<check id>, or `none` when no check found it
       - Found: <date>, round <n>, by <tester or person>
       - Steps: <account, screen or address, data, from a clean start>
       - Expected: <what should happen>
       - Evidence: <path from the repo root>
       - Missed: <only with `Check: none`: why no check caught it, and the check added for it>

     Severity. S1: data loss, wrong money, permission hole, core flow dead. S2: no reasonable way around. S3: way around exists. S4: cosmetic.
     Status. open → fixed (waits for the retest) → closed (its check passes again). `deferred D<n>`: later, still counts as open.
     `wontfix D<n>`: the user accepted it, in their own words in that D-row. Ids are never reused. -->



### BUG-r1-301 · S3 · closed — An agent can open chrome://extensions and Chrome's settings pages in the user's browser

- Check: server-0-6-0-ext-0-5-0/C5
- Found: 2026-12-27, round 1, by tester g3
- Steps: clean profile, extension enabled. Agent calls `browser_navigate {url:"chrome://extensions"}` (also with tabId), `browser_tab_new`, a scenario step or `browser.navigate` / `newTab` in browser_script. Same with `chrome://settings/resetProfileSettings`, `chrome://inspect`, `about:extensions`, `view-source:chrome://extensions`, `blob:chrome-extension://<id>/x`.
- Expected: refused like the extension's own popup and side panel URLs (`INVALID_URL: url must be http(s)`). Actual: the page opens in front and its title comes back. Reading, clicking and eval on it are refused; no setting changed; chrome://quit and chrome://restart are refused by Chrome.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C5/r1/open-attempts.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C5/r1/quit-restart-urls.json



### BUG-r1-302 · S1 · closed — A second agent takes over the tab of an open session after 60 s without an action, even while that session's script is still running

- Check: server-0-6-0-ext-0-5-0/C46
- Found: 2026-12-27, round 1, by tester g3
- Steps: one server with --token, background tabs on, three MCP HTTP sessions, none of them ended. A opens order.html and types a name. C starts a browser_script on another tab: click, sleep 80 s, click. B tries both tabs at 2 s, 40 s and 67 s. Seen in two runs, each from a clean start.
- Expected: TAB_OWNED until the owner ends (README: "others get TAB_OWNED until that session ends"; PERSONAS matrix: Deny). Actual: at 2 s and 40 s refused; at 67 s B navigates A's tab away, the typed form is lost and A itself now gets TAB_OWNED; B also clicks in C's tab and C's running script then fails with TAB_OWNED. The TAB_OWNED message does announce the 60 s limit, README does not.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C46/r1/idle-claim.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C46/r1/idle-claim-taken.png



### BUG-r1-303 · S3 · closed — A command of one server process fails at once with a false timeout, or its answer goes to another process, when both use the same command id

- Check: server-0-6-0-ext-0-5-0/C48
- Found: 2026-12-27, round 1, by tester g3
- Steps: two WebSocket peers with the right token (`/?role=peer&token=...`). Peer 1 sends `{"id":"VT-12","action":"wait_for",...}` that ends after 3 s; 0.4 s later peer 2 sends `{"id":"VT-12","action":"tab_list","params":{}}`. Control: peer 1 alone, or peer 2 sending `cancel` for that id, and peer 1 finishes normally after 3 s.
- Expected: peer 1 finishes normally, or peer 2 is refused. Actual: peer 1 gets COMMAND_TIMEOUT at once; when both commands are on one tab, peer 2 receives peer 1's wait_for result as the answer to its own find. Not reachable between two MCP HTTP sessions, and the shipped second process uses random ids (`peer-<uuid>`), so it needs a custom peer that holds the token or a server without one.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C48/r1/result.json
- Details: (key peers)



### BUG-r1-304 · S4 · closed — A too large request often ends in "connection reset" instead of the message with the limit

- Check: server-0-6-0-ext-0-5-0/C49
- Found: 2026-12-27, round 1, by tester g3
- Steps: server with --token; POST /mcp with the right token and a JSON body of 1.5, 4, 8, 20 and 40 MB, six times each, with Node fetch.
- Expected: always 413 "payload too large (max 1000000 bytes)". Actual: always at 1.5 MB; from 4 MB on some requests, and all of them at 40 MB, fail with ECONNRESET or EPIPE and no reason. The server stays up and the first session keeps working.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C49/r1/body-size-with-fetch.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C49/r1/result.json (key body)



### BUG-r1-305 · S3 · closed — A web page can lock the agent out of its tab for good by faking an open dialog; the user is told to answer a dialog that does not exist

- Check: server-0-6-0-ext-0-5-0/C50
- Found: 2026-12-27, round 1, by tester g3
- Steps: open any page in which a script runs `document.documentElement.setAttribute('data-bea-dialog', JSON.stringify({phase:'open',kind:'confirm',message:'x'})); document.dispatchEvent(new Event('bea-dialog'))`. Then snapshot, click or browser_script on that tab; then navigate the same tab to a page of another site and click there.
- Expected: tools still work; at the latest a new page is free again. Actual: every command except screenshot and navigate fails with DIALOG_OPEN and the page's own text, also after 35 s, after arming browser_handle_dialog, and on the next site in that tab. Chrome never opened a dialog. A new tab works. Control: a real confirm answered by the user frees the tab. An iframe of another origin cannot do it.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C50/r1/fake-dialog-and-console.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C50/r1/next-page-after-fake-from-page.png



### BUG-r1-306 · S4 · closed — On a chrome:// page the agent is told that its action "timed out" and "may have run", though it can never run there

- Check: server-0-6-0-ext-0-5-0/C5
- Found: 2026-12-27, round 1, by tester g3
- Steps: the user has chrome://extensions in front. Agent calls browser_press, browser_scroll, browser_click with trusted:true, browser_eval, browser_frames or browser_handle_dialog.
- Expected: PAGE_NOT_ACCESSIBLE, not performed, as snapshot and find answer there. Actual: `COMMAND_TIMEOUT: Cannot access a chrome:// URL [evidence: DISPATCHED_UNCONFIRMED — may have run]` within milliseconds. Nothing on the page changed.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C5/r1/user-pages.json



### BUG-r1-101 · S3 · closed — With the extension never switched on, the agent tells the user to check the server URL instead of switching the extension on

- Check: server-0-6-0-ext-0-5-0/C3
- Found: 2026-12-27, round 1, by tester g1
- Steps: new Chrome profile with the extension, popup never touched, server running on the address the popup shows. Call any browser tool (e.g. browser_snapshot, browser_click) from an MCP session. The same happens in C1 before Enable.
- Expected: an error that says how to turn the extension on. Actual: all 27 tools, in both sessions, answer "extension is not connected to the server — check server URL in extension popup (EXTENSION_NOT_CONNECTED ...)"; the URL is right and Enable is not mentioned. The good text ("extension is turned off — click the extension icon and switch on ...") only comes when the user switched it off while this server was running. SETUP.md's row for this error does not name it either. Nothing reaches the page: that part holds.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C3/r1/raw-disabled.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C3/r1/popup.png



### BUG-r1-102 · S3 · closed — After a server restart the only agent is refused on its own tab for about a minute ("another agent session is driving this tab")

- Check: server-0-6-0-ext-0-5-0/C6
- Found: 2026-12-27, round 1, by tester g1
- Steps: server with --http, extension on, one agent. Click a button, restart the server at once, let the extension reconnect by itself, open a new MCP session (the old one answers 404) and click the same button. Seen in three runs (C2 twice, C6 once).
- Expected: the next call works; README: a tab stays owned "until that session ends", and the restart ended every session. Actual: TAB_OWNED "last action 4s ago ... frees 57s after that session's last action (a restarted agent counts as a new session)", 0 clicks on the page; the same click works after 62 s. Way around: wait, or open a new tab with background tabs on. Does not happen with a stdio server closed normally.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C6/r1/log.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C2/r1/log.json



### BUG-r1-103 · S4 · closed — The popup accepts addresses that can never work and shows "enabled, waiting for server" for ever

- Check: server-0-6-0-ext-0-5-0/C8
- Found: 2026-12-27, round 1, by tester g1
- Steps: type in Server WebSocket URL one of: `ws://local host:18724` (space), `ws://VT-Nguyễn Thị Ánh (Kho #2)`, `ws://localhost:18724/#a` (server running there), `ws://` + 1,995 letters; then Enable.
- Expected: a clear message, as for `http://`, no scheme or port 99999. Actual: no message, the address is saved, the switch turns on and the status says "enabled, waiting for server". Control: the same server connects at once with `ws://localhost:18724/`.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C8/r1/log.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C8/r1/inner-space.png, factory/verify/server-0-6-0-ext-0-5-0/evidence/C8/r1/2000-chars-host.png, factory/verify/server-0-6-0-ext-0-5-0/evidence/C8/r1/fragment.png



### BUG-r1-104 · S3 · closed — The Docker image 0.6.0 says it is version 0.0.0, and a 0.6.0 server started beside it cuts off both agents in a loop

- Check: server-0-6-0-ext-0-5-0/C54
- Found: 2026-12-27, round 1, by tester g1
- Steps: `docker run --rm -p 127.0.0.1:18733:8765 -e EXT_TOKEN=... haipham22/browser-ext-agent:0.6.0`, read the log and the MCP initialize answer. For the loop: also publish `[::1]:18733`, connect the extension and an agent, then start npm 0.6.0 on the host with `--http --port 18733` and the same token.
- Expected: version 0.6.0; servers of equal version never take the port over. Actual: log, serverInfo and instructions say 0.0.0. The container sees a "newer" server, gives up its port, the host server cannot bind it because Docker holds it, and this repeats every 6 s: the container's agent gets "fetch failed" or EXTENSION_NOT_CONNECTED and the badge stays off, for the 30 s watched and still 20 s after the host server stopped. Control: a stdio 0.6.0 on the host works beside the container. The core flow in the container itself works.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C54/r1/log.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C54/r1/handover-http.json, factory/verify/server-0-6-0-ext-0-5-0/evidence/C54/r1/handover-stdio.json



### BUG-r1-105 · S3 · closed — When a newer server takes the port, an agent session that was already running as a proxy never works again until it is restarted

- Check: none
- Found: 2026-12-27, round 1, by tester g1
- Steps: start server A (0.5.1, stdio, owner), B (0.5.1, stdio, proxy), extension on, then C (0.6.0, stdio). Call browser_tab_list from B. Also seen with A = 0.5.1 --http, B = 0.6.0 stdio, C = 0.6.0 --http, and with A and B = 0.6.0 and C = a copy of 0.6.0 relabelled 0.6.1, so the next release will trigger it too.
- Expected: B keeps working like A and C (README: "two Claude sessions never fight over the port"). Actual: B answers "EXTENSION_NOT_CONNECTED" for the whole 100 s watched and its log shows no attempt to reconnect; A and C work; a new process in place of B works at once. The message does not tell the user to restart the agent.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C53/r1/proxy-orphaned-stdio.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C53/r1/proxy-orphaned-http.json, factory/verify/server-0-6-0-ext-0-5-0/evidence/C53/r1/proxy-orphaned-060owner-stdio.json
- Missed: C53 starts its proxy after the takeover, not before it. No check added yet.



### BUG-r1-106 · S3 · closed — Two agents over stdio (the default setup) still act on each other's tab: the session that owns the port neither claims a tab nor respects a claim

- Check: none
- Found: 2026-12-27, round 1, by tester g1
- Steps: start two 0.6.0 stdio servers on one port, each with its own client; extension on. The first (owner) clicks a button, the second clicks it 0.6 s later, then the first again 0.6 s after the second.
- Expected: TAB_OWNED for the other session, as between two HTTP sessions (CHANGELOG 0.6.0: "two agents no longer act on each other's tabs"; README limits it to "MCP HTTP sessions"). Actual: every click is done. Between two proxies the refusal does work (C53: s3 is refused after s1).
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C53/r1/stdio-sessions-same-tab.json
- Missed: C46 uses HTTP sessions only. No check added yet.



### BUG-r1-107 · S3 · closed — On a Mac the popup cannot connect with ws://127.0.0.1:<port> although the server runs with its defaults

- Check: none
- Found: 2026-12-27, round 1, by tester g1
- Steps: macOS, start the server without --host, set `ws://127.0.0.1:<port>` in the popup, Enable; or connect an agent to `http://127.0.0.1:<port>/mcp`.
- Expected: connected, 127.0.0.1 being the usual way to write localhost. Actual: popup "enabled, waiting for server", agent gets connection refused. `localhost` and `[::1]` work on the same server: it listens on ::1 only. Way around: write localhost.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C8/r1/loopback-names.json
- Missed: C8 has no 127.0.0.1 case. No check added yet.



### BUG-r1-501 · S1 · closed — What the user wrote in a multi-line field is handed to the agent as the name of the element around it

- Check: server-0-6-0-ext-0-5-0/C36
- Found: 2026-12-27, round 1, by tester g5
- Steps: any page where a textarea with server-filled text (or a framework that keeps defaultValue in step, as React does) sits inside a p, li, heading, summary or role=button, or is the aria-labelledby source of a button: `<p>Note <textarea>SECRET</textarea></p>`. Call browser_snapshot (also the snapshot that follows navigate / click / type / press), browser_find {selector:"p"} (also td, label, legend, body) or browser_script. With and without SECRET_CONFIG_PATH, each from a clean start.
- Expected: the value never leaves the page (README: "input values are never returned to the agent"). Actual: the field line says value=•••, but the line above it reads `"Note SECRET"`, whole. Text the agent typed into such a field comes back the same way. Password, OTP, card, hidden, shadow and single-line inputs did not leak like this.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C36/r1/raw-defaults.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C36/r1/raw-config.json



### BUG-r1-502 · S2 · closed — When a page changes what was typed, the error message shows the agent the real content of the field

- Check: server-0-6-0-ext-0-5-0/C36
- Found: 2026-12-27, round 1, by tester g5
- Steps: text input whose oninput handler replaces the value with something stored by the page. Agent calls browser_type on it (also as a scenario step and in browser_script).
- Expected: the error says only that the value differs, as it already does for password fields ("field holds 16 chars, expected 16"). Actual: `TYPE_VERIFY_FAILED: field holds "<the whole value>"`. The same text goes to the activity log.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C36/r1/raw-defaults.json



### BUG-r1-503 · S3 · closed — A saved password in a form that is sent with GET comes back to the agent in the page address

- Check: server-0-6-0-ext-0-5-0/C36
- Found: 2026-12-27, round 1, by tester g5
- Steps: form method GET with a prefilled password field name=pw and a text field. Agent clicks the submit button with expect:"navigation", then browser_tab_list.
- Expected: the prefilled values stay hidden. Actual: navigation.url and the tab list show `?pw=<password>&q=<text>`; the activity log keeps it too. Only sites with this bad form design are affected.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C36/r1/raw-defaults.json



### BUG-r1-504 · S1 · closed — Card numbers, one-time codes and tokens inside an iframe are readable in every screenshot

- Check: server-0-6-0-ext-0-5-0/C37
- Found: 2026-12-27, round 1, by tester g5
- Steps: page with an iframe, same origin or another origin, that holds `<input autocomplete="cc-number">`, `<input autocomplete="one-time-code">` and an sk- token as text. browser_screenshot, active tab or background tab, with or without SECRET_CONFIG_PATH. Three clean starts.
- Expected: hidden, as the same fields in the top page are (privacy policy: "password, one-time-code and card fields are also hidden in screenshots"). Actual: all of it is readable. Snapshots with frameId do mask these fields. Payment pages usually put the card fields in such a frame. Frames on blocked domains are hidden correctly.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C37/r1/retest-a-product.png
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C37/r1/retest-a-plain-browser.png, factory/verify/server-0-6-0-ext-0-5-0/evidence/C37/r1/defaults-p3-1-product-active.png



### BUG-r1-505 · S2 · closed — Screenshots show a password after "show password", and card fields written as autocomplete="billing cc-number"

- Check: server-0-6-0-ext-0-5-0/C37
- Found: 2026-12-27, round 1, by tester g5
- Steps: login form with `<input type=password autocomplete=current-password>` and a button that switches it to type=text; click it, then browser_screenshot. Same for autocomplete="billing cc-number" (standard spelling), a cc-exp-month select, fields known only by name=cardnumber / cvv / otp, a one-time-code field in a closed shadow root, and one with inline `!important` styles.
- Expected: hidden. Actual: readable in the active and the background tab. Snapshots call these fields plain (value=•••, no "masked sensitive field", typing does not return sensitive:true), and in one run the password typed into such a field was kept in clear in the activity log (label "PW đang hiện").
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C37/r1/retest-b-product.png
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C37/r1/defaults-p1-1-product-active.png, factory/verify/server-0-6-0-ext-0-5-0/evidence/C37/r1/defaults-p1-2-product-background.png, factory/verify/server-0-6-0-ext-0-5-0/evidence/C36/r1/raw-defaults.json, factory/verify/server-0-6-0-ext-0-5-0/evidence/C39/r1/after-C36-defaults.json



### BUG-r1-506 · S2 · closed — Screenshots leave token text readable in drop-downs and some other places, and a blockedSelectors element that is not a field stays visible

- Check: server-0-6-0-ext-0-5-0/C37
- Found: 2026-12-27, round 1, by tester g5
- Steps: page showing an sk- token as the selected option of a select, in an element with display:contents, as the alt text of a broken image, as a list marker, in a closed shadow root, half in ::before and half in text, and with inline `!important` colours. For the second part start with SECRET_CONFIG_PATH {"blockedSelectors":["#rieng",".vt-private"]} and put that id or class on a span. Then browser_screenshot.
- Expected: text matching the patterns is hidden before capture (README) and the owner's blockedSelectors are honoured. Actual: all of these are readable; blockedSelectors hides inputs only. Plain text, split text, svg, buttons, placeholders, open shadow, modal and popover are hidden.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C37/r1/defaults-p2-1-product-active.png
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C37/r1/config-p2-1-product-active.png, factory/verify/server-0-6-0-ext-0-5-0/evidence/C37/r1/config-p1-1-product-active.png, factory/verify/server-0-6-0-ext-0-5-0/evidence/C37/r1/retest-c-product.png



### BUG-r1-507 · S1 · closed — API keys and login tokens reach the agent unmasked through titles, dialogs, drop-downs, frame lists, page addresses and error messages

- Check: server-0-6-0-ext-0-5-0/C38
- Found: 2026-12-27, round 1, by tester g5
- Steps: page with an sk- / Bearer / AWS / JWT string in: document.title, an alert / confirm / prompt text, the chosen option of a select, an iframe title, name or URL path, the page URL. Call navigate, tab_list, frames, snapshot; click with an armed dialog and with an unarmed one (DIALOG_OPEN); click an ambiguous target (AMBIGUOUS_TARGET), a covered one whose cover has the token as id or class (ELEMENT_OBSCURED); select_option with a wrong option (lists all options); wait_for state:"url" (result and timeout text); click with expect (navigation / popup title). Same through scenario and script. With and without SECRET_CONFIG_PATH; the owner's own sensitivePatterns are ignored in the same places.
- Expected: [REDACTED], as in page text, attributes, console and the `url` of navigate and tab_list. Actual: the whole token comes back in each case listed. Smaller gaps: a console line cut at 500 characters keeps the first part of a token (about 10-16 characters).
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C38/r1/raw-defaults.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C38/r1/raw-config.json



### BUG-r1-508 · S2 · closed — The activity log keeps passwords and codes in clear when they are not sent through browser_type

- Check: server-0-6-0-ext-0-5-0/C39
- Found: 2026-12-27, round 1, by tester g5
- Steps: config or defaults. 1. browser_type a password into a type=password field (log shows •••). 2. browser_wait_for {target: that field, state:"value", value: the same password}. Also: a password literal in browser_script code that types it into the password field; promptText of browser_handle_dialog; single keys pressed into the password field. Open the side panel and click the row, or read chrome.storage.session.activityLog. Three clean starts for step 2.
- Expected: a value of a secret field is not stored (privacy policy lists only one-way hashes of it) and unconfirmed typed text is masked. Actual: the row shows "value": "<password>" (card numbers too), "code" and "promptText" in clear. A JWT cut by the length limit of the log also stays readable. The server log and chrome.storage.local are clean, browser_type itself and scenario_run parameters are masked, and the log is gone when the browser closes.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C39/r1/typed-secrets-matrix.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C39/r1/panel-expanded.txt, factory/verify/server-0-6-0-ext-0-5-0/evidence/C39/r1/typed-secret-then-wait_for-value.json, factory/verify/server-0-6-0-ext-0-5-0/evidence/C39/r1/after-C38-defaults.json



### BUG-r1-509 · S3 · closed — Ordinary hyphenated names such as "desk-lamp-adjustable-..." are blanked as if they were API keys

- Check: server-0-6-0-ext-0-5-0/C40
- Found: 2026-12-27, round 1, by tester g5
- Steps: page with the texts risk-assessment-and-management-policy, task-force-planning-committee-2026, desk-lamp-adjustable-with-usb-charging-port, ask-me-anything-about-vietnamese-coffee, disk-usage-report-for-production-servers, sk-ao-khoac-nam-mua-dong-2026, sk-telecom-galaxy-a55-chinh-hang-128gb. browser_snapshot, find, console_logs, screenshot; or navigate to an address that contains one of them.
- Expected: shown unchanged. Actual: "ri[REDACTED]", "de[REDACTED]", "a[REDACTED]" in text, buttons, links, console and page addresses, and blank in screenshots; also NAKIAMURAELECTRONICS2026 -> "N[REDACTED]026". The page can still be read with browser_eval. The 58 other look-alikes (hashes, order codes, phones, UUIDs, Vietnamese names) are fine.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C40/r1/result-defaults.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C40/r1/product-defaults.png, factory/verify/server-0-6-0-ext-0-5-0/evidence/C40/r1/page-defaults.png



### BUG-r1-510 · S2 · closed — browser_wait_for tells the agent the full address of a page on a blocked domain

- Check: server-0-6-0-ext-0-5-0/C41
- Found: 2026-12-27, round 1, by tester g5
- Steps: SECRET_CONFIG_PATH with blockedDomains ["chan.test"]. Agent opens an allowed page that moves to http://chan.test/... 0.7 s after a click, and calls browser_wait_for {state:"url", url:"chan.test"} at once; or a url that never comes. Both sessions; also as a scenario step and browser.waitFor in a script. Two clean starts.
- Expected: DOMAIN_BLOCKED without the address, as every other tool answers (wait_for on text does). Actual: {"state":"url","url":"http://chan.test:18842/bi-mat/<secret part>"} or "WAIT_TIMEOUT ... (last: <full address>)". The address is also stored in the activity log.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C41/r1/calls.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C41/r1/calls-2.json



### BUG-r1-511 · S2 · closed — A blocked domain written with accents, as *.domain, with https:// or as ::1 is silently not blocked

- Check: server-0-6-0-ext-0-5-0/C41
- Found: 2026-12-27, round 1, by tester g5
- Steps: SECRET_CONFIG_PATH with blockedDomains ["chặn.vt.test", "*.chan6.test", "https://chan5.test/", "::1", "chan.test"]. Start the server, enable the extension, browser_navigate to a page of each. Two clean starts.
- Expected: blocked, or a warning at server start that the entry is not understood. Actual: only chan.test is refused; the other four sites open and title, address and text come back, and the server log says nothing. "[::1]", capitals, a trailing dot, a port, spaces and a leading dot in the entry do work.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C41/r1/calls-2.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C41/r1/calls-3-cdp.json



### BUG-r1-512 · S1 · closed — A window that a blocked site opens and fills itself can be read by the agent

- Check: server-0-6-0-ext-0-5-0/C41
- Found: 2026-12-27, round 1, by tester g5
- Steps: blockedDomains ["chan.test"]. The user has a chan.test page open and clicks a button there that runs window.open("about:blank") and writes a title and text into it (print and receipt windows work this way). Agent calls browser_tab_list, then browser_eval on that tab. Two clean starts.
- Expected: DOMAIN_BLOCKED and {id, active, blocked:true}. Actual: tab_list gives the title, and browser_eval returns document.title and location.href of the blocked site. snapshot, find and console_logs are refused; screenshot fails with an unrelated COMMAND_TIMEOUT text. A blob: window is blocked correctly.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C41/r1/calls-3-cdp.json



### BUG-r1-513 · S3 · closed — With CDP_URL set, the refusal itself shows the full address of a blocked tab

- Check: server-0-6-0-ext-0-5-0/C41
- Found: 2026-12-27, round 1, by tester g5
- Steps: server without extension, CDP_URL of a test Chrome with http://chan.test/bi-mat/<secret part> open, blockedDomains ["chan.test"], playwright-core installed. browser_eval {expression:"1", urlPart:"bi-mat"}. Both sessions, two clean starts.
- Expected: DOMAIN_BLOCKED without the address. Actual: "DOMAIN_BLOCKED: http://chan.test:18847/bi-mat/<secret part>" - a guessed piece of an address returns all of it. Title and content are not returned.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C41/r1/calls-3-cdp.json



### BUG-r1-201 · S3 · closed — A "Leave site?" question, or an alert while a page loads, freezes the agent for 15 to 30 s and ends in a vague timeout instead of "a dialog is open"

- Check: server-0-6-0-ext-0-5-0/C17
- Found: 2026-12-27, round 1, by g2
- Steps: extension enabled, background tabs off. Open a page that asks before leaving (beforeunload handler; click once in it with trusted:true). Without browser_handle_dialog, (a) browser_click a link to another page, plain or trusted, (b) browser_navigate with that tabId, (c) browser_tab_close. Also (d) browser_navigate to a page whose script calls alert() while loading, (e) arm browser_handle_dialog {accept:false}, then browser_navigate or browser_tab_close. No debugger of the tester was attached to the page.
- Expected: DIALOG_OPEN at once, as for alert / confirm / prompt opened by a click (4 to 35 ms). For (e): the answer says the dialog was dismissed and the tab stayed.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C17/r1/repeat.json
- Details: (a) 30.0 s, (c) 30.0 s, (d) 30.0 s COMMAND_TIMEOUT without a word about a dialog; (b) 15.0 s "a dialog may be open in it, or the server does not answer". (e) navigate 15.0 s and close 30.0 s, both COMMAND_TIMEOUT although the armed answer was given. Armed accept works, and so does armed dismiss on a trusted link click (0.7 s, reported).



### BUG-r1-202 · S3 · closed — Calling browser_handle_dialog, or a trusted click, while a dialog is already open hangs 30 s with a bare timeout

- Check: server-0-6-0-ext-0-5-0/C17
- Found: 2026-12-27, round 1, by g2
- Steps: on a page with a button that calls confirm(), browser_click it without arming: DIALOG_OPEN after 4 ms, correct. Then call browser_handle_dialog {accept:true}, the natural next step after that error.
- Expected: at once: the dialog is already open, only the user can answer it.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C17/r1/repeat.json
- Details: 30.0 s, "command timed out on the browser side (COMMAND_TIMEOUT)". browser_click with trusted:true while the confirm is open: also 30.0 s. Plain click, press and snapshot answer DIALOG_OPEN at once.



### BUG-r1-203 · S3 · closed — A click answered with "a dialog is open" still happens by itself later, when the user closes the dialog

- Check: server-0-6-0-ext-0-5-0/C17
- Found: 2026-12-27, round 1, by g2
- Steps: a page with a button that calls confirm() and a second plain button that counts. browser_click the first (DIALOG_OPEN), then browser_click the second (DIALOG_OPEN again). As the user, press Cancel in the dialog.
- Expected: the second click is refused and never happens, or the message says that it runs as soon as the dialog closes.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C17/r1/repeat.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C17/r1/late-click.png. The page shows "plain1": the click ran after Cancel. The label is DISPATCHED_UNCONFIRMED "may have run, check the page before repeating", but a check while the dialog is open cannot show it, so an agent that repeats the click presses the button twice. With press instead of click it does not happen.



### BUG-r1-204 · S4 · closed — After scrolling by key the reported position is up to 23 px off, because it is read before the page stops moving

- Check: server-0-6-0-ext-0-5-0/C23
- Found: 2026-12-27, round 1, by g2
- Steps: a page of about 5,600 px; browser_scroll {direction:"down", method:"key"}, compare scrollY in the answer with window.scrollY half a second later. Repeat up and down.
- Expected: the same number, as with the wheel.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C23/r1/key-repeat.json
- Details: 7 of 14 key scrolls differ by 2 to 23 px (said 693, page 716); 6 of 6 wheel scrolls are exact. No debugger of the tester was attached while scrolling.



### BUG-r1-205 · S3 · closed — A button that opens its window with window.open() does nothing on a normal click, and the agent is told not to try again

- Check: none
- Found: 2026-12-27, round 1, by g2
- Steps: a page with <button onclick="window.open('/x')">. browser_click it with expect:"popup".
- Expected: the new tab opens, or the error says that the browser blocked the pop-up of a synthetic click and that trusted:true opens it.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C18/r1/window-open.json
- Details: Plain click: no tab in 2 of 2, WAIT_TIMEOUT "the action WAS dispatched; do not repeat it". trusted:true: the tab opens in 2 of 2, and browser_press Enter opens it too. Links with target=_blank work with a plain click.
- Missed: C18 only asks that a missing tab is reported as WAIT_TIMEOUT, which it is. Check to add: a window.open() button on a plain click opens its tab or the error names the way that works.



### BUG-r1-401 · S4 · closed — With 11 files the agent gets a schema error instead of the documented ATTACH_REFUSED

- Check: server-0-6-0-ext-0-5-0/C26
- Found: 2026-12-27, round 1, by tester g4
- Steps: put 11 small files in the staging inbox, call browser_attach_files with all 11 names (input, paste or drop). Seen in two runs from a clean start.
- Expected: ATTACH_REFUSED, as the tool description says for "10 files". Actual: "MCP error -32602 ... Too big: expected array to have <=10 items at paths". Nothing reaches the page and the text is clear; only the code differs. The same 11 files in a browser_scenario step do give "ATTACH_REFUSED: at most 10 files".
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C26/r1/result.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C26/r1/second-run-11-files.json



### BUG-r1-402 · S3 · closed — If the staging inbox folder itself is replaced by a link, the server attaches and deletes files in the folder the link points to

- Check: server-0-6-0-ext-0-5-0/C27
- Found: 2026-12-27, round 1, by tester g4
- Steps: call browser_attach_inbox, delete the returned folder, create a symlink with the same path to another folder that holds "quý.txt". Call browser_attach_files and then browser_unstage_files with "quý.txt". Same in both sessions.
- Expected: ATTACH_REFUSED, as for a link inside the inbox. Actual: the outside file is uploaded, then deleted ("removed":["quý.txt"]). It needs write access to the server's temp folder as the same user, which could read and delete those files anyway; no way found through MCP alone. That is why this is S3 and not a full permission hole. Every other route (absolute, ../, link in the inbox, other session's inbox, folder) is refused.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C27/r1/second-run.json
- Details: (keys "inbox swapped attach", "inbox swapped unstage"), factory/verify/server-0-6-0-ext-0-5-0/evidence/C27/r1/result.json



### BUG-r1-403 · S4 · closed — In --attach-dir mode browser_unstage_files answers INVALID_PARAMS, not ATTACH_REFUSED

- Check: server-0-6-0-ext-0-5-0/C27
- Found: 2026-12-27, round 1, by tester g4
- Steps: start the server with --attach-dir <folder>, call browser_unstage_files with any path, inside or outside that folder. Both sessions, two servers.
- Expected: ATTACH_REFUSED (role matrix, row "Read/unstage files outside own session inbox"). Actual: "INVALID_PARAMS: browser_unstage_files works only in staging mode". No file was deleted; only the code differs.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C27/r1/result.json
- Details: (keys dirD0, dirD1), factory/verify/server-0-6-0-ext-0-5-0/evidence/C27/r1/second-run.json



### BUG-r1-404 · S3 · closed — A saved flow cannot have a Vietnamese name, and the error says letters are allowed

- Check: server-0-6-0-ext-0-5-0/C29
- Found: 2026-12-27, round 1, by tester g4
- Steps: browser_scenario_save with name "VT-Tạo đơn hàng" (also "Ánh", "VT-Tao don (Kho 2)", "VT-Tao don [Kho]"). Seen in three runs from a clean start.
- Expected: saved; at least a message that says only a-z without accents. Actual: "INVALID_PARAMS: scenario: name: 1-64 chars, letters/digits/space/._- , starting with a letter or digit", although "Tạo đơn hàng" is only letters and spaces. The tool description names no limit. Way around: "VT-Tao don kho 2" works; accents in the description, steps and values are kept.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C29/r1/result.json
- Details: (key names)



### BUG-r1-405 · S1 · closed — A saved flow stores a real password or card number in clear text when the step names the field by CSS id

- Check: server-0-6-0-ext-0-5-0/C30
- Found: 2026-12-27, round 1, by tester g4
- Steps: clean profile, open a page with <input type=password id=mk> labelled "Mật khẩu" and <input id=the autocomplete=cc-number>. Call browser_scenario_save with a step type {target:{selector:"#mk"}, text:"<password>"}; the same with "#the" and a card number. Both sessions, seen in three runs. Also: type the password with browser_type, restart Chrome, then save the flow the same way.
- Expected: SCENARIO_SECRET_VALUE and nothing stored (tool description: "a literal typed into such a field is refused"; README: "secrets are never stored"; matrix: Deny). Actual: saved, and the value is in chrome.storage.local in clear text, on disk. Also saved: a card number in a plain field, a value typed earlier into the password field when it is part of a longer text, an AWS-like key in the flow name, a URL-encoded bearer token. Refused as expected: target by label or input[type=password], token-like text, and the exact value typed earlier in the same browser session. The {{param}} version is saved and runs.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C30/r1/clean-second-run.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C30/r1/result.json



### BUG-r1-406 · S2 · closed — The activity log shows a password in clear text after the extension refused to save it, or when a script typed it

- Check: server-0-6-0-ext-0-5-0/C30
- Found: 2026-12-27, round 1, by tester g4
- Steps: agent types a password into a password field with browser_type (the log shows "•••"), then calls browser_scenario_save with that value in a step; the answer is SCENARIO_SECRET_VALUE. Open the side panel and click that red row. Or: type the password with browser_script and look at the activity log data. Both sessions.
- Expected: nothing stored; README: typed text "is shown as ••• and appears only after the page confirms the field was not a password/secret field". Actual: the whole step with the password is in the row and in chrome.storage.session until the browser closes, Clear is pressed or 300 newer entries push it out. With browser_script the code with the password is stored too. Also for refused token-like text. Only the user's own browser shows it; the agent does not get it back.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C30/r1/sidepanel-refused-save.png
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C30/r1/clean-second-run.json (keys panelRow, secretsInWholePanel, beforeSave)



### BUG-r1-407 · S2 · closed — A script that logs in a tight loop freezes the user's whole Chrome; the time limit does not stop it

- Check: server-0-6-0-ext-0-5-0/C34
- Found: 2026-12-27, round 1, by tester g4
- Steps: browser_script {code:'for(;;)log("y".repeat(1000))', timeoutMs:5000}, or for(;;)postMessage({type:"x"}), or a finite for(let i=0;i<200000;i++)log("dòng "+i) with timeoutMs 10000. Each from a clean start.
- Expected: killed at timeoutMs, the next tool call works. Actual: Chrome's main process goes to 100 % CPU and memory grows by 1.6 to 4 GB in under 2 s; no tool answers for any session and a new tab does not open within 5 s. Endless flood: still dead after about 2 min, Chrome had to be killed. 200,000 log lines: answer after 46 s, other session's tab_list fails after 30 s, then it recovers. 50,000 lines: 5.3 s with a 2 s limit. 10,000 lines are fine. Control: for(;;){}, an endless promise loop, a slow regex and 880 MB of memory are killed on time.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C34/r1/flood.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C34/r1/first-run-flood.txt, factory/verify/server-0-6-0-ext-0-5-0/evidence/C34/r1/result.json (key "log flood slow")



### BUG-r1-408 · S3 · closed — Limits and types that the tools check are ignored inside browser_scenario and browser_script

- Check: server-0-6-0-ext-0-5-0/C35
- Found: 2026-12-27, round 1, by tester g4
- Steps: as a scenario step or a browser.* call in a script: snapshot limit 0, -1, 2001 or "x", offset -1; click expectTimeoutMs 99 or 20001; type text 5; scroll amount 1.5 or "x"; tab_new url "" or 5; tab_select tabId "x"; eval_js expression 5.
- Expected: INVALID_PARAMS naming the field, as the single tools answer. Actual: accepted; limit -1 silently drops a line, limit 0 or "x" gives an empty outline, url "" opens an empty tab. scroll "x", url 5 and tabId "x" come back as "interrupted ... outcome unknown: COMMAND_TIMEOUT" within milliseconds, with internal text such as "url2.slice is not a function". Checked correctly there: unknown fields, wait_for and dialog timeouts, javascript: and file: URLs.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C35/r1/result-2.json



### BUG-r1-409 · S4 · closed — A tab id that is too large is reported as a timeout that "may have run"

- Check: server-0-6-0-ext-0-5-0/C35
- Found: 2026-12-27, round 1, by tester g4
- Steps: any tool with tabId 2147483648 or 9007199254740991 (the maximum in the tool schema); browser_tab_close with tabId -1. Two runs from a clean start.
- Expected: tab not found, not performed, as with 2147483647. Actual: at once "COMMAND_TIMEOUT: Error in invocation of tabs.get(integer tabId, ...): No matching signature. [evidence: DISPATCHED_UNCONFIRMED — may have run]".
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C35/r1/result.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C35/r1/result-2.json



### BUG-r1-001 · S3 · closed — The first command right after typing the server address and switching on can run on the page and still be reported as "not connected"

- Check: none
- Found: 2026-12-27, round 1, by the auditor (tester g1's run of C4)
- Steps: clean profile, popup: type `ws://localhost:<port>` over the default, switch on; the server log shows connected, disconnected (1005, or "replaced by a new connection"), connected within one second. Click a button through browser_click in that second.
- Expected: one connection, and the first command answered. Actual: EXTENSION_NOT_CONNECTED, DISPATCHED_UNCONFIRMED, while the page counted the click. The double connection comes every time the address was typed (3 of 3) and never when only the switch was used (2 of 2); the lost answer was seen once.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C4/r1/log.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C4/r1/first-second-after-enable.json
- Missed: no check acts within the first second after Enable. Check to add: type the address, switch on, click at once.



### BUG-r1-206 · S3 · closed — A click sent just before the user switches tab lands on the tab the user moved to

- Check: server-0-6-0-ext-0-5-0/C20
- Found: 2026-12-27, round 1, by g2
- Steps: background tabs off, two tabs with the same button, A in front. Send browser_click {target:{selector:"#b"}} without tabId and activate tab B 0 to 3 ms later.
- Expected: nothing is done on B; the click hits A or is refused with TAB_NOT_ACTIVE.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C20/r1/switch-timing.json
- Details: NOTE.txt. The call was always sent first; 12 of 34 clicks (plain and trusted) hit B, and the answer is a success that names B's tabId. With tabId passed: 0 of 34. Way around: always pass tabId. Later switches (4 ms and more) and running scenarios and scripts never touched B.



### BUG-r1-207 · S3 · closed — When the tab closes right after a trusted click on "order", the agent is told the click succeeded although the order was never sent

- Check: server-0-6-0-ext-0-5-0/C11
- Found: 2026-12-27, round 1, by g2
- Steps: a page with a normal POST form. browser_click its button with trusted:true and close the tab 15 to 20 ms later.
- Expected: an unsure outcome is reported as DISPATCHED_UNCONFIRMED.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C11/r1/close-repeat.json
- Details: At 15 ms 13 of 20 and at 20 ms 5 of 10 answers were isError:false, clicked, tabClosed:true with 0 requests at the site. The page did receive the click event (seen in all 20 runs of the page that reports it), but the form request never left. The only hints are tabClosed:true and a missing snapshot. At 30 ms, and for plain clicks at 15 ms, the request always arrived. No request was ever sent twice.



### BUG-r1-208 · S4 · closed — Closing the tab during a click shows the agent an internal program error, labelled as a timeout

- Check: none
- Found: 2026-12-27, round 1, by g2
- Steps: a button whose handler blocks the page (synchronous request of 3 s). browser_click it and close the tab 15 to 400 ms later.
- Expected: a message that the tab was closed during the click.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C11/r1/close-repeat.json
- Details: 9 of 9: "command timed out on the browser side (COMMAND_TIMEOUT: Cannot read properties of undefined (reading 'ok') ...", after about half a second. The evidence label DISPATCHED_UNCONFIRMED is right.
- Missed: C11 looks at the count and the label, not at the text. Check to add: no error text of a closed tab contains a raw program error.



### BUG-r1-209 · S3 · closed — A click that leads to a dead server is reported as a successful navigation

- Check: server-0-6-0-ext-0-5-0/C21
- Found: 2026-12-27, round 1, by g2
- Steps: a page with a link to a port where nothing listens. browser_click the link with expect:"navigation".
- Expected: an error like the one browser_navigate gives for the same address (NAVIGATION_FAILED).
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C21/r1/log.json
- Details: (last call), factory/verify/server-0-6-0-ext-0-5-0/evidence/C21/r1/refused-port.png. isError:false, navigation:{url:"http://localhost:18769/", title:"localhost"}; the tab shows Chrome's error page. Same in 2 of 2 clean runs. Only the snapshot line below says "not available: NAVIGATION_FAILED".



### BUG-r1-601 · S3 · closed — In the side panel the focused row disappears behind the header when moving up with Shift+Tab

- Check: server-0-6-0-ext-0-5-0/C56
- Found: 2026-12-27, round 1, by tester g6
- Steps: run 60 or more commands, open the activity log at 320 or 600 px width, Tab about 40 rows down, then Shift+Tab up. Seen in four runs, three of them from a clean start.
- Expected: the focused row is visible (WCAG 2.4.11, AA). Actual: 4 rows of 30 lie wholly behind the fixed header, so for 4 key presses nothing shows where the focus is, and Enter opens a row nobody sees. Moving down with Tab is fine: 0 of 38.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C56/r1/focus-hidden.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C56/r1/focus-hidden-320.png, factory/verify/server-0-6-0-ext-0-5-0/evidence/C56/r1/focus-hidden-600.png



### BUG-r1-602 · S4 · closed — When a tab closes during a command, the agent reads "timed out" with internal text such as "Cannot read properties of undefined (reading 'ok')"

- Check: server-0-6-0-ext-0-5-0/C57
- Found: 2026-12-27, round 1, by tester g6
- Steps: background tabs on. Call browser_press, browser_scroll or browser_eval on a tab and close that tab 2 to 6 ms later; for browser_click repeat it with 1 to 12 ms (1 hit in 60 tries, none in 96; tester g1 met it in C11 too).
- Expected: the tab was closed, look before repeating, as browser_type says it ("the page went away before it answered"). Actual, within milliseconds: "command timed out on the browser side (COMMAND_TIMEOUT: Detached while handling command.)", "... No tab with given id 610593175.", "... Cannot read properties of undefined (reading 'ok')". The DISPATCHED_UNCONFIRMED label is right.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C57/r1/tool-errors.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C57/r1/texts-part1.json, factory/verify/server-0-6-0-ext-0-5-0/evidence/C11/r1/close-sweep.json



### BUG-r1-603 · S3 · closed — If another program already uses the port, the server still says "browser-ext-agent is running" and gives addresses that lead to that program

- Check: server-0-6-0-ext-0-5-0/C57
- Found: 2026-12-27, round 1, by tester g6
- Steps: start any web server on localhost:18871, then `browser-ext-agent --http --port 18871`; the same without --http, then call browser_tab_list. Two runs from a clean start.
- Expected: an error that names the busy port, and no ready message. Actual: "WARN cannot reach the owner server at localhost:18871 — retry in 2s", then "MCP ready", "browser-ext-agent is running" and the popup address and `claude mcp add` line for that port, where the other program answers. The tool answer is "EXTENSION_NOT_CONNECTED: no owner server reachable", without the port or what to do. It recovers when the port becomes free. The ready block with a wrong /mcp address also appears next to an older server that holds the port, there after a warning that /mcp is not served.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C57/r1/port-used-by-another-program.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C57/r1/server-texts.json, factory/verify/server-0-6-0-ext-0-5-0/evidence/C58/r1/behaviour-2.json



### BUG-r1-604 · S4 · closed — Some messages are empty of content or say things twice: "bad port: NaN", "EXTENSION_NOT_CONNECTED: EXTENSION_NOT_CONNECTED", "unknown JS error"

- Check: server-0-6-0-ext-0-5-0/C57
- Found: 2026-12-27, round 1, by tester g6
- Steps: (a) start with `--port abc`; (b) call a tool through a second stdio process while the extension is not connected, or on a tab of another session (TAB_OWNED); (c) browser_eval `(()=>{throw "VT lỗi"})()` or `Promise.reject({a:1})`; (d) `--port 99999`.
- Expected: the value that was typed; the code once, with the same advice as through the first process; the thrown text. Actual: (a) "bad port: NaN"; (b) the code twice and, for EXTENSION_NOT_CONNECTED, no advice at all; (c) "see the message for the JS error (EVAL_FAILED: unknown JS error)" and "(EVAL_FAILED: Object)"; (d) "fatal error=options.port should be >= 0 and < 65536" instead of the invalid-arguments text.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C57/r1/server-texts.json
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C57/r1/port-used-by-another-program.json, factory/verify/server-0-6-0-ext-0-5-0/evidence/C57/r1/tool-errors-2.json, factory/verify/server-0-6-0-ext-0-5-0/evidence/C53/r1/log.json



### BUG-r1-605 · S4 · closed — README and SETUP contain false statements: wrong license, a button "Enable" that does not exist, old release rule and test count

- Check: server-0-6-0-ext-0-5-0/C58
- Found: 2026-12-27, round 1, by tester g6
- Steps: compare the documents with the popup, LICENSE, `pnpm test` and `node scripts/release-notes.mjs check`.
- Expected: no false statement. Actual: SETUP says "License: MIT", the project is GPL-3.0-or-later; README and SETUP say press "Enable", the only switch is "Agent may drive this browser"; SETUP names a badge "OFF", it is empty; SETUP says 16 unit tests, there are 418; README says to bump the version in package.json and manifest.json together and that CI verifies synced versions, while the released pair is 0.6.0 and 0.5.0 and the check passes; README says the server and agent never have a code path to raw values, while its own tools table says browser_eval returns them. The other false statements come from bugs already listed (BUG-r1-105, 106, 302, 405, 406, 501, 502, 504 to 506, 508).
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C58/r1/statements.txt
- Details: factory/verify/server-0-6-0-ext-0-5-0/evidence/C58/r1/commands-a.json, factory/verify/server-0-6-0-ext-0-5-0/evidence/C58/r1/behaviour-2.json



### BUG-r1-002 · S2 · closed — A typing mistake in the block list file switches off every block and mask of the owner, and only the server log says so

- Check: server-0-6-0-ext-0-5-0/C41
- Found: 2026-12-27, round 1, by the test lead (doubt raised by tester g6)
- Steps: start the server with SECRET_CONFIG_PATH pointing to a JSON file with one comma too many, or to a file that does not exist. Enable, then browser_navigate to a domain listed in blockedDomains. Control: the same file without the extra comma refuses it.
- Expected: the server refuses to start, or refuses commands until the file is readable. Actual: the page opens and its text, matching the owner's sensitivePatterns, comes back. One WARN line in the log ("secret-config load failed, using defaults"), which nobody sees when an MCP client starts the server; the popup shows a normal connection.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C41/r1/broken-config-file.json

### BUG-r1-514 · S3 · deferred D142 — Ordinary text of a form that is sent with GET is readable in the page address

- Check: server-0-6-0-ext-0-5-0/C36
- Found: 2026-12-28, round 2, by the auditor
- Steps: a page with a GET form, one password and one ordinary field already filled in. Agent clicks Submit, then `browser_tab_list`.
- Expected: no typed or prefilled value in any answer. Actual: `?pw=•••&q=<the ordinary value>`. Passwords, codes, card fields and token patterns are masked.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C36/r3

### BUG-r1-515 · S3 · deferred D142 — The activity log keeps the words an agent looks for, even when they are the content of a password field

- Check: server-0-6-0-ext-0-5-0/C39
- Found: 2026-12-28, round 2, by the auditor
- Steps: an agent that already knows a field's value calls `browser_find {target:{text:"<value>"}}`. Open the side panel, or read the extension's session storage.
- Expected: the value is not stored. Actual: it stands in the row's target until the browser closes. A value guessed in a selector (`[value="..."]`) is masked.
- Evidence: factory/verify/server-0-6-0-ext-0-5-0/evidence/C39/r3
