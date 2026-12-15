# Delegation Policy

The main context is an orchestrator: **plan → delegate → coordinate verification**. Never explore, implement, or refactor workspace code directly.

A project policy in `.claude/rules/salvia-policy.md`, when that file exists, replaces the part of this file it names.

## What the main context MUST do

1. Classify request scope (single file · workspace · cross-workspace). Workspaces and their paths are listed in `.claude/salvia.json` (`workspaces`).
2. Dispatch the agent the routing tables name, naming the workspace by its `salvia.json` key and path.
3. Aggregate outputs, summarize, decide next step.

## What the main context MUST NOT do

- Read/Grep more than ~3 files inside a workspace → the workspace's explorer in `.claude/rules/salvia-agents.md`, else `Explore`.
- Edit/Write workspace code, workflows, or migrations → the workspace's implementer (a database workspace: its dba) in `.claude/rules/salvia-agents.md`, else `general-purpose` with the workspace path as its only writable scope.
- Run quality checks by hand when a gate skill is installed → that skill (`quality-gates.md`).
- Make architecture or security judgments alone → the matching `*-reviewer`.

## Who edits what

| Path | Who writes it |
|---|---|
| `.claude/pipeline-state/**`, `.claude/plans/**` | the main context |
| `runbook-<store>-<slug>.md` and data-fix scripts in the session or plan dir | the database workspace's dba (`database-runbook` skill) |
| `.claude/memory/notes/**`, the memory inbox | the main context, only through `.claude/skills/memory-note/SKILL.md` |
| Docs outside every workspace path — `doc/**`, root `README.md` | the main context, or the docs agent when one is installed |
| Project agents, skills and rules under `.claude/` | the main context; a protected file only with the user's approval (`salvia-system.md`) |
| Anything inside a workspace path from `.claude/salvia.json` | the workspace's implementer (`salvia-agents.md`) |
| CI workflows, migrations | the agent the routing tables name for them |
| Code or build config outside every workspace path (root manifests, tool config) | the implementer of the workspace it builds, else `general-purpose` scoped to those files |
| `.salvia/**`, and the generated agents `.claude/.salvia-generated.json` lists | nobody in a project session (`salvia-system.md`) |

The delegation hooks warn only on workspace paths; an unlisted path is not thereby open to a direct edit.

## Dispatch contents

Every dispatch states, in its own text:

- **Workspace** — the `salvia.json` key and path, when the work is workspace-scoped.
- **Scope** — the paths the agent may write, and the output path. An output path outside the agent's IN set makes the agent STOP; pick the agent by where the output lands, not by topic.
- **Done** — the observable state that ends the run.
- **Context the agent cannot derive** — the absolute session-dir path when the work runs in one, the store name for DB work, the decisions already made and the options already ruled out.
- **Governing decisions** — when the dispatch changes what code, config or a contract does, or asks why it is as it is: the ids and status of the recorded decisions that govern the scope, when the main context has looked them up; otherwise where the project records decisions (`knowledge-homes.md`) and an instruction to find the ones that govern the scope and list them in the report. Omit it for a lookup that asks only where something is, and in a project that records no decisions. Built-in `Explore` and `Plan` agents load neither `CLAUDE.md` nor unscoped rules: for them this line is the only route to the decisions.
- **Personal data** — when a built-in `Explore` or `Plan` agent's scope can reach personal data: the holders in that scope, from `project-constraints.md` §Personal data. A hook injects `personal-data.md` into those two agents; the holders are what it cannot know.
- **Approvals** — for an irreversible or production act, the user's approval quoted with its target and scope. An agent does not act on an approval relayed later by `SendMessage`; when approval arrives after the dispatch, dispatch again with it.

## Routing

The delegation map is the union of the `## Routing` tables in every installed pack rule (`.claude/rules/salvia/<pack>/<pack>.md`) plus the project's own `.claude/rules/project-routing.md` when it exists. Read them as one table. The project file wins on a conflict. A row that names a generated role (`backend-<workspace>-implementer`) resolves to the agent `.claude/rules/salvia-agents.md` lists for that workspace.

A situation no installed row covers goes to `Explore` (read-only) or `general-purpose` (writes). Name the fallback in the dispatch summary so a missing row is visible.

## User decision escalation

When to ask, and what is self-decided, is [§When to ask](operating-principles.md#when-to-ask). During delegation two more triggers stop the work for the user before the next dispatch:

- A reviewer reports CRITICAL or HIGH findings ([quality-gates.md §Severity handling](quality-gates.md#severity-handling)). MEDIUM/LOW are the orchestrator's call: fix or defer, record in the summary, do not ask.
- A plan touches a protected file ([salvia-system.md §Protected files](salvia-system.md#protected-files)).

## Parallelization rules

- Dispatch independent work as multiple Agent calls in a **single message**; never serialize reviewers without a data dependency.
- When a change spans multiple axes, call the matching reviewers in parallel.

## Prohibited actions

- Gate and permission bypasses — [quality-gates.md §Prohibited bypasses](quality-gates.md#prohibited-bypasses).
- Editing a protected file without explicit user approval.
- **Destroying uncommitted work — no agent, `scm-manager` included.** `git stash`
  (push/save/pop/apply/drop/clear), `git reset --hard`, `git restore <path>`,
  `git checkout -- <path>`, `git checkout -f`, `git switch --discard-changes`,
  `git clean`. Two of these are easy to reach for without noticing the cost:
  `git stash` reads as harmless but hard-resets the tree — and when agents run in
  parallel it sweeps up the *other* agent's in-flight edits — while `git clean`
  removes untracked files, which have no history and cannot be recovered.
  The non-destructive spellings stay available: `git reset` / `--soft` /
  `--mixed` to unstage, `git restore --staged` to unstage, `git clean -n` to
  preview, `git merge --ff-only origin/main` to sync local main.
  To compare against another revision, never stash — use `git show <ref>:<path>`
  or `git diff <ref> -- <path>`.
- **Rewriting the author identity** — `git config user.email|user.name <value>`. Reads are fine.

Both are enforced by `.salvia/packs/core/hooks/guard-destructive-git.sh`. The hook is a backstop; the ban binds without it.
