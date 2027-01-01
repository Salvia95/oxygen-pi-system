---
name: oxygen-tui
description: >
  Oxygen's installer and Tweak screens: the Node-logic / Rust-screen split, the decisions users
  already confirmed, the Korean wording rules, where each kind of change lives, and the checks a
  screen change must pass. Use it whenever an installer, Tweak or component-selection screen, its
  wording, keys or step flow, or the oxy-tui screen program changes. It is not for pi's own TUI or
  pi extension widgets.
---

# Oxygen installer and Tweak screens

The rules are `docs/tui-spec.md`. A change that alters a rule edits that spec first and waits for the user's approval; a change inside rules the spec already fixes (wording polish, a layout bug, a new screen built by the existing rules) goes ahead.

## Fixed context

- Target: the pi coding-agent harness on air-gapped Windows 11 PCs. Screen text is Korean; commands, paths, identifiers and tool names stay in their original form.
- **Logic is Node, drawing is Rust.** `installer/install.mjs` (install: a step flow), `installer/tweak.mjs` (settings: a hub — pick one item, change it, save at once) and `installer/select-components.mjs` (the fetch selection screen) decide what to ask and own the wording. `installer/tui.mjs`'s `UI` (`select` `multiselect` `input` `confirm` `confirmTyped` `task` `busy` `notice` `pause` `outside`) builds the instructions. `installer/oxy-tui` (Ratatui, built to `bin/oxy-tui.exe`) only draws and reads keys; the two exchange one JSON line at a time over a named pipe (`src/protocol.rs`, `src/model.rs`).
- Two run modes reach every decision: remote mode (a TTY and the exe present) and line-input mode (piped input, `TERM=dumb`, no exe, or `OXY_TUI=line`; numbered answers). `tests/installer-sandbox.sh` drives line-input mode by feeding numbers in order.
- Node uses only the bundled Node 22 standard library. Rust depends only on ratatui (crossterm), serde, serde_json and unicode-width. No binary enters the repository; the exe comes from a GitHub Release through fetch.

## Confirmed (change only through the spec and the user)

- The banner `O² xy GEN PI` (`banner.rs`): the large banner when the window is at least 64 wide and 24 high, else one line; no third size.
- The reference window is mintty 80×24: large banner, position under the version on the right, single borderless column, a blank line between groups, the key guide at the bottom. Every window under 30 lines uses this layout.
- Windows of 30+ lines and 100+ columns use the panel layout (step-list panel, detail panel beside the list).
- A capture the user confirmed is the spec; never redraw it as a similar picture.
- Tweak is a hub, never a step flow.
- Colors, fonts and symbols follow `.claude/rules/oxygen-design.md`.

## Wording (full rules and term table: `docs/tui-spec.md` §6)

- Formal polite Korean (합니다체), using only words real Korean software uses (선택 · 테스트 · 실행 · 제외); no coined words and no attribute-labelled descriptions (`바뀌는 것:`).
- Particles attach to Latin words without doubled forms (`은(는)`); no `›` `→` `—`, and no chain of three or more ` · `.
- A selection header is one sentence (`변경할 값을 선택하세요`); an input header is the value's name (`API 키`).
- An option says what happens when chosen; never `예` / `아니요`. A component or skill option is the tool name plus one line of what it does.
- Every visible sentence fits 74 columns, measured with `displayWidth`, never counted by hand.
- Only dangerous confirmations (delete, unregister) are pop-ups; ordinary confirmations are lists.

## Where a change goes

- Wording lives in `install.mjs`, `tweak.mjs`, `components.mjs`; shared behavior in `tui.mjs` and `oxy-tui/src`. Never reimplement a shared rule per screen.
- Fitting a line to the window width goes through `text::fit` (a path, or a line ending in one, is shortened in the middle of the path); never call `trunc` directly.
- Layout changes touch only the relevant function in `view.rs` (panels) or `view_a.rs` (single column).
- A new protocol field changes the `protocol.rs` header comment, `model.rs` and `tests/unit-tui.test.mjs` together — a cross-workspace change: plan it as steps for both workspaces' implementers.
- Changing the order or count of line-input options first updates the input numbers in `tests/installer-sandbox.sh`.
- Never change model-facing text (MCP descriptions, `AGENTS.md`, skills) in the same change as screen text.

## Checks

A screen change is done only with every check in [references/verification.md](references/verification.md), the real-terminal capture included.
