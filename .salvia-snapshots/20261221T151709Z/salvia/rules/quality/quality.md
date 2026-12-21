# Quality

The pre-commit gate (`verification-loop`), the TDD method (`tdd-workflow`), cross-cutting code rules (`coding-standards`), and two read-only reviewers. Language and framework packs plug into them through `## Testing catalog`, `## Review catalog` and their workspace `gates` in `.claude/salvia.json`; domain packs build their explorer, implementer and reviewer roles on its templates.

## Routing

| Situation | Primary call | Parallel helpers |
|---|---|---|
| Auth · authorization · user input · API endpoint exposure · external data ingestion · outbound fetch · secrets · data access policies · crypto | `security-reviewer` | — |
| Module boundaries · shared contracts · a plan touching 2+ workspaces · a change against an accepted ADR | `architecture-reviewer` | — |
| Pre-commit / pre-PR verification | `verification-loop` skill | — |
| Confirmed plan steps in a workspace | that workspace's implementer in `.claude/rules/salvia-agents.md` | — |
| Convention review of a change in a workspace | that workspace's reviewer in `.claude/rules/salvia-agents.md` | — |

## Workspace agents

`salvia-sync` generates one agent per role of each workspace's domain, named `<domain>-<workspace>-<role>`, and lists them in `.claude/rules/salvia-agents.md`.

- **Body = domain × role.** A domain pack (`domain-<d>`) declares its roles in `pack.json` `roles`. A role with `base: explorer`, `base: implementer` or `base: reviewer` is this pack's common contract — `explorer/explorer.md` (code location), `implementer/implementer.md` (execution) or `reviewer/reviewer.md` (convention review) — with the domain's `roles/<role>.md` inserted at `{{domain_role}}`; any other role is its `roles/<role>.md` whole.
- **Stack = skills.** Preloaded, in order: `coding-standards` and `tdd-workflow` (roles with the implementer or reviewer base), the domain's `inject`, the workspace `profile`'s skills, the language pack's `inject`, the framework pack's `inject`, then the project skills `workspaces.<name>.conventions` lists. Language and framework never appear in a body, so changing them keeps every agent name.
- **Per-role settings.** `model`, `effort`: the domain role's default, then the language pack's `roles.<role>`, the framework pack's, and `workspaces.<name>.<role>` in `salvia.json`. `in` (writable globs relative to the workspace path; default `**`; a reviewer reviews the same globs) comes from the same layers, the last one set replacing the rest; `tools` add up across them. `hooks` (agent-scoped entries, concatenated) come from the domain, language and framework packs only — a workspace sets none. `workspaces.<name>.<role>: false` generates none of that role.
- **Capability exports.** A domain role may `use` an export a workspace-scope capability declares: sync resolves it against that workspace's own provider selection — the first provider in the slot's order that provides the export's features — and adds that provider's export tools and usage skills to the role; no such provider is a sync error for that role.
- A stack-specific rule lives in one of the injected skills, never in a template. A field the implementer adds to its report is the skill's `## Implementer output`.
- Never edit a generated file; change `salvia.json` or the pack, then re-run sync.

## Gates

| Trigger | Delegate to | Pass criteria |
|---|---|---|
| Any code change in a workspace, just before commit | `verification-loop` skill | `Overall: READY` ("6/6 PASS"): every configured gate of each changed workspace PASS, secret scan PASS, diff review PASS |
| Security-sensitive code changed (first routing row) | `security-reviewer` | 0 CRITICAL, 0 HIGH |
| Cross-workspace change, or a shared contract changed | `architecture-reviewer` | No module-boundary or contract violation: 0 CRITICAL, 0 HIGH |

## Reviewer reports

Binds every `*-reviewer` agent, whichever pack ships it and whether sync generated it. A reviewer's own body holds only its scope, the checks of its axis, and any field it adds.

