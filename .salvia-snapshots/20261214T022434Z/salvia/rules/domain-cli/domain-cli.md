# CLI Domain

Applies to every workspace in `.claude/salvia.json` whose `domain` is `cli` — command-line programs and terminal UIs. Sync generates its explorer, implementer and reviewer; each workspace's agent names, stack and testing catalog are listed in `.claude/rules/salvia-agents.md` — "the workspace's `<role>`" below means the agent of that role in that file. A workspace whose `profile` is `tui` also preloads `tui-guidelines`.

## Routing

| Situation | Primary call | Parallel helpers |
|-----------|--------------|------------------|
| Code discovery in a CLI workspace — entry points, argument parsing, subcommands, I/O and exit paths, screens | the workspace's explorer (`cli-<workspace>-explorer`, ≤3 parallel) | — |
| Confirmed plan steps in a CLI workspace | the workspace's implementer (`cli-<workspace>-implementer`) | the workspace's explorer (pre-scan) |
| Convention review of a change in a CLI workspace | the workspace's reviewer (`cli-<workspace>-reviewer`) | the axis reviewers the change touches |

## Gates

| Trigger | Delegate to | Pass criteria |
|---------|-------------|---------------|
| Any code change in a CLI workspace, before commit | the workspace's `gates` (through `verification-loop`) | Every configured gate PASS; a gate that is not configured is reported as such |
| A TUI screen changed (workspace `profile` `tui`) | the workspace's implementer | The gates above, plus the capture evidence of `.claude/skills/tui-guidelines/SKILL.md` §Verification |

## Shared rules

- A change to a subcommand, flag, environment variable, exit code or machine-readable output format is a contract change: the plan names its known invokers (scripts, CI workflows, other workspaces), and their edits are routed to those owners.
- The minimum terminal size, the theme file and the capture tool follow `.claude/skills/tui-guidelines/SKILL.md` §Layout and resize and §Verification.
