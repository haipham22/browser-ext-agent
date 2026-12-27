---
type: verify
id: server-0-6-ext-0-5
release: 1
ac: AC-1,AC-2,AC-3,AC-4
min_pass: 95
max_open_s2: 0
approved: ""
locked: ""
closed: ""
created: "2026-12-27"
---

# Verify: server-0-6-ext-0-5

<!-- Fill Scope, Environment, Checks and Challenge, then `verify.py lock`. After that only Environment and Results may change. Bugs live in context/BUGS.md. -->

## Scope

- Covers: server 0.6.0 with extension 0.5.0 (commit 35e9103), the versions now on npm and in the Chrome Web Store: driving a page, debugging it, the user's on/off switch, secret masking, two agents on one browser, and upgrades from older versions.
- Left out: mobile: Chrome desktop only, extensions do not run on Chrome for phones. Also not tested: the user's own Chrome profile and real sites with anti-bot checks, Edge, the Docker image, an agent on another machine.

## Environment

Local only. A copy of commit 35e9103 built in a temporary folder; its server on ports 8899 and up, never 8765; a fresh Chromium profile per run with the built extension; test pages on localhost:8898 and up; HOME points to a temporary folder. Test token by env var BX_TOKEN. Records are named `bx-`. Reset = close and start again. No account and no real site is used.

## Checks

<!-- Kind: flow, edge, abuse, permission, regression, integration, visual, content, performance, mobile.
     Source = where the expectation comes from: an AC, a persona's daily work, a D-id. Core = yes: run again in every round. -->

