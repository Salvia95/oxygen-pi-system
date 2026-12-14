# Rust Language Pack

Applies to every workspace in `.claude/salvia.json` whose `language` is `rust`. Agents and skills read the workspace path there; "the Rust workspace" below means that path.

## Pack premises

Rust on the stable toolchain (or the one `rust-toolchain.toml` pins), built with Cargo from a committed `Cargo.lock`, formatted by `rustfmt`, linted by `clippy`. A workspace that departs from a premise says so in its own `CLAUDE.md`; every rule and skill of this pack that rests on that premise yields to the workspace convention, and the agent names the rule it set aside in its report. A stricter convention in the workspace `CLAUDE.md` also wins over this pack.

## Default gate commands

When the Rust workspace's `gates` is empty, propose these to the user as the `gates` entry — they are defaults, not the project's command, and the gate stays `not configured` until `salvia.json` holds them:

| Gate | Default (run from the workspace path) |
|---|---|
| `typecheck` | `cargo check --all-targets --locked` |
| `lint` | `cargo clippy --all-targets --locked -- -D warnings` |
| `test` | `cargo test --locked` |
| `build` | `cargo build --release --locked` |

In a Cargo workspace whose members differ in features, add `--workspace` or the `--features` set CI uses; read `Cargo.toml` and the CI workflow first. Never run a cargo subcommand the toolchain does not install (`cargo llvm-cov`, `cargo deny`, `cargo nextest`) as a gate.

## Testing catalog

`rust-testing` — `.claude/skills/rust-testing/SKILL.md` (unit, integration, binary and doc tests, snapshot tests, step and done checks). Default runner: `cargo` (`defaults` in this pack's `pack.json`); a workspace's `test.provider` replaces it.

## Review catalog

| Axis | Read when the change | Doc |
|---|---|---|
| security | adds or changes `unsafe`, an FFI boundary, or deserializes or parses untrusted input | `.claude/skills/rust-conventions/SKILL.md` §Unsafe and FFI, §Untrusted input |

## Shared rules

- Dependencies change only through `Cargo.toml` with the lockfile updated in the same change; never edit `Cargo.lock` by hand, and never build without `--locked` in a gate.
- `target/` is build output: no agent writes there, and no search or glob of this pack reaches into it.
