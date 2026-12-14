---
paths:
  - "**/*.rs"
---

# Rust Edit Floor

Fallback floor for an edit to Rust files inside a workspace whose `language` is `rust` (`.claude/salvia.json`) that does **not** go through the workspace's implementer in `.claude/rules/salvia-agents.md`. Delegation stays the default (`.claude/rules/salvia/core/delegation-policy.md`); this file is the minimum a direct edit still honors. Files outside such a workspace are not covered.

A workspace whose `CLAUDE.md` departs from a pack premise ([§Pack premises](lang-rust.md#pack-premises)) follows its own convention for that premise; every other line here still binds.

## Every direct edit

- Read the workspace `CLAUDE.md`, when present, before the first edit.
- No hardcoded secrets; configuration comes from the environment or the workspace's config files.
- After a compile, clippy or test failure, stop and investigate. Never "fix" it with `#[allow(...)]`, `#[ignore]`, an added `.clone()` or `unwrap()` to silence the borrow checker or a `Result`, or by deleting the failing test.

## Rust

- No `unwrap()` / `expect()` outside tests and invariants the code proves at that line; propagate with `?`.
- No new `unsafe` block without a `// SAFETY:` comment stating the invariant (`.claude/skills/rust-conventions/SKILL.md` §Unsafe and FFI).
- No new dependency or feature without `Cargo.toml` and `Cargo.lock` changing together.
- The installed framework rule's direct-edit lines (its `## Shared rules`) bind as well.
- Before commit: the workspace's `typecheck`, `lint` and `test` gates from `salvia.json` (pack defaults in `lang-rust.md` when `gates` is empty), and `cargo fmt --check`.

## When a direct edit is about to violate these

Stop, revert the staged change, and delegate the task to the workspace's implementer in `.claude/rules/salvia-agents.md`.
