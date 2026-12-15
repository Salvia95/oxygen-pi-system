# Quality

The pre-commit gate (`verification-loop`), the TDD method (`tdd-workflow`), cross-cutting code rules (`coding-standards`), and two read-only reviewers. Language and framework packs plug into them through `## Testing catalog`, `## Review catalog` and their workspace `gates` in `.claude/salvia.json`; domain packs build their implementer and reviewer roles on its templates.

## Routing

| Situation | Primary call | Parallel helpers |
|---|---|---|
| Auth · authorization · user input · API endpoint exposure · external data ingestion · outbound fetch · secrets · data access policies · crypto | `security-reviewer` | — |
| Module boundaries · shared contracts · a plan touching 2+ workspaces · a change against an accepted ADR | `architecture-reviewer` | — |
| Pre-commit / pre-PR verification | `verification-loop` skill | — |
| Confirmed plan steps in a workspace | that workspace's implementer in `.claude/rules/salvia-agents.md` (`## Workspace agents`) | — |
| Convention review of a change in a workspace | that workspace's reviewer in `.claude/rules/salvia-agents.md` | — |

## Workspace agents

`salvia-sync` generates one agent per role of each workspace's domain, named `<domain>-<workspace>-<role>`, and lists them in `.claude/rules/salvia-agents.md`.

- **Body = domain × role.** A domain pack (`domain-<d>`) declares its roles in `pack.json` `roles`. A role with `base: implementer` or `base: reviewer` is this pack's common contract — `implementer/implementer.md` (execution) or `reviewer/reviewer.md` (convention review) — with the domain's `roles/<role>.md` inserted at `{{domain_role}}`; any other role is its `roles/<role>.md` whole.
- **Stack = skills.** Preloaded, in order: `coding-standards` and `tdd-workflow` (roles with a base), the domain's `inject`, the workspace `profile`'s skills, the language pack's `inject`, the framework pack's `inject`, then the project skills `workspaces.<name>.conventions` lists. Language and framework never appear in a body, so changing them keeps every agent name.
- **Per-role settings.** `model`, `effort`: the domain role's default, then the language pack's `roles.<role>`, the framework pack's, and `workspaces.<name>.<role>` in `salvia.json`. `in` (writable globs relative to the workspace path; default `**`; a reviewer reviews the same globs) comes from the same layers, the last one set replacing the rest; `tools` add up across them. `hooks` (agent-scoped entries, concatenated) come from the domain, language and framework packs only — a workspace sets none. `workspaces.<name>.<role>: false` generates none of that role.
- **Capability exports.** A domain role may `use` an export a workspace-scope capability declares (`web-verify.capture`): sync resolves it against that workspace's own provider selection — the first provider in the slot's order that provides the export's features — and adds that provider's export tools and usage skills to the role; no such provider is a sync error for that role.
- A stack-specific rule lives in one of the injected skills, never in a template. A field the implementer adds to its report is the skill's `## Implementer output`.
- **Capability roles.** Sync also generates one agent per role of each capability a provider is selected for, named by the role (`scm-manager`, `deployer`), with the capability's `roles/<role>.md` as the whole body — no base. Providers reach it only as preloaded skills, `tools`, `in` and `hooks`; `salvia-agents.md` §Capabilities lists them.
- Never edit a generated file; change `salvia.json` or the pack, then re-run sync.

## Gates

| Trigger | Delegate to | Pass criteria |
|---|---|---|
| Any code change in a workspace, just before commit | `verification-loop` skill | `Overall: READY` ("6/6 PASS"): every configured gate of each changed workspace PASS, secret scan PASS, diff review PASS |
| Security-sensitive code changed (first routing row) | `security-reviewer` | 0 CRITICAL, 0 HIGH |
| Cross-workspace change, or a shared contract changed | `architecture-reviewer` | No module-boundary or contract violation: 0 CRITICAL, 0 HIGH |

## Reviewer reports

Headings, verdict and report files follow `.claude/rules/salvia/core/quality-gates.md` §Reviewer reports, for these two reviewers and every reviewer in a pack that requires quality. On top of it:

- A Critical in a plan or implementation review carries `invalidates: plan.md Step N.M | approach`. An untagged Critical is read as `approach`.

## Reviewer code navigation

Both reviewers read this section before navigating code.

- Enumerate what reaches every changed contract symbol, auth check, route handler or query, and every reader and writer of a changed table. A project's `doc/CODE_EXPLORATION_GUIDE.md` overrides how.

## Testing catalog contract

A workspace's testing catalog is the runner's usage skill (the `test` capability's provider) plus the stack skill (the framework pack's `## Testing catalog`, else the language pack's); sync lists both per workspace in `.claude/rules/salvia-agents.md`, where `tdd-workflow`, `verification-loop` and the implementer read them. What each part holds, and the defaults when one is missing, is the rule of the `test` capability when it is installed. A workspace whose row names neither uses the fallback in `tdd-workflow`; name the gap in the delivery report.
