# Project Constraints

Fixed constraints for this project. Salvia pack rules defer to this file wherever they say "per `project-constraints.md`". If a plan violates any of these, stop and confirm with the user before dispatching agents.

## Workspaces

Paths, stacks and gate commands live in `.claude/salvia.json`. State here only what that file cannot: which workspace owns what, and the dependency direction between them.

- `harness` owns the Node logic and every word on screen (`installer/*.mjs`), the pi extensions, scripts and tests. `oxy-tui` only draws and reads keys. `harness` drives `oxy-tui`, never the reverse.
- Model-facing text — `agent/skill-library/**`, `agent/AGENTS.md`, `agent/prompts/**`, `agent/agents/**` — is outside every implementer's scope: it changes only with a real-model measurement (`skill-evaluator`), as its own batch apart from screen text.
- Gate commands run in the Windows Git Bash checkout (`./runtime/node/node.exe`, `./bin/just.exe`); a session without that runtime reports each gate as not run, never as passing.

## Shared contracts

- The screen pipe protocol between `harness` and `oxy-tui`: `installer/oxy-tui/src/protocol.rs` (header comment), `src/model.rs`, `installer/tui.mjs` and `tests/unit-tui.test.mjs` change together, in one plan with steps for both workspaces.
- Component → skill wiring: `CATALOG[*].skills` in `installer/components.mjs` and `agent/skill-library/<name>/`.
- The installer's line-input numbering: changing the order or count of options updates `tests/installer-sandbox.sh` first.

## Environment limits

Every dispatch carries these:

- The installer runs only with `--sandbox <dir>` and the mock vLLM; Tweak saves only to a sandbox-installed copy.
- Never edit the repository's real `agent/llm.json`, `agent/secrets.json` or `agent/oxy.env`; never print a key.
- Line endings are LF (`.gitattributes`); no binary enters the repository (executables come through fetch from releases); no external npm package.
- A dispatch says whether another agent may be running tests, real-LLM requests or psmux sessions at the same time (shared-resource table: `docs/dev-process.md` §4). Re-run a check that failed while another agent ran heavy tests once before blaming the code.

## Design system

Colors, fonts and symbols for every screen: `.claude/rules/oxygen-design.md`.

## Commit convention

```
<type>(<workspace>): <description>
```

- `type`: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`, `ci`
- `workspace`: a key of `workspaces` in `.claude/salvia.json` (omit for cross-cutting or root-level changes)

## Approval required

Beyond `operating-principles.md` §When to ask, these wait for the user's explicit approval, named target and scope immediately beforehand: a GitHub Release or tag, any change to the real install (`%LOCALAPPDATA%\Programs\oxygen-pi`), paid LLM use (state the expected requests and tokens), a test that touches the user's own terminal or mouse, and a hard-to-reverse deletion. A spec moves to `승인` only on the user's word (`docs/dev-process.md` §2).

A decision an agent made on its own that changes what the user sees is a proposal: bring it to the user before it lands.

## Files that must not be edited without explicit approval

The salvia defaults (`.claude/rules/salvia/core/salvia-system.md`, Protected files) apply. Add project-specific ones here.

- A capture the user confirmed, and the confirmed items of an approved `docs/*-spec.md`: change only through a spec edit the user approves.