| # | Do | Expect | Source | AC | Kind | Core |
|---|---|---|---|---|---|---|
| C1 | Fresh setup over HTTP with a token: navigate, snapshot, type, click, read the result | The page shows the typed text; every action comes back with a fresh snapshot | AC-1 | AC-1 | flow | yes |
| C2 | The same flow over stdio, started by an MCP client the way README says | Same result; the server exits when the client closes | AC-1, D60 | AC-1 | flow | yes |
| C3 | Use each remaining page tool once: find, press, select, checkbox, dialog, iframe, scroll, wait, four tab tools, attach a file | Each changes the page as asked and reports what really happened | README tools table | AC-1 | flow | no |
| C4 | Run a scenario and a script; save a flow with a parameter, list it, run it with two values, delete it | Right data returned each time, the deleted flow is gone | D42, D76 | AC-1 | flow | no |
| C5 | On a page that logs, warns and throws, also during load: read the console | Every entry once, with level and the exception text | AC-2, D96 | AC-2 | flow | yes |
| C6 | Fresh install; enable; disable while a command runs | No connection before Enable; after disable the running and the next command fail at once and the server sees the socket close | AC-3, D9 | AC-3 | flow | yes |
| C7 | Passwords, OTP, card, `sk-` and Bearer keys in fields, text, attributes, shadow DOM, iframe: read with snapshot, find, logs, tab list, screenshot | No secret in any text; covered in the picture; the page looks normal again after the capture | AC-4, D108 | AC-4 | abuse | yes |
| C8 | Type a password, then open the Activity log; save a flow with a literal password | Log shows dots only; saving is refused with SCENARIO_SECRET_VALUE | AC-4, D42 | AC-4 | abuse | yes |
| C9 | Call /mcp with no token, a wrong token, an Origin header, a foreign Host | 401, 401, 403, refused; no tool runs | PERSONAS matrix, D89 | none | permission | yes |
| C10 | Open the WebSocket with a web page Origin, with a wrong token, and as a second peer sending internal commands | 403; close 4001; internal commands have no effect | PERSONAS matrix, D50 | none | permission | yes |
| C11 | With a blocked domain: every page tool on it, a redirect to it, an iframe from it, tab list | DOMAIN_BLOCKED each time; no title, address or text of it is returned | PERSONAS matrix, D49 | AC-4 | permission | yes |
| C12 | Second session: read, attach and delete the first session's inbox files; path with `..`; symlink out of the inbox | ATTACH_REFUSED each time, the file is untouched | PERSONAS matrix, D53 | none | permission | yes |
| C13 | Second session clicks, types and closes in a tab the first one uses, then only reads it | TAB_OWNED for changes, reading works; free again after the first session ends | PERSONAS matrix, D70 | none | permission | no |
| C14 | Call the server's internal commands through a scenario step and a script | INVALID_PARAMS, settings unchanged | PERSONAS matrix, D50 | none | permission | no |
| C15 | Kill the server in the middle of a flow, start it again | Extension reconnects by itself; the run is `interrupted` with its last confirmed step; nothing is repeated on the page | PRD §7, D44 | AC-1 | edge | yes |
| C16 | Old ref, two matching buttons, covered, hidden and disabled button, element that never comes | A distinct error for each that says what to do, no click happens | ARCHITECTURE §6 | none | edge | no |
| C17 | Page with 5,000 elements and inner scroll boxes: walk from top to bottom by snapshot and scroll | Every item can be reached, markers tell the truth, no answer floods the agent | D61, D104 | none | edge | no |
| C18 | Unknown parameters, 1 MB text, addresses `javascript:`, `file:`, `chrome:`, page text pretending to be tool output | Clear refusals, the server stays up, page text stays marked as page text | D91, daily use | none | abuse | no |
| C19 | Type Vietnamese, emoji, quotes, several lines into input, textarea, contenteditable and a controlled field | The page holds exactly that text | daily use | AC-1 | abuse | no |
| C20 | Server 0.6.0 with extension 0.4.2 | Basic flow works; new tools answer EXTENSION_OUTDATED and say what to update | CHANGELOG 0.6.0 | none | regression | yes |
| C21 | Server 0.5.1 is running with the extension; start 0.6.0 on the same port; then kill it | The newer one takes over, the older session keeps working, the port is taken again after the kill | D60 | none | regression | no |
| C22 | Install the published npm package in an empty folder by the README steps, connect the extension | Works with no step missing, version is 0.6.0 | README, SETUP | AC-1 | integration | no |
| C23 | Popup and Activity log, light and dark: contrast, keyboard only, all connection states | Text at least 4.5:1, everything reachable by keyboard, state is shown in words | daily use | none | visual | no |
| C24 | Read all text in popup, Activity log and tool errors; compare README, SETUP and privacy policy with what the product does | Correct, no raw codes in the popup, documents match the 29 tools and real behavior | D112, daily use | none | content | no |
| C25 | 20 clicks one by one, 4 in parallel, a snapshot of the 5,000-element page, 5 runs each | Median click with snapshot under 1 s, parallel answers do not wait for the last one, big snapshot under 3 s | D92, D106 | none | performance | no |

## Challenge

<!-- Hard questions about this plan, answered from this file alone. A question it cannot answer is a hole. -->

| Question | Answer | Verdict |
|---|---|---|
| Could a test touch the user's own Chrome or running server? | No: other ports, own HOME, own profile; 8765 is never used | PASS |
| Which check catches a secret that leaks only through a picture or the side panel? | C7 opens the screenshot, C8 opens the Activity log | PASS |
| How do we know a refusal is not just a broken connection? | In C9 to C14 the same call by the allowed caller is run next to it and must succeed | PASS |
| Is the published package tested, or only the source? | C22 installs it from npm; the store extension cannot be loaded into a test browser, so its source at the release commit is used | PASS |
| Where do the time limits in C25 come from? | No document sets them; they are proposed here and the user agrees to them with this plan | PASS |

## Results

<!-- Append only; the last row of a check counts. PASS → path under evidence/. FAIL → BUG id from context/BUGS.md. BLOCKED or SKIP → D-id. -->

| Round | Check | Result | Proof |
|---|---|---|---|