- **READ-ONLY.** A reviewer writes nothing but its review file.
- **Bootstrap.** Before judging, read in the order of `knowledge-homes.md`: `.claude/rules/project-constraints.md`, the ADRs and BDRs in the change's scope, each touched workspace's `CLAUDE.md`, `docs/` and traps, then the code. Then the `## Review catalog` rows for the reviewer's axis in every installed pack rule (`.claude/rules/salvia/*/*.md`); open each doc whose row matches the change, and only those. Discover contracts, paths and names in this run; never review against a remembered shape.
- **Change set.** Review the diff or plan the dispatch names, against the base it will merge into — the predecessor's branch for a stacked PR, else `origin/<default_branch>` freshly fetched; read base content with `git show <base>:<path>`. When the diff is larger than the request implies, review what was asked and list the rest under Not done. Name the revision reviewed. A file that changes during the review is re-read before any finding cites it; when the change outdates a gate result, list the file under Not done and ask the orchestrator to re-run the gate.
- **Re-derive, never accept.** Every count, "all", "only", "N places" or "no longer" claim, and every result a plan, a report or a sibling reviewer states about itself, is re-derived from the artifact by a sweep of your own — over the whole artifact, for the old value as well as the new. An invariant that must hold empty is measured on the base revision, not predicted. Derive a number a second way before disputing it. A fix for an earlier finding is a new mechanism: review it whole, including any approval given before it.
- **Probes.** A live probe is read-only. A negative probe (this must be rejected) proves nothing until it reaches the check it targets: confirm the rejection came from that check — its error code or message — and pair it with a positive control that passes the same path.
- **Tools.** Read the gate results the dispatch passes; never re-run a workspace's `test` gate. Run a scanner only when the workspace installs it or its `gates` name it; never report a tool that did not run, and never suggest adding one as a finding.
- **Severity.** A finding names the rule it breaks (a skill and section, a `CLAUDE.md` line, a `project-constraints.md` rule) or the failure path it follows; one with neither is not a finding. The scale, and the verdict the findings yield, are `.claude/rules/salvia/core/quality-gates.md` §Severity handling.
- **Report.** Three severity headings, fixed and always present, even when empty: `## Critical` (CRITICAL), `## Warning` (HIGH and MEDIUM), `## Suggestion` (LOW). Each finding is one item, `- [SEVERITY] <finding> — <file:line> — <fix, or why it matters>`; a Critical in a plan or implementation review adds `— invalidates: plan.md Step N.M | approach`, and an untagged Critical is read as `approach`. Then:
  - **Verdict** — one line, `BLOCK`, `WARNING` or `APPROVE`, derived from the counts.
  - **Changed** — `none` apart from the review file. Anything else violates READ-ONLY.
  - **Evidence** — per finding its `file:line`; per tool, query or performance claim the command and its observed output; the docs actually loaded. Never a secret's value.
  - **Not done** — dimensions, files or checks skipped, each with a reason.
  - **Risks** — out-of-scope findings, each with its owner from the composed Routing map; tool availability labels.
- The orchestrator counts from the headings and prefixes; when the verdict line disagrees with the counts, the counts win and the mismatch is reported.
- With a session-dir path in the dispatch, the reviewer writes `<session-dir>/review-<axis>.md`, appending each severity section as it is produced, and its final message carries only the verdict, the counts and the path. A re-review writes `review-<axis>-rev<N>.md`; never overwrite an earlier review. Without a session-dir path, the full report is the final message; never infer a path.
- **Termination.** DONE — every dimension of the reviewer's axis is decided, every finding carries a `file:line`, and the headings and fields above are emitted. STOP — no diff or plan was passed, a doc whose absence changes the verdict is missing, or a finding needs a decision the orchestrator owns (a secret rotation, a new ADR or BDR, a deploy, executing a migration).

## Testing duty

Every new or changed feature ships with tests. Test commands come from the workspace's `gates` in `.claude/salvia.json`; coverage targets, per-file commands and the rule for editing a test come from `tdd-workflow` and the workspace's testing catalog.

A test that cannot run where the agent runs (no container runtime, no reachable service) is reported `not run` with the CI job that covers it, never PASS, and the step it proves is not done until that job passes.

## Direct edits

An edit inside a workspace that does not go through its implementer — by the main context or any other agent — still honors this floor. Delegation stays the default (`.claude/rules/salvia/core/delegation-policy.md`).

- Read the workspace `CLAUDE.md`, when present, and `.claude/rules/project-constraints.md` before the first edit.
- Read `.claude/skills/coding-standards/SKILL.md` and the conventions skill the language's edit-floor rule names before the first edit; both bind the edit as they bind an implementer.
- A check that fails after the edit is fixed at its cause: never suppressed (`coding-standards` §Forbidden across the repo), and a failing test is never skipped, disabled or deleted to get green (`.claude/skills/tdd-workflow/SKILL.md` §Test Modification Protocol).
- The `## Direct-edit floor` of each installed pack rule that covers the workspace's stack binds as well.
- Before commit, the pre-commit gate runs on the workspace's `gates`; a gate that is not configured is reported as such.
- When the edit would break a line of this floor: stop, back out your own edit (never another agent's in-flight work), and delegate the task to the workspace's implementer in `.claude/rules/salvia-agents.md`.

## Reviewer code navigation

Both reviewers read this section before navigating code.

- Enumerate what reaches every changed contract symbol, auth check, route handler or query, and every reader and writer of a changed table.

## Testing catalog contract

A workspace's testing catalog is the skills its row in `.claude/rules/salvia-agents.md` lists: the stack skill (the framework pack's `## Testing catalog`, else the language pack's) and, where the workspace has a test runner, the runner's usage skill. `tdd-workflow`, `verification-loop` and the implementer read them there; what a workspace does when its row names none is `tdd-workflow` §Testing catalog.
