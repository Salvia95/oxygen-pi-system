# Quality Gates

Gates the main context MUST confirm before a commit, push, or PR. The main context does not run checks directly when a gate skill or agent is installed — it **delegates** and reads the results. A project policy in `.claude/rules/salvia-policy.md` may replace this paragraph; every gate below still applies.

## Mandatory gates

The gate table is the union of the `## Gates` tables in every installed pack rule (`.claude/rules/salvia/<pack>/<pack>.md`) plus the `## Gates` table of the project's `.claude/rules/project-routing.md` and the gates `.claude/rules/project-constraints.md` states. One gate always applies:

| Trigger | Delegate to | Pass criteria |
|---------|-------------|---------------|
| Any code change in a workspace, just before commit | the gate skill an installed pack's `## Gates` row names for this trigger; without one, the agent that made the change runs that workspace's `gates` commands from `.claude/salvia.json` | Every configured gate PASS, with the command and its output in the report |

A workspace with no `gates` in `salvia.json` has no automated gate. Say so in the summary — never report it as passing. A `not configured` gate never counts as PASS; what a missing `test` gate means for a merge is [§When to ask](operating-principles.md#when-to-ask).

Never mark a task completed while any gate is red.

## Severity handling

Every review finding carries one severity:

- CRITICAL — a concrete failure path to exploitation, data loss or corruption, or a broken shared contract or boundary.
- HIGH — a concrete failure path to a defect in a reachable case.
- MEDIUM — a deviation from a loaded rule with no failure path shown. A finding with no failure path is never above MEDIUM.
- LOW — an optional improvement.

A review's verdict follows from its findings: `BLOCK` — any CRITICAL or HIGH; `WARNING` — MEDIUM and no CRITICAL or HIGH; `APPROVE` — LOW only, or nothing.

What the orchestrator does with each:

- **CRITICAL** → block the commit and delegate a fix without asking. One that invalidates the approach, not a step, stops the work for the user.
- **HIGH** → delegate a fix without asking. Merging with one unfixed needs the user's explicit approval; a `BLOCK` verdict carried only by HIGH findings clears on that approval.
- **MEDIUM / LOW** → the orchestrator's call: fix or defer, record in the summary, never ask.

## Prohibited bypasses

- `--no-verify`, `--no-gpg-sign`, `--skip-ci`, `--dangerously-skip-permissions`.
- Amending a previous commit to hide a hook or gate failure; create a new commit after fixing the root cause.
