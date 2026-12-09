# Screen change checks

Run every check before reporting a screen change done. Report each with its result line and the base (`HEAD <hash>` and whether the tree has uncommitted changes).

## Commands

- Unit tests: `./bin/just.exe unit` (node `--test` over `tests/unit-*.test.*`).
- Screen program tests: `./bin/just.exe tui-test` (`cargo test --release` in `installer/oxy-tui`). From the Claude Code Bash tool's top-level shell call `./bin/just.exe`, never `just` from PATH: there `source ./env.sh` breaks PATH.
- Rust changed: `./bin/just.exe tui-build` rebuilds `bin/oxy-tui.exe`. It cannot overwrite an exe a running session holds.
- Install flow in line-input mode: `bash tests/installer-sandbox.sh` (several minutes). Do not start it while another agent runs the same check or an E2E run (shared-resource table: `docs/dev-process.md` §4).
- Repository hygiene: `bash tests/repo-hygiene.sh` (CRLF, `NUL` files, key-shaped strings).

## Real-terminal capture

- `tests/tui-capture/tuicap.sh` runs the screen in a psmux session and captures mintty 80×24 as text and PNG. Look at the capture; a fake terminal or the demo screen alone does not count.
- Check that every line's display width fits the window, and that every line ending in `…` is meant to.
- Run the installer only with `--sandbox <dir>` and the mock vLLM (`tests/mock-vllm.mjs`); save Tweak changes only in a sandbox-installed copy.
- Never save to the repository's real `agent/oxy.env`, never print a key, never touch the user's terminal window. Stop sessions and attached windows with `stop`.
- Give each task's capture session a unique name so captures by other agents do not collide. Never run `tui-build` during a capture.
- The user views a change with `just install-demo`.
