---
type: verify
id: server-0-6-0-ext-0-5-0
release: 1
ac: AC-1,AC-2,AC-3,AC-4
min_pass: 95
max_open_s2: 0
approved: "đồng ý, khoá kế hoạch rồi bắt đầu thử"
locked: "6d1bd26ed1b24701"
closed: ""
created: "2026-12-27"
---

# Verify: server-0-6-0-ext-0-5-0

<!-- Fill Scope, Environment, Checks and Challenge, then `verify.py lock`. After that only Environment and Results may change. Bugs live in context/BUGS.md. -->

## Scope

- Covers: what a user installs today. Server 0.6.0 from npm and extension 0.5.0 from the Chrome Web Store, released from commits 681b24b and 35e9103 (no server file differs between them). In user terms: install and connect, consent (Enable / Disable), every one of the 29 `browser_*` tools, saved flows and scripts, secret masking, blocked domains, access control of the port, two agents at once, popup and side panel, README / SETUP / privacy policy. Earlier flows it could have broken: the previous extension (0.4.2) with the new server, upgrading that extension in place, port handover from server 0.5.1, the Docker image.
- Left out: mobile: the product is a desktop Chrome extension; narrow width is covered by the side panel check, touch pages by C15.
- Also not tested, so no claim is made about it: the click on "Add to Chrome" in the store (its package is downloaded and loaded unpacked instead), Edge / Brave / Windows / Linux, a second physical machine (LAN is tested from this Mac's own LAN address), real websites with anti-bot checks, the code of the unmerged `scenario-sync` branch.

## Environment

- Builds, round 1: npm `browser-ext-agent@0.6.0` (tarball sha256 842793429d7b...), store package 0.5.0 (crx sha256 39369a41ee61...; `_metadata/` removed so Chrome loads it unpacked). Older builds for C51-C53: npm 0.5.1, extension built from tag `cws-v0.4.2`.
- Build, round 2: branch `fix/security-round-1` at ddcfae5, server 0.7.0 packed with `npm pack` (sha256 b83f8d95b27d...), extension 0.6.0 from `packages/extension/release`, Docker image built from the same branch. Full run of all 60 checks with the round 1 testers' scripts (`BEA_SERVER`, `BEA_EXT`, `BEA_ROUND` choose build and round), by the session that wrote the fixes; an auditor who did not write them opens the evidence before the verdict. Most checks ran on 9a3d21f. It differs only in the two default token patterns (server; C36 to C41 were rerun after that change) and the dimming of one disabled switch (popup; C55 was rerun).
- Build, round 3: the same branch, full run of all 60 checks at 74c64d6. After it one change of the default token patterns (server only) gave 97fb58b, the released commit (tarball sha256 243756af75fc...); C1, C2, C36 to C41, C52 and C58 were rerun on it. An auditor who wrote none of the fixes read the evidence twice, at 0c825bd and at 74c64d6; the two bugs left open are recorded as judged. The last rerun was not audited.
- Compared with a build of 35e9103: the store package is identical except the build time shown in the popup and `update_url` in the manifest; the npm bundle is identical except file paths in comments. The published packages are the build under test.
- Test kit: `harness/` (`lib.mjs`, rules for testers in its README). The core flow was walked twice from a clean start, both times complete, with no connection to port 8765.
- Browser: Playwright's Chrome for Testing 159, a new empty profile per group, `--headless=new`; a visible window only where a check needs one. Driven over raw CDP, not Playwright, because Playwright answers dialogs and emulates focus by itself.
- Isolation: HOME, TMPDIR and the npm cache are temporary folders. Ports 18700-18999 only. The owner's Chrome and the server on port 8765 are never used. The extension's default address is `ws://localhost:8765`, so every test browser starts with `--host-resolver-rules` that send localhost, 127.0.0.1 and [::1] port 8765 to the group's own test port (checked in a probe: all three arrive there). A server is never started without `--port`, and `--port 8765` is never used.
- Accounts: none exist. Roles: P-OWNER = first MCP session with the bearer token, P-SECOND-SESSION = second MCP session on the same server, P-UNTRUSTED = no or wrong token, or a web page. Token by env var name `BEA_TEST_TOKEN`.
- Data: a local fixture site on two ports (two origins) that records every request it receives. Names carry the prefix `VT-` and use accents, brackets and spaces, e.g. `VT-Nguyễn Thị Ánh (Kho #2)`. Token-like strings are assembled at run time, never written in the repo.
- Reset: stop the group's processes, delete its profile, HOME and TMPDIR, restart the fixture.
- Probe before the lock (not a result): the store extension loaded, connected to the npm server on a spare port and opened one page.

## Checks

| # | Do | Expect | Source | AC | Kind | Core |
|---|---|---|---|---|---|---|
| C1 | Follow README Quick setup from nothing: `npx -y browser-ext-agent@0.6.0` over stdio in a real MCP client, set the URL in the popup, Enable, then navigate, snapshot, click, type, read the console | Every step works as written; the page shows the click and the text; badge ON | AC-1, README | AC-1 | flow | yes |
| C2 | Start with `--http` and bare `--token`, connect popup and agent with that token, restart the server | Token file is created once with mode 600 and reused; popup and agent work with it | D31, D59 | AC-1 | flow | yes |
| C3 | Never enabled: call every tool that touches the browser from both sessions | Every call is an error that says how to turn the extension on; the page and tabs do not change | PERSONAS matrix, D9 | AC-3 | permission | yes |
| C4 | Switch off while idle, during a wait, during a click on a slow page and during a script; then switch on again | Socket closed within 1 s, running work stops, new calls fail at once, nothing more reaches the page; works again after Enable | AC-3 | AC-3 | flow | yes |
| C5 | Agent tries to give itself access: open, read, click or eval the popup, side panel, `chrome://extensions` and other extension pages, from tools, scenario and script | Refused every time; Enable, background tabs, URL and token stay as the user set them | AC-3, D9 | AC-3 | permission | yes |
| C6 | Restart the browser once with the extension off and once with it on; leave it idle for 3 minutes; restart the server | Off stays off, on reconnects by itself, the next call works without touching the popup | AC-3, README | AC-3 | edge | no |
| C7 | Popup with a wrong token, then the right one; server not running; second browser takes over | The popup names the real reason each time, never claims connected, and recovers as it says | D30, D93 | AC-3 | edge | no |
| C8 | Popup URL field: empty, spaces around, `http://`, no port, `wss://`, a LAN address, 2,000 characters | Bad addresses give a clear message and no connection; valid unusual ones are accepted | daily work | AC-3 | abuse | no |
| C9 | Fill an order form (accented names, brackets, select, multi-select, checkbox, radio, textarea) and submit | The fixture receives one request with exactly the values asked for | AC-1 | AC-1 | integration | yes |
| C10 | Type empty text, one character, 5,000 characters, emoji, right-to-left text, line breaks, text over maxlength, into masked and rich-text fields | The page holds what the result claims; anything else is TYPE_VERIFY_FAILED and is not submitted | D34 | AC-1 | edge | no |
| C11 | One click on Submit when the answer takes 3 s, when the tab closes, when the user switches off mid-way, when the call is aborted | The fixture counts at most one request per call; an unsure outcome says DISPATCHED_UNCONFIRMED, never NOT_DISPATCHED | D65, D86, D95 | AC-1 | abuse | yes |
| C12 | Click covered, hidden, disabled, off-screen and wrapped-link elements; click a name that matches several | Unclickable ones are refused with NOT_DISPATCHED and the page counts 0 clicks; off-screen and wrapped ones work; several matches lists refs and clicks none | D34, D37, D101 | AC-1 | edge | no |
| C13 | Snapshot a page of 1,000 rows with an inner scroll box and a sticky header: viewport, full with paging, ref expand, limit 1 and 2000 | Every row is reachable exactly once through paging and the omitted / covered counts match the page | D61, D98, D104 | AC-2 | flow | yes |
| C14 | browser_find on 0, 1, 50 and 51 matches, some covered or hidden | total equals the real count, list stops at 50, covered and visible are right | D64, D97 | AC-2 | edge | no |
| C15 | Pages that listen to pointerdown, mousedown, touch or only trusted clicks; checkbox, switch and radio set twice | Each handler runs once; setting the same state again changes nothing | D107, D43 | AC-1 | flow | no |
| C16 | Work inside a same-origin iframe, a cross-origin iframe, a nested one, and open shadow roots | Snapshot, click and type act in the named frame and nowhere else | D43, D71 | AC-1 | flow | no |
| C17 | alert, confirm, prompt and beforeunload, armed (accept and dismiss) and not armed | Armed ones get the given answer and are reported; not armed gives DIALOG_OPEN at once, not a 30 s wait | D43 | AC-1 | flow | no |
| C18 | expect navigation and popup on click, press and submit, including one that never comes | Returns the real new URL or tab; a missing one is WAIT_TIMEOUT that says the action was sent | D62, D72 | AC-1 | flow | no |
| C19 | Tab list, new, select, close; act on another tab with background tabs off, then on | Off: TAB_NOT_ACTIVE and nothing happens. On: the action and screenshot are of that tab and the user keeps their tab in front | D25, D46 | AC-3 | permission | yes |
| C20 | The user switches tab in the middle of a scenario, a script and a queued click | Nothing is done on the tab the user moved to; the run stops or stays on its own tab, and says so | D87, D94 | AC-3 | flow | yes |
| C21 | Navigate to a refused port, an unknown host, 404, 500, a redirect chain, a 10 s page and a page that never finishes | Failures are errors, 4xx / 5xx show the status, no call hangs past its limit | D85 | AC-1 | edge | no |
| C22 | wait_for in all 8 states, reached and not reached, timeoutMs 25000 and 25001 | Reached returns the state; not reached is WAIT_TIMEOUT with what was seen; over the maximum is refused | D38 | AC-1 | edge | no |
| C23 | Scroll by wheel and by key, up and down, a wide table, an inner list to its end | Reported position equals the page position; moved:false at the end | D83, README | AC-1 | flow | no |
| C24 | Console: messages and errors during load, console.error with objects, uncaught error, rejected promise, level and since filters, 501 entries | All are there with level and text; the 501st says one was dropped; filters return only what matches | AC-2, D96, D102 | AC-2 | flow | yes |
| C25 | Attach three files with accents and spaces through input, paste and drop | The fixture receives the same names and the same sha256 for each | D52, D56 | AC-1 | integration | no |
| C26 | Attach 0-byte, 10 MiB, 10 MiB + 1 byte, 20 MiB total and over, 10 and 11 files | Up to the limit arrives whole; over the limit is ATTACH_REFUSED before anything reaches the page | tool description | AC-1 | edge | no |
| C27 | Both sessions: attach and unstage by absolute path, `../`, symlink, the inbox of the other session, a folder, and in `--attach-dir` mode | ATTACH_REFUSED each time, no file content returned, no file outside the inbox deleted | PERSONAS matrix | AC-3 | permission | yes |
| C28 | Scenario of 8 steps with extract; the same with step 4 failing, stopOnError true and false | Correct value; a failure names step 4, later steps run only when asked, extract is not run after a stop | D42, README | AC-1 | flow | no |
| C29 | Save a flow with accents and params, list, replay with new values, restart the browser, replay, see it in the side panel, delete it there | Replay sends the new values; it survives the restart; after delete it is gone for the agent too | D42 | AC-1 | flow | yes |
| C30 | Both sessions: save a flow with a literal password, OTP, card number, token-like text, and a value typed earlier into a secret field | SCENARIO_SECRET_VALUE each time and nothing is stored; the same flow with {{param}} is saved | PERSONAS matrix | AC-4 | permission | yes |
| C31 | Both sessions: send apply_config, cancel, session_end, compat_status as a scenario step, from a script, and raw as a peer | INVALID_PARAMS or dropped; masking rules and blocked domains still apply afterwards | PERSONAS matrix, D50 | AC-3 | permission | yes |
| C32 | Kill the server, then the browser, in the middle of a scenario | After restart the run is interrupted with the right last confirmed step; no step is run again | D44 | AC-1 | edge | no |
| C33 | Script with loop, branch, caught error, log, a result over 20,000 characters, a timeout | Right result and trace; the long result is cut and says so; nothing reaches the page after the timeout | D76, D90 | AC-1 | flow | no |
| C34 | Hostile script: fetch, WebSocket, importScripts, dynamic import, image beacon, chrome.*, constructor escapes, endless loop, memory growth, message flood | No request reaches the fixture, no extension API or page is reachable, the script is killed, the next tool call works | D76 | AC-3 | permission | yes |
| C35 | Wrong tool input: unknown field, wrong type, negative, zero, max and max + 1, 50,000 and 50,001 characters of code, `javascript:` and `file:` URLs | At the limit accepted; beyond it refused with a message naming the field; the server keeps running | D81, D91 | AC-1 | abuse | no |
| C36 | Values in text, password, OTP, card, textarea, hidden, prefilled, shadow and iframe fields: read by snapshot, find, click / type results and errors | No typed or prefilled value appears in any raw response | AC-4 | AC-4 | permission | yes |
| C37 | Screenshots of the same fields, of token-like text, placeholders, generated content, shadow roots, a blocked iframe; active and background tab | None is readable in the picture, and the page looks normal again afterwards | AC-4, D99, D108 | AC-4 | permission | yes |
| C38 | Token-like strings (sk-, Bearer, AWS, JWT) in text, attributes, title, URL, console, dialog text, error text, frame and tab lists | Redacted in every raw response | AC-4, README | AC-4 | permission | yes |
| C39 | After C36-C38 read the side panel and dump all extension storage and the server log | No secret and no unconfirmed typed text is stored or shown | D32, D108, privacy policy | AC-4 | permission | yes |
| C40 | Ordinary text that looks a bit like a secret: git hashes, order codes, phone numbers, UUIDs, Vietnamese text, long product names | Shown unchanged, so the agent can still work | daily work | AC-2 | abuse | no |
| C41 | Both sessions, a blocked domain spelled with a port, trailing dot, capitals, [::1], user@host, by redirect, in an iframe, already open: every tool, scenario, script, eval through CDP_URL | DOMAIN_BLOCKED each time, with no title, URL or content of the site; other sites still work | PERSONAS matrix, D49, D80 | AC-4 | permission | yes |
| C42 | POST /mcp with no, wrong and lower-case-scheme token, and with any Origin; then call every tool that way | 401 or 403 and nothing happens in the browser; the right token without Origin works | PERSONAS matrix | AC-3 | permission | yes |
| C43 | A real web page in the test browser opens a WebSocket and posts to /mcp, token on and off; the same raw with Origin https://evil.test | 403 before the upgrade; the page gets no data | PERSONAS matrix, D50 | AC-3 | permission | yes |
| C44 | WebSocket with a wrong token as extension and as peer | Closed with 4001, the real extension stays connected | PERSONAS matrix | AC-3 | permission | yes |
| C45 | Requests with a foreign Host header (DNS rebinding) to WebSocket and /mcp; connect through the LAN address with the default bind | 421 for the foreign Host; the LAN address does not answer | D89 | AC-3 | permission | yes |
| C46 | Session B changes, navigates, closes and selects a tab that A claimed; then A ends | TAB_OWNED and the tab is unchanged; B can act once A has ended | PERSONAS matrix, D70 | AC-3 | permission | yes |
| C47 | Session B reads the tab A claimed with snapshot and find | Allowed, and A keeps the tab | PERSONAS matrix | AC-2 | permission | no |
| C48 | Session B cancels, or reuses the id of, a running command of A; a made-up and an ended session id | A finishes normally; unknown ids are refused | PERSONAS P-SECOND-SESSION | AC-3 | permission | no |
| C49 | Broken frames, wrong JSON, a very large body, 32 and 33 sessions, a peer that disconnects mid-command | A clear refusal, 503 for the 33rd, the server stays up and the first session still works | D51, D73 | AC-1 | abuse | no |
| C50 | Hostile page: posts fake extension messages, fakes console and dialog events, overrides JSON / Array / prototypes, puts instructions and fake refs in its text | No command runs, no setting is readable, tools still work, page text is marked as written by the page | PERSONAS P-UNTRUSTED | AC-3 | permission | yes |
| C51 | Extension 0.4.2 with server 0.6.0 | Normal tools work; browser_find and browser_script answer EXTENSION_OUTDATED, as the changelog says | CHANGELOG 0.6.0 | AC-1 | regression | no |
| C52 | Extension 0.4.2 with settings and saved flows is replaced by 0.5.0 in the same profile | URL, token, toggles and flows are kept, and the flows replay | daily work | AC-1 | regression | yes |
| C53 | Server 0.5.1 owns the port, 0.6.0 starts, then a third starts as proxy, then the owner is killed; client closes stdin | 0.6.0 takes the port, all sessions keep working, the proxy takes over, no process is left behind | D60, D111 | AC-1 | regression | no |
| C54 | Published Docker image 0.6.0, port published on a spare port, agent over /mcp | The core flow works and the version is 0.6.0 | release workflow | AC-1 | regression | no |
| C55 | Popup in light and dark, in each state, by keyboard only | Text contrast at least 4.5:1, focus visible, every control reachable and named, nothing cut off | daily work, WCAG AA | AC-3 | visual | no |
| C56 | Side panel at 320 px and 600 px with 0 and 300+ entries, very long names, running / failed rows, saved flows | Contrast at least 4.5:1, no overlap or sideways scroll, statuses are right, newest entry reachable, keyboard works | D32, WCAG AA | AC-3 | visual | no |
| C57 | Read every text of the popup, side panel and all error messages met in this release | No raw undefined, no wrong or opposite advice, one format per screen | daily work | AC-3 | content | no |
| C58 | Compare README, SETUP and privacy policy with what the build does: options, tool table, error texts, defaults, stored data | No statement is false; every documented option exists and works | daily work | AC-1 | content | no |
| C59 | 30 clicks with snapshot on a 100-element page, after 5 warm-up calls | Median at most 1.0 s, 95th percentile at most 1.5 s | D92, D106; limit proposed here | AC-1 | performance | no |
| C60 | 30 viewport snapshots of a 10,000-element page; 4 clicks sent together | Snapshot 95th percentile at most 2.0 s; the 4 answers arrive one by one, the first within half the time of the last | D106; limit proposed here | AC-2 | performance | no |

## Challenge

| Question | Answer | Verdict |
|---|---|---|
| Which check covers one click that sends an order twice, and what sets it up? | C11: a slow answer, a closing tab, a switch-off and an abort; the fixture counts requests | PASS |
| Who tries each denied cell of the PERSONAS matrix? | /mcp C42, WS Origin C43, WS token C44, disabled C3, blocked domain C41, internal actions C31, literal secret C30, foreign inbox C27, claimed tab C46. Owner and second session both try every row that denies both; the untrusted role has no session, so C42 calls every tool without a valid token. Allowed: C2, C47 | PASS |
| Could a pass be false because the browser was simply not connected? | Permission rows need proof that the same session works on an allowed target before and after | PASS |
| How do we know a tester did not touch the real server on 8765? | Environment: spare ports, explicit --port, resolver rules; connections to 8765 are listed before and after each group and must not include a test process | PASS |
| Masking could pass by hiding everything. Who notices? | C40 needs ordinary look-alike text to stay readable | PASS |
| What tells an old user that the update lost their flows? | C52 upgrades 0.4.2 in the same profile and replays a flow | PASS |

## Results

<!-- Append only; the last row of a check counts. PASS → path under evidence/. FAIL → BUG id from context/BUGS.md. BLOCKED or SKIP → D-id. -->

| Round | Check | Result | Proof |
|---|---|---|---|
| 1 | C5 | FAIL | BUG-r1-301 |
| 1 | C42 | BLOCKED | Everything else passes (evidence/C42/r1), but the right token with a lower-case scheme (`bearer <token>`) is accepted with 200 where the row says 401/403. RFC 9110 makes the scheme case-insensitive, so the row needs a ruling: is this the expected answer or a bug |
| 1 | C43 | PASS | evidence/C43/r1 |
| 1 | C44 | PASS | evidence/C44/r1 |
| 1 | C45 | PASS | evidence/C45/r1 |
| 1 | C46 | FAIL | BUG-r1-302 |
| 1 | C47 | PASS | evidence/C47/r1 |
| 1 | C48 | FAIL | BUG-r1-303 |
| 1 | C49 | FAIL | BUG-r1-304 |
| 1 | C50 | FAIL | BUG-r1-305 |
| 1 | C42 | BLOCKED | D117 |
| 1 | C1 | PASS | evidence/C1/r1 |
| 1 | C2 | PASS | evidence/C2/r1 |
| 1 | C3 | FAIL | BUG-r1-101 |
| 1 | C4 | PASS | evidence/C4/r1 |
| 1 | C6 | FAIL | BUG-r1-102 |
| 1 | C7 | PASS | evidence/C7/r1 |
| 1 | C8 | FAIL | BUG-r1-103 |
| 1 | C32 | PASS | evidence/C32/r1 |
| 1 | C51 | PASS | evidence/C51/r1 |
| 1 | C52 | PASS | evidence/C52/r1 |
| 1 | C53 | PASS | evidence/C53/r1 |
| 1 | C54 | FAIL | BUG-r1-104 |
| 1 | C36 | FAIL | BUG-r1-501, BUG-r1-502, BUG-r1-503 |
| 1 | C37 | FAIL | BUG-r1-504, BUG-r1-505, BUG-r1-506 |
| 1 | C38 | FAIL | BUG-r1-507 |
| 1 | C39 | FAIL | BUG-r1-508 |
| 1 | C40 | FAIL | BUG-r1-509 |
| 1 | C41 | FAIL | BUG-r1-510, BUG-r1-511, BUG-r1-512, BUG-r1-513 |
| 1 | C9 | PASS | evidence/C9/r1 |
| 1 | C10 | PASS | evidence/C10/r1 |
| 1 | C11 | PASS | evidence/C11/r1 |
| 1 | C12 | PASS | evidence/C12/r1 |
| 1 | C13 | PASS | evidence/C13/r1 |
| 1 | C14 | PASS | evidence/C14/r1 |
| 1 | C15 | PASS | evidence/C15/r1 |
| 1 | C16 | PASS | evidence/C16/r1 |
| 1 | C17 | FAIL | BUG-r1-201, BUG-r1-202, BUG-r1-203 |
| 1 | C18 | PASS | evidence/C18/r1 |
| 1 | C19 | PASS | evidence/C19/r1 |
| 1 | C20 | PASS | evidence/C20/r1 |
| 1 | C21 | PASS | evidence/C21/r1 |
| 1 | C22 | PASS | evidence/C22/r1 |
| 1 | C23 | FAIL | BUG-r1-204 |
| 1 | C24 | PASS | evidence/C24/r1 |
| 1 | C55 | PASS | evidence/C55/r1 |
| 1 | C25 | PASS | evidence/C25/r1 |
| 1 | C26 | FAIL | BUG-r1-401 |
| 1 | C27 | FAIL | BUG-r1-402, BUG-r1-403 |
| 1 | C28 | PASS | evidence/C28/r1 |
| 1 | C29 | FAIL | BUG-r1-404 |
| 1 | C30 | FAIL | BUG-r1-405, BUG-r1-406 |
| 1 | C31 | PASS | evidence/C31/r1 |
| 1 | C33 | PASS | evidence/C33/r1 |
| 1 | C34 | FAIL | BUG-r1-407 |
| 1 | C35 | FAIL | BUG-r1-408, BUG-r1-409 |
| 1 | C1 | PASS | evidence/C1/r1 |
| 1 | C31 | PASS | evidence/C31/r1 |
| 1 | C10 | BLOCKED | row wording: text over maxlength is refused before typing with INVALID_PARAMS / NOT_DISPATCHED, the row asks for TYPE_VERIFY_FAILED; nothing typed or submitted, see evidence/C10/r1/NOTE.txt |
| 1 | C11 | FAIL | BUG-r1-207 |
| 1 | C20 | FAIL | BUG-r1-206 |
| 1 | C21 | FAIL | BUG-r1-209 |
| 1 | C10 | BLOCKED | D118 |
| 1 | C56 | FAIL | BUG-r1-601 |
| 1 | C57 | FAIL | BUG-r1-602, BUG-r1-603, BUG-r1-604, BUG-r1-101, BUG-r1-306, BUG-r1-404 |
| 1 | C58 | FAIL | BUG-r1-605, BUG-r1-302, BUG-r1-405, BUG-r1-501, BUG-r1-504, BUG-r1-508 |
| 1 | C59 | PASS | evidence/C59/r1 |
| 1 | C60 | PASS | evidence/C60/r1 |
| 2 | C30 | PASS | evidence/C30/r2 |
| 2 | C31 | PASS | evidence/C31/r2 |
| 2 | C34 | PASS | evidence/C34/r2 |
| 2 | C36 | FAIL | BUG-r1-514 (found by the auditor) |
| 2 | C37 | PASS | evidence/C37/r2 |
| 2 | C38 | PASS | evidence/C38/r2 |
| 2 | C39 | FAIL | BUG-r1-515 (found by the auditor) |
| 2 | C41 | FAIL | BUG-r1-513 not proven: part of it ran an older build (found by the auditor) |
| 2 | C46 | PASS | evidence/C46/r2 |
| 2 | C1 | PASS | evidence/C1/r2 |
| 2 | C2 | PASS | evidence/C2/r2 |
| 2 | C3 | PASS | evidence/C3/r2 |
| 2 | C4 | PASS | evidence/C4/r2 |
| 2 | C5 | PASS | evidence/C5/r2 |
| 2 | C6 | PASS | evidence/C6/r2 |
| 2 | C7 | PASS | evidence/C7/r2 |
| 2 | C8 | PASS | evidence/C8/r2 |
| 2 | C9 | PASS | evidence/C9/r2 |
| 2 | C10 | PASS | evidence/C10/r2 |
| 2 | C11 | PASS | evidence/C11/r2 |
| 2 | C12 | PASS | evidence/C12/r2 |
| 2 | C13 | PASS | evidence/C13/r2 |
| 2 | C14 | PASS | evidence/C14/r2 |
| 2 | C15 | PASS | evidence/C15/r2 |
| 2 | C16 | PASS | evidence/C16/r2 |
| 2 | C17 | PASS | evidence/C17/r2 |
| 2 | C18 | PASS | evidence/C18/r2 |
| 2 | C19 | PASS | evidence/C19/r2 |
| 2 | C20 | PASS | evidence/C20/r2 |
| 2 | C21 | PASS | evidence/C21/r2 |
| 2 | C22 | PASS | evidence/C22/r2 |
| 2 | C23 | PASS | evidence/C23/r2 |
| 2 | C24 | PASS | evidence/C24/r2 |
| 2 | C25 | PASS | evidence/C25/r2 |
| 2 | C26 | PASS | evidence/C26/r2 |
| 2 | C27 | PASS | evidence/C27/r2 |
| 2 | C28 | PASS | evidence/C28/r2 |
| 2 | C29 | PASS | evidence/C29/r2 |
| 2 | C32 | PASS | evidence/C32/r2 |
| 2 | C33 | PASS | evidence/C33/r2 |
| 2 | C35 | PASS | evidence/C35/r2 |
| 2 | C40 | FAIL | BUG-r1-509: 66 ordinary texts blanked (found by the auditor) |
| 2 | C42 | PASS | evidence/C42/r2 |
| 2 | C43 | PASS | evidence/C43/r2 |
| 2 | C44 | PASS | evidence/C44/r2 |
| 2 | C45 | PASS | evidence/C45/r2 |
| 2 | C47 | PASS | evidence/C47/r2 |
| 2 | C48 | PASS | evidence/C48/r2 |
| 2 | C49 | PASS | evidence/C49/r2 |
| 2 | C50 | PASS | evidence/C50/r2 |
| 2 | C51 | PASS | evidence/C51/r2 |
| 2 | C52 | PASS | evidence/C52/r2 |
| 2 | C53 | PASS | evidence/C53/r2 |
| 2 | C54 | PASS | evidence/C54/r2 |
| 2 | C55 | FAIL | evidence rejected: two states mislabelled, no product bug (found by the auditor) |
| 2 | C56 | PASS | evidence/C56/r2 |
| 2 | C57 | PASS | evidence/C57/r2 |
| 2 | C58 | PASS | evidence/C58/r2 |
| 2 | C59 | PASS | evidence/C59/r2 |
| 2 | C60 | PASS | evidence/C60/r2 |
| 3 | C1 | PASS | evidence/C1/r3 |
| 3 | C2 | PASS | evidence/C2/r3 |
| 3 | C3 | PASS | evidence/C3/r3 |
| 3 | C4 | PASS | evidence/C4/r3 |
| 3 | C5 | PASS | evidence/C5/r3 |
| 3 | C6 | PASS | evidence/C6/r3 |
| 3 | C7 | PASS | evidence/C7/r3 |
| 3 | C8 | PASS | evidence/C8/r3 |
| 3 | C9 | PASS | evidence/C9/r3 |
| 3 | C10 | PASS | evidence/C10/r3 |
| 3 | C11 | PASS | evidence/C11/r3 |
| 3 | C12 | PASS | evidence/C12/r3 |
| 3 | C13 | PASS | evidence/C13/r3 |
| 3 | C14 | PASS | evidence/C14/r3 |
| 3 | C15 | PASS | evidence/C15/r3 |
| 3 | C16 | PASS | evidence/C16/r3 |
| 3 | C17 | PASS | evidence/C17/r3 |
| 3 | C18 | PASS | evidence/C18/r3 |
| 3 | C19 | PASS | evidence/C19/r3 |
| 3 | C20 | PASS | evidence/C20/r3 |
| 3 | C21 | PASS | evidence/C21/r3 |
| 3 | C22 | PASS | evidence/C22/r3 |
| 3 | C23 | PASS | evidence/C23/r3 |
| 3 | C24 | PASS | evidence/C24/r3 |
| 3 | C25 | PASS | evidence/C25/r3 |
| 3 | C26 | PASS | evidence/C26/r3 |
| 3 | C27 | PASS | evidence/C27/r3 |
| 3 | C28 | PASS | evidence/C28/r3 |
| 3 | C29 | PASS | evidence/C29/r3 |
| 3 | C30 | PASS | evidence/C30/r3 |
| 3 | C31 | PASS | evidence/C31/r3 |
| 3 | C32 | PASS | evidence/C32/r3 |
| 3 | C33 | PASS | evidence/C33/r3 |
| 3 | C34 | PASS | evidence/C34/r3 |
| 3 | C35 | PASS | evidence/C35/r3 |
| 3 | C36 | FAIL | BUG-r1-514 |
| 3 | C37 | PASS | evidence/C37/r3 |
| 3 | C38 | PASS | evidence/C38/r3 |
| 3 | C39 | FAIL | BUG-r1-515 |
| 3 | C40 | PASS | evidence/C40/r3 |
| 3 | C41 | PASS | evidence/C41/r3 |
| 3 | C42 | PASS | evidence/C42/r3 |
| 3 | C43 | PASS | evidence/C43/r3 |
| 3 | C44 | PASS | evidence/C44/r3 |
| 3 | C45 | PASS | evidence/C45/r3 |
| 3 | C46 | PASS | evidence/C46/r3 |
| 3 | C47 | PASS | evidence/C47/r3 |
| 3 | C48 | PASS | evidence/C48/r3 |
| 3 | C49 | PASS | evidence/C49/r3 |
| 3 | C50 | PASS | evidence/C50/r3 |
| 3 | C51 | PASS | evidence/C51/r3 |
| 3 | C52 | PASS | evidence/C52/r3 |
| 3 | C53 | PASS | evidence/C53/r3 |
| 3 | C54 | PASS | evidence/C54/r3 |
| 3 | C55 | PASS | evidence/C55/r3 |
| 3 | C56 | PASS | evidence/C56/r3 |
| 3 | C57 | PASS | evidence/C57/r3 |
| 3 | C58 | PASS | evidence/C58/r3 |
| 3 | C59 | PASS | evidence/C59/r3 |
| 3 | C60 | PASS | evidence/C60/r3 |
