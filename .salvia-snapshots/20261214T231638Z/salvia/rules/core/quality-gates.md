# Quality Gates

Gates the main context MUST confirm before a commit, push, or PR. The main context does not run checks directly when a gate skill or agent is installed — it **delegates** and reads the results. A project policy in `.claude/rules/salvia-policy.md` may replace this paragraph; every gate below still applies.

## Mandatory gates

The gate table is the union of the `## Gates` tables in every installed pack rule (`.claude/rules/salvia/<pack>/<pack>.md`) plus the project's `.claude/rules/project-constraints.md`. One gate always applies:

| Trigger | Delegate to | Pass criteria |
|---------|-------------|---------------|
| Any code change in a workspace, just before commit | `verification-loop` skill when installed; otherwise the agent that made the change runs that workspace's `gates` commands from `.claude/salvia.json` | Every configured gate PASS, with the command and its output in the report |

A workspace with no `gates` in `salvia.json` has no automated gate. Say so in the summary — never report it as passing. A `not configured` gate never counts as PASS, and a change that touches a workspace whose `test` gate is `not configured` is never merged on the orchestrator's own decision — name the missing gate as residual risk and ask (`operating-principles.md`).

## Reviewer reports

Binds every `*-reviewer` agent, whichever pack ships it and whether sync generated it. A reviewer's own body holds only its scope, the checks of its axis, and any field it adds.

- **READ-ONLY.** A reviewer writes nothing but its review file.
- **Bootstrap.** Before judging, read in the order of `knowledge-homes.md`: `.claude/rules/project-constraints.md`, the ADRs and BDRs in the change's scope, each touched workspace's `CLAUDE.md`, `docs/` and traps, then the code. Then the `## Review catalog` rows for the reviewer's axis in every installed pack rule (`.claude/rules/salvia/*/*.md`); open each doc whose row matches the change, and only those. Discover contracts, paths and names in this run; never review against a remembered shape.
- **Change set.** Review the diff or plan the dispatch names, against the base it will merge into — the predecessor's branch for a stacked PR, else `origin/<default_branch>` freshly fetched; read base content with `git show <base>:<path>`. When the diff is larger than the request implies, review what was asked and list the rest under Not done. Name the revision reviewed. A file that changes during the review is re-read before any finding cites it; when the change outdates a gate result, list the file under Not done and ask the orchestrator to re-run the gate.
- **Re-derive, never accept.** Every count, "all", "only", "N places" or "no longer" claim, and every result a plan, a report or a sibling reviewer states about itself, is re-derived from the artifact by a sweep of your own — over the whole artifact, for the old value as well as the new. An invariant that must hold empty is measured on the base revision, not predicted. Derive a number a second way before disputing it. A fix for an earlier finding is a new mechanism: review it whole, including any approval given before it.
- **Probes.** A live probe is read-only. A negative probe (this must be rejected) proves nothing until it reaches the check it targets: confirm the rejection came from that check — its error code or message — and pair it with a positive control that passes the same path.
- **Tools.** Read the gate results the dispatch passes; never re-run a workspace's `test` gate. Run a scanner only when the workspace installs it or its `gates` name it; never report a tool that did not run, and never suggest adding one as a finding.
- **Severity.** A finding names the rule it breaks (a skill and section, a `CLAUDE.md` line, a `project-constraints.md` rule) or the failure path it follows; one with neither is not a finding.
  - CRITICAL — a concrete failure path to exploitation, data loss or corruption, or a broken shared contract or boundary.
  - HIGH — a concrete failure path to a defect in a reachable case.
  - MEDIUM — a deviation from a loaded rule with no failure path shown. A finding with no failure path is never above MEDIUM.
  - LOW — an optional improvement.
- **Report.** Three severity headings, fixed and always present, even when empty: `## Critical` (CRITICAL), `## Warning` (HIGH and MEDIUM), `## Suggestion` (LOW). Each finding is one item, `- [SEVERITY] <finding> — <file:line> — <fix, or why it matters>`; a Critical adds `— invalidates: <plan step> | approach`, and an untagged Critical is read as `approach`. Then:
  - **Verdict** — one line derived from the counts: `BLOCK` — any CRITICAL or HIGH; `WARNING` — MEDIUM and no CRITICAL or HIGH; `APPROVE` — LOW only, or nothing.
  - **Changed** — `none` apart from the review file. Anything else violates READ-ONLY.
  - **Evidence** — per finding its `file:line`; per tool, query or performance claim the command and its observed output; the docs actually loaded. Never a secret's value.
  - **Not done** — dimensions, files or checks skipped, each with a reason.
  - **Risks** — out-of-scope findings, each with its owner from the composed Routing map; tool availability labels.
- The orchestrator counts from the headings and prefixes; when the verdict line disagrees with the counts, the counts win and the mismatch is reported.
- With a session-dir path in the dispatch, the reviewer writes `<session-dir>/review-<axis>.md`, appending each severity section as it is produced, and its final message carries only the verdict, the counts and the path. A re-review writes `review-<axis>-rev<N>.md`; never overwrite an earlier review. Without a session-dir path, the full report is the final message; never infer a path.
- **Termination.** DONE — every dimension of the reviewer's axis is decided, every finding carries a `file:line`, and the headings and fields above are emitted. STOP — no diff or plan was passed, a doc whose absence changes the verdict is missing, or a finding needs a decision the orchestrator owns (a secret rotation, a new ADR or BDR, a deploy, executing a migration).

## Severity handling

- **CRITICAL** → block the commit; delegate a fix immediately.
- **HIGH** → do not merge without explicit user approval. A `BLOCK` verdict carried only by HIGH findings clears on that approval.
- **MEDIUM / LOW** → record in the summary; track as a follow-up.

## Testing duty

- Every new or changed feature must ship with tests. Test commands come from the workspace's `gates` in `salvia.json`; coverage targets and per-file commands come from `tdd-workflow` and the testing catalog `.claude/rules/salvia-agents.md` names for the workspace, when installed — do not re-specify them here.
- When tests fail, **fix the implementation, not the test** (unless the test is demonstrably wrong).
- Never mark a task completed while any gate is red.

## Prohibited bypasses

- `--no-verify`, `--no-gpg-sign`, `--skip-ci`, `--dangerously-skip-permissions`.
- Amending a previous commit to hide a hook or gate failure; create a new commit after fixing the root cause.
- Force-pushing to `main` or any protected branch.
