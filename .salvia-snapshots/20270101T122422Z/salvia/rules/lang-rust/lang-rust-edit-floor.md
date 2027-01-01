---
paths:
  - "**/*.rs"
---

# Rust Edit Floor

An edit to a Rust file inside a workspace whose `language` is `rust` (`.claude/salvia.json`) that does not go through the workspace's implementer follows `.claude/rules/salvia/quality/quality.md` §Direct edits. The Rust rules it binds are `.claude/skills/rust-conventions/SKILL.md`; a file outside those workspaces is not covered.

- Before commit, `cargo fmt --check` passes as well as the gates.
