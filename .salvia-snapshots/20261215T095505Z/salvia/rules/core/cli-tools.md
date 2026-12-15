# CLI Tools

Use `rg` · `fd` · `bat` · `eza` for shell commands — `enforce-modern-cli.sh` blocks the legacy tool when the replacement is installed and names it. Two things the hook does not tell you:

- When aliases do not resolve in a non-interactive shell, the real binaries are `fdfind` · `batcat`.
- **`Grep` and `Glob` may be absent from the session entirely** — the error reads `No such tool available: Grep`. This is not a permission problem: an agent with Bash falls back to `rg` · `fd` and never reports "search unavailable"; an agent without Bash names the missing tool and stops.

## Code exploration

Route by query shape — not a fallback chain:

| Query | Tool |
|---|---|
| Intent, symbol location, callers/callees, impact of a change | the code index's usage skill, when the project selects one (`.claude/rules/salvia-agents.md` §Capabilities); else literal search, widened to every spelling of the name |
| Literals, exact file sets, imports, URL strings of an HTTP contract | `rg` / `fd`; without Bash, Grep / Glob |
| Module boundaries | the stack's own enforcement (named in that framework or language pack's rule) |

A code-exploration guide that `.claude/rules/project-constraints.md` names overrides this table.

## History without a shell

Every agent sync generates has the read-only `salvia-git` server: `log`, `show`, `diff`, `is_ancestor`, `worktrees`, `worktree_divergence`. An agent without Bash reads history only through it.

- When no `mcp__salvia-git__*` tool is in the tool set, put `[salvia-git unavailable: not served]` first under Risks, list each history question under Not done, and answer it no other way.
- Paths are repository-relative; a rev is a commit, branch, tag or relative ref. The server refuses options and `..` ranges: pass `base` and `head` to `diff` instead.

## Long commands

- A foreground Bash call sets `timeout` at or below 290000.
- A command that can pass ~4 minutes, queueing included, runs with `run_in_background: true` (no trailing `&`), logging to `$J.log` and writing `exit=$?` to `$J.exit`, where `$J` is a path new to this launch — through the project's background-job helper when `project-constraints.md` names one.
- The main context waits on the job's task notification. A subagent gets none: it waits with `timeout 280 bash -c 'until [ -f "$1" ]; do sleep 5; done' _ "$J.exit"`, repeated while the marker is absent, and never ends its turn to wait — an ended turn ends the run.
- A server writes no exit marker: wait for its port or its ready line with the same `timeout`-bounded loop, and read its log when the bound passes.
- Never wait any other way: no `sleep` toward a wall-clock target, no unbounded loop, no polling of another run's processes.
