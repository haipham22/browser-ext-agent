---
type: roadmap
tier: T0
status: ACTIVE
last_reviewed: "2026-12-10"
---

# ROADMAP — browser-ext-agent

> Backlog after loop 1. Items R1–R9 come from a review of
> [zxcHolmes/browser-agent](https://github.com/zxcHolmes/browser-agent) (Apache-2.0 —
> keep its copyright/license notice on any code copied verbatim; GPL-3.0 can include Apache-2.0).
> Each item logs its own `D`-row in `DECISIONS.md` when implemented; items that touch
> a PRD §5 out-of-scope line follow the two-step PRD sync (fix §5 first, then §9 row).
> Tick the box + cite the `D`-id when done.

## 1. Suggested order

~~R2 + R4~~ (done: D34, D35) → ~~R1~~ (done: D37) → ~~R3~~ (done: D38) → ~~R7~~ (done: D41) → ~~R8~~ (done: D42) → ~~R6~~ (done: D43) → ~~R9~~ (done: D44) → R5.

## 2. Backlog

### R1 — Semantic targets, not only refs — done (D37)
- [x] Target = `{ref}` | CSS selector | `{role, name, text, exact}` (exact match by default, `exact:false` = substring); search open Shadow DOM.
- [x] More than one match → `AMBIGUOUS_TARGET` (never pick one); removed ref → `REF_STALE`.
- Why: `browser_scenario` steps (and saved scenarios, R8) must survive a re-snapshot — `e12` does not, `{role:"button",name:"Save"}` does.
- Where: `packages/extension/src/content/refs.ts`, `actions.ts`; target schema in `packages/shared/src/protocol.ts`.

### R2 — Pre-click checks + post-type verification — done (D34)
- [x] Before click: scroll into view, check visible/enabled, `elementFromPoint` occlusion → `ELEMENT_OBSCURED` (marked "not performed" = safe to retry).
- [x] `type` reads the value back and verifies it; rich editors (Draft.js, ProseMirror, Lexical) cleared with select-all first; ignore the trailing newline editors add.
- Ref: upstream `chrome-extension/agent/browser-actions.js` (`find`, `prepare`, `fill`).

### R3 — Richer `wait_for` — done (D38)
- [x] States: `attached | visible | hidden | absent | enabled | text | value | url`; `text`/`url` page-wide without target.
- [x] Timeout = error `WAIT_TIMEOUT`, never a fake success; extension wait < server deadline (validate, reject otherwise).

### R4 — Cancellation + per-tab command queue — done (D35)
- [x] Server timeout / MCP request abort → send `cancel {id}` to the extension; extension stops waits and skips queued steps.
- [x] Commands on the same tab run serially; different tabs independent.
- [x] Document: dispatched input cannot be undone; server never retries mutations.
- Ref: upstream `browser-agent-proxy/pkg/relay/hub.go:163`.

### R5 — Background-tab input via focus emulation (revisits D25)
- [ ] `Emulation.setFocusEmulationEnabled` via `chrome.debugger` so input reaches a non-active tab; screenshot via `Page.captureScreenshot` instead of `captureVisibleTab`.
- Needs a decision superseding D25 (active-tab safety rule) — keep it opt-in (popup toggle), default stays active-tab only.
- Ref: upstream `chrome-extension/background.js:97`.

### R6 — Missing actions — done (D43)
- [x] `press` (keys + combos: Enter, Tab, Escape, arrows, Control/Meta+a).
- [x] `select_option` (native select), `set_checked` (checkbox/radio).
- [x] `handle_dialog` (alert/confirm/prompt/beforeunload) — bypasses the tab queue (R4). Armed BEFORE the action (a dialog already open cannot be answered over CDP); unarmed ones fail fast with `DIALOG_OPEN`.
- [x] Frames — done as `browser_frames` + `frameId` on page actions (same- and cross-origin via `tabs.sendMessage({frameId})`), not `frame_selector`/`context_id` (D43). Trusted clicks stay top-frame only.
- PRD §5 lists select-option/hover as out-of-scope → two-step PRD sync when this lands.

### R7 — `capabilities` handshake — done (D41)
- [x] Extension reports `protocolVersion`, `implementationRevision`, `actions[]` of the LOADED build on connect.
- [x] Server compares with its own revision; mismatch → log + tool error "extension outdated, reload it in chrome://extensions".
- Why: built-but-not-reloaded extension was a recurring dogfood trap.

### R8 — Agent guidance + save flows as reusable scenarios (D33) — done (D42)
- [x] Tool descriptions + `engineerkit:browser-ext-agent` skill: observe → act → verify loop; "click ok ≠ saved", "load event ≠ SPA ready", "server never retries mutations — inspect the page before re-submitting after a timeout".
- [x] After the agent finishes a multi-step flow (≥3 page actions that succeeded), it ASKS the user whether to save it as a scenario for later reuse. Wording lives in the tool descriptions / skill, not in code.
- [x] On yes: `browser_scenario_save {name, description, steps, params?}` → server → extension → `chrome.storage.local` (key `scenarios`).
  - Steps use R1 semantic targets (refs are rejected at save time).
  - Typed values become `{{param}}` placeholders; values typed into sensitive fields (D8 rules) are NEVER stored — always a placeholder.
- [x] `browser_scenario_list`, `browser_scenario_run {name, params}` (reuses the existing `browser_scenario` runner path), `browser_scenario_delete`.
- [x] Side panel (D32) lists saved scenarios with delete; export/import JSON is optional later (not done).

### R9 — Checkpointed scenario runs — done (D44)
- [x] Record intent before and result after each scenario step; if the SW/server dies mid-run → state `interrupted`, report the last confirmed step, never auto-replay.
- Ref: upstream `cli/common/automation.py` (`TaskState`), `chrome-extension/background.js:496`.

## 3. Not taking from upstream

Managed-tab-only + idle auto-close model, raw CDP / `fetch` without CORS / network event store (break D8), in-extension LLM agent + chat + scheduled tasks, Go REST proxy, per-platform publishing CLIs.
