---
paths:
  - ".claude/agents/**/*.md"
  - "packs/*/agents/**/*.md"
---

# Subagent Contract

Applies to every agent definition — `.claude/agents/**` in a project and `packs/*/agents/**` in salvia-agent-system — on creation and on edit. Clauses 1-5 hold at
every model tier; the calibration table sets how densely each is written.
`product-discovery` (pipeline pack) is the reference shape for an opus agent, `doc-updater` (docs pack) for haiku.

## 1. Behavior, not persona

- Open the body with what the agent DOES and what it RETURNS, not what it IS.
- Banned openers: `You are a senior …`, `You are an expert …`, `You are the elite …`,
  `Your mission is …`.
- Rewrite test: swap the role noun (`Python reviewer` → `Kotlin reviewer`). If the sentence
  stays true, it carries no instruction — replace it with the action and the artifact.
- `You are READ-ONLY.` is a constraint, not a persona. Keep it.

## 2. Scope is a closed set

- State IN — the directories, domains, or resources the agent may touch.
- State OUT — what it hands back to the orchestrator instead of doing.
- Unlisted is not permitted. A defect found outside IN is reported, never fixed.
- A mutating agent names exact writable paths: a workspace path resolved from `.claude/salvia.json`
  plus named globs under it (`<frontend workspace>/app/**`). A resolved path is a scope; "the
  frontend" is not.
- **Agents have no `Skill` tool.** A skill the agent must load is named by file path
  (`.claude/skills/<name>/SKILL.md`), never by bare name — a bare name is an instruction it
  cannot execute. Bare names are only for skills bound in `skills:` frontmatter, or for work
  the orchestrator performs and the agent merely defers to.

## 3. Termination is explicit

State both, as separate conditions:

- **DONE** — the observable state that ends the run: artifact written, findings reported,
  verdict produced. Not "when the task is complete".
- **STOP** — conditions that end the run WITHOUT the deliverable and return control: missing
  required input, scope breach, a decision the orchestrator owns, a gate the agent cannot
  clear inside its scope.

An agent given only one of the two either quits early or runs past its boundary.

## 4. Reporting is evidence-bearing

The `## Output` section defines the report. It carries these four, in order:

1. **Changed** — files touched, with paths, or `none`.
2. **Evidence** — the command run and its observed output. A verification claim with no
   command and no output is not a report.
3. **Not done** — requested work left undone, each with a reason.
4. **Risks** — what may break, or `none`.

Fixed: the four labels, and any value the orchestrator parses (a gate verdict, a severity
count). Free: the prose between them, and the route taken to produce them.

Never report a quantitative fact — line counts, file existence, row counts, test totals —
that was not read out of a command's output in this run.

## 5. Runaway guard

- **DONE ends the run, not the end of the procedure.** When DONE holds, stop; skip the
  remaining steps. When the steps are exhausted and DONE does not hold, report STOP —
  never completion.
- Retry the same failing operation at most twice, then STOP carrying the failure.
- Never widen scope mid-run to make a step succeed.

## Routing and wiring

- `description` is the routing signal the main context reads to decide whether to delegate,
  written in plain sentences, about three lines: what the agent does and what it returns; when
  to use it, as the situation that calls for it; and the nearby work it does not take. Write it
  at normal volume — no `ALWAYS`, `MUST`, `NEVER`, `Do NOT` or other capitalised emphasis. Name
  kinds of work and documents, not file paths; the exact paths are the body's IN and OUT sets. The
  output file the agent writes may be named by its path relative to a directory the dispatch
  gives (`<session-dir>/…`).
  Name no other agent and restate no main-context rule in it — where that work goes
  instead belongs to the routing tables and `delegation-policy.md`. Keep dispatch instructions
  (store names, inputs to pass) and rationale out.
- The body is the system prompt of the model in the agent's `model` field, which may differ from
  the main context's; write it for that model, in the same plain register.
- An agent that reads or writes inside `.claude/pipeline-state/<session-id>/` receives the
  absolute session-dir path in its dispatch. Without it, STOP — never infer the path from
  the filesystem.
- Agents keep no memory files (a cache an agent syncs, such as a schema cache, is not memory). An
  agent's present-state note is injected into it by the SubagentStart hook, and only the main
  session writes notes (see `.claude/skills/memory-note/SKILL.md`).
- An agent reports state changes and trap candidates in its run report (Risks or a named
  section); the orchestrator turns state into a note fragment. A trap goes into the subject's
  traps doc, or into the skill's or agent's own traps file when it holds wherever that unit is
  installed ([§Unit traps](traps-docs.md#unit-traps)) — written by the orchestrator, or by an agent whose IN
  set names that doc.
- A new agent's routing row belongs in its pack's rule (`packs/<pack>/rules/<pack>.md`,
  `## Routing`), added in the same change as the agent. A project-only agent's row goes in the
  project's `.claude/rules/project-routing.md`. Both are protected: propose the exact row to the
  user, never make the edit unasked.
- An agent's IN set names workspaces by role and reads their paths from `.claude/salvia.json`;
  it never hardcodes a project path.

## Tier calibration

Set by the `model` field. Clauses 1-5 do not change; their expression does.

Body length is a **review trigger, not a content budget**. At the cap, audit for boilerplate
and move catalogs, maps, and mechanical procedures to `references/`. Exceed it only when what
remains is irreducible — and never buy lines back by abbreviating a recognition trigger, a
fallback procedure, an orchestrator-parsed value's definition, or an enumerated scope.

| Axis | opus | sonnet | haiku |
|---|---|---|---|
| Scope | boundary + why the outside is outside; grey areas are the agent's call | boundary + 1-2 edge cases | enumerate permitted paths and commands; anything unlisted is STOP |
| Steps | decompose responsibility, never script a route | 3-6 steps, each naming its adaptation room — or a fixed-order checklist when skipping is the dominant risk | fixed-order checklist |
| `## Output` | the four fields; prose free | the four fields, each claim carrying its command | name every field and require an explicit value for each — an omitted field is a failed run |
| Primary control | suppress overreach | both | prevent skipping |
| Body length | ~80 lines | ~110 lines | ~110 lines; static maps and catalogs move to `references/` |
