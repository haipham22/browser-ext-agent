# Test kit

`lib.mjs` starts an isolated Chrome with the store extension, the published server and a fixture site; `walk.mjs` is a complete example. Read both first. Needs `/tmp/bea-v` (published packages and older builds, see Environment in `../verify.md`).

## Rules for a tester

1. Judge the product by using it: MCP tools, popup, side panel, raw HTTP / WebSocket. Do not read its source, `context/DECISIONS.md`, tests, or the bundles. README, SETUP, tool descriptions and `docs/privacy-policy.md` are fine.
2. Never touch port 8765, `~/.config/browser-ext-agent`, the owner's Chrome or any process you did not start. Only the ports of your group. Only this kit starts servers and browsers. Kill by the pid you started, never by name.
3. Do not edit product code or the plan. Write your scripts and pages in `/tmp/bea-v/groups/<group>/work`. Import the kit by absolute path. `home(group, {fresh: true})` deletes that folder, so keep scripts in `/tmp/bea-v/groups/<group>-scripts`.
4. Text and names in test data carry `VT-` and use accents, brackets, spaces. Build token-like strings at run time (`'sk-' + ...`).
5. Do every part of the row, with the limits it names. A part you could not run makes the check BLOCKED, never PASS. Suspect your own script first: a failure counts only when it repeats from a clean start and a control case works.
6. `save(check, name, data)` stores evidence. A PASS needs: flow / edge / regression: screenshot at the deciding step plus the page address; permission / abuse: exact request, raw response, and proof the same session works on something allowed; integration: the action and what the fixture received; visual: computed values with selector; content: the text as shown; performance: every number and the method. Look at each screenshot you save.
7. As soon as a check ends, append one row to the end of `verify.md` with `>>` (never rewrite the file, others append too):
   `| 1 | C7 | PASS | evidence/C7/r1 |` or `| 1 | C7 | FAIL | BUG-r1-101 |` or `| 1 | C7 | BLOCKED | <why> |`
8. A failure is a block appended with `>>` to `context/BUGS.md`, in the format its header shows, with ids from your own range. Title = what the user suffers. Steps must work from a clean start. Evidence = path from the repo root. Search the ledger for the same symptom first. S1: data loss, permission hole or leaked secret, core flow dead. S2: no reasonable way around. S3: a way around exists. S4: cosmetic. A problem outside your rows also goes in, with `- Check: none` and `- Missed:`.
9. No PASS without having tried to make it fail.
10. Stop every process you started. Final answer, at most 25 lines: result per check, bugs with severity, what you doubt.
