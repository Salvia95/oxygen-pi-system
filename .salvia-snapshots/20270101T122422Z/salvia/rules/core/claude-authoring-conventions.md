---
paths:
  - ".claude/agents/**/*.md"
  - ".claude/skills/**/*.md"
  - ".claude/hooks/**"
  - ".claude/rules/**/*.md"
  - "packs/*/agents/**"
  - "packs/*/skills/**"
  - "packs/*/hooks/**"
  - "packs/*/rules/**"
  - "packs/*/providers/*/skills/**"
  - "packs/*/providers/*/hooks/**"
  - "packs/*/providers/*/rules/**"
  - "packs/domain/*/skills/**"
  - "packs/domain/*/hooks/**"
  - "packs/domain/*/rules/**"
  - "packs/domain/*/frameworks/*/skills/**"
  - "packs/domain/*/frameworks/*/hooks/**"
  - "packs/domain/*/frameworks/*/rules/**"
  - "packs/lang/*/skills/**"
  - "packs/lang/*/hooks/**"
  - "packs/lang/*/rules/**"
---

# Skill/Agent/Hook Authoring Conventions

The following rules apply when creating or modifying files in:
- `.claude/agents/**/*.md`, `.claude/skills/*/SKILL.md`, `.claude/hooks/**/*`, `.claude/rules/**/*.md`
- their salvia-agent-system sources: `<pack dir>/{agents,skills,hooks,rules}/**`, where `<pack dir>` is the pack's directory ([§Pack rule shape](salvia-system.md#pack-rule-shape))

## Language Policy
- Pack files and generated files are always English. A project-owned file follows the authoring-language policy in `.claude/rules/salvia-policy.md` when that file sets one
- Otherwise ALL file contents MUST be written in English (frontmatter + body + comments)
- NEVER mix languages within one file
- The language of user-facing answers ([§Language](working-preferences.md#language)) is for those answers, the `User Memo` section below, and memory notes and fragments; no skill or agent body sets a response language
- A proper noun in another language stays as written when it is part of the codebase (a domain entity named in that language)

## Prompt Leanness
- Skill body: the kind's length cap in Skill Kind below, imperative tone
- Agent system prompt: the tier cap in `subagent-contract.md` (a review trigger, not a budget)
- Use `## When to use` / `## When NOT to use` sections instead of long explanations
- At most 1-2 concrete examples — except in a catalog skill, which exists to hold them
- Avoid hedging language ("you might want to consider..."); use direct imperative ("Do X. Never Y.")
- No filler — every line must change Claude's behavior

## Baseline Knowledge Exclusion
- NEVER restate language idioms, framework basics, universal principles, or tool tutorials — the model already has them
- NEVER add motivational closers (`**Remember**: tests are code too`)
- Write only project-specific content: deliberate stack choices, hard constraints, named entities, decision triggers
- Heuristic: if the line would be equally true in any other codebase, delete it
- In a pack, "any other codebase" means any codebase outside the pack's premises and this system: keep a line that holds only on the pack's stack or only under this system's contracts (`salvia.json`, pack rules, the subagent contract); delete a line that would hold on any stack under any agent system

## Rule, Not Rationale
- State the rule and the required behavior — never the decision record that justified it. An agent/skill obeys the rule; it does not need the "why"
- Strip PRD, ADR and BDR numbers, phase/wave tags (`W1+`), and history (`pg_dump lineage`, `Supabase-era`, `no longer …`) — UNLESS the citation itself is the action (e.g. "propose a new ADR before deviating")
- Name the current entity or path, not its origin: `db/migrations/`, not `db/migrations/ (pg_dump baseline)`
- Rationale, decision context, and migration history belong in the project's decision records (ADRs, BDRs) and reference docs (`knowledge-homes.md`) — point there only when the agent must act on it

## Pattern, Not Mechanism
- Express an implementation rule as the pattern, not the framework mechanic that implements it — "queries run in a read-only transaction", not "add `@Transactional(readOnly = true)`". The annotation / API call / config key is baseline knowledge
- Name the boundary, layer, or ownership; leave the exact wiring to an on-demand `*-patterns` skill or a `references/` example
- This applies to always-injected principle skills; a dedicated `*-patterns` catalog is where concrete code legitimately lives

## Scripts That Change State
- A script that overwrites, replaces or deletes because a read found nothing tells a failed read from an empty one: the read answers present, absent or error explicitly, and an error, a timeout or output it cannot parse stops the script before the change
- The rollback a script prints follows from what its read observed, never from a default
- The script's tests include a read that fails, and assert that nothing changed

## Core + Lazy-Loading
- When content exceeds the leanness cap, split into a core file + `references/` — do not stretch the core to fit
- Core file holds non-negotiable rules, decision triggers, 1–2 minimal examples, and a references table at the bottom
- Detailed patterns and command catalogs live in `references/<topic>.md`, read only when the active task needs them
- `references/*.md` carries no frontmatter and is not skill-matched; the core file decides when to read it

## References Directory Layout
- Skill references: `.claude/skills/<skill-name>/references/<topic>.md`
- Agent references: `.claude/agents/<agent-name>/references/<topic>.md` (sibling to `<agent-name>.md`, or under `<agent-name>/<agent-name>.md` — pick one per agent)
- File names use kebab-case; one cohesive topic per file; never bundle unrelated topics
- `references/<unit>-traps.md` is reserved for the unit's traps ([§Unit traps](traps-docs.md#unit-traps)); the core file links it and names when to read it
- Shared references across multiple parents are NOT allowed — promote shared content to a doc (the project's documentation root, or a pack rule when every consumer ships in that pack) and link from each core file
- A file in a pack cites by path only its own pack, `core`, and the packs in its `requires` closure. It names a skill or agent of any other pack only in a `## Routing` or `## Gates` row of its pack rule; a row whose agent is not installed does not apply

## Section References
- A unit is what sync links into a project as one piece: one skill directory, one agent directory, or one pack's `rules/` directory
- Inside one unit (a skill's `SKILL.md` and its `references/`, a rule and a sibling rule, the same file), cite a section as a markdown link: `[§Heading](references/topic.md#heading)`, or `[§Heading](#heading)` for the same file. A relative link never leaves its unit
- Across units, cite the project-side path as text, followed by the heading: `.claude/skills/<name>/SKILL.md §Heading`, `quality-gates.md §Severity handling`, `memory-note §Steps` — with the path or name in code ticks. A bare `§Heading` names a heading of the same file; a section of another file always names that file
- A `§` reference begins with the heading's text, a prefix of it, or a numbered step's number (`§3-B`). A heading that is cited is short plain text, without code ticks
- A role template (`roles/*.md`) and a single-file agent are no unit: they cite every section as text
- `salvia_check.py` resolves every link and every `§` reference to a file and heading, and fails on one that names none

## Skill Kind
Decide the kind before writing; it fixes the body shape and the length cap. A draft that grows a scope, a `tools:` list, or a DONE/STOP condition is an agent, not a skill.

| Kind | Holds | Body shape | Length |
|---|---|---|---|
| principle | non-negotiable rules, or an artifact's schema | rule groups only, no steps; close with `## Reference (on demand only)` naming the catalog when a concrete *how* exists | ≤60 lines |
| catalog | concrete examples, wiring, code | working examples under topic headings | ≤300 lines |
| procedure | an ordered method with commands | `## When to use` / `## When NOT to use`, `## Steps` (or `## Instructions`), then a closing section | ≤300 lines |

- Close a procedure by its result: a report-producing skill ends with `## Output` (the report template, file path, or verdict a caller parses); a world-mutating one closes on its guardrails (`## Constraints`). Never add an empty `## Output` to a skill whose result is world state.
- A user command is a procedure delivered by slash: its frontmatter sets `disable-model-invocation: true`, so only the user's `/<name>` runs it, and its body ends with the report template it prints.

## Skill Delivery Path
Choose the path when creating the skill and wire every consumer in the same change — an unwired skill is unreachable, silently.

| Path | How it arrives | Rule |
|---|---|---|
| Frontmatter-bound | listed in an agent's `skills:`, injected on every run | Costs context every invocation. Only for what the agent must internalize each time. |
| Path-read | an agent reads it because its body cites it | Every consumer cites `.claude/skills/<name>/SKILL.md` (the project-side link path), never a bare name or a `packs/…` path — agents have no `Skill` tool. |
| Slash | the user types `/<name>` | No `.claude/commands/` file — a skill is already slash-invocable. |

## Where a Rule Lives
- One rule has one home. Every other place cites the home or says nothing; a file that always loads with the home (a skill injected into the same agent) says nothing
- When copies of a rule in several units move to one home, the home keeps every condition any copy stated — a qualifier such as `verbatim`, a target, a scope. Compare each copy with the home before deleting it; a condition the home drops is a change of the rule, stated as one
- The home is the file whose subject — its title and opening line — covers the rule, in the lowest pack that everything the rule binds has installed: every agent in every project → `core`; one pack's artifacts → that pack; one capability's roles → that capability; one tool's usage → its provider
- A pack never states what a pack outside its `requires` closure owns, and two packs that do not require each other (two domains, a domain and a language, two providers) never rely on each other. What an upper pack adds reaches a lower one only through a place the lower one defines ([§Pack rule shape](salvia-system.md#pack-rule-shape)); when no such place exists, make it first
- A rule a hook enforces states the family of acts; the hook holds the command forms and its message names the rule file. No ban lives in a hook alone
- Three kinds never mix: a system contract, true in every project, lives in a pack; the owner's standing preference lives in `working-preferences.md`, and no other file restates or assumes it; a project's fact lives in that project's `project-constraints.md`
- A value a project can set — the documentation root, the default branch, a gate command — is read from `.claude/salvia.json`, never written as a literal: `<docs>/…`, not `doc/…`
- `salvia_check.py` fails on a new instance of what a text check can see: one sentence in two units, a name outside the closure, a literal documentation root

## Project Facts Stay Out of Packs
A pack is shared by every project that installs it. Never write a project's names, paths, hosts, table names, PRD, ADR or BDR numbers, or commands into a pack file.
- Workspace paths, stacks, and gate commands come from `.claude/salvia.json` (`salvia-system.md`); a pack file names the workspace by its stack keys ("a workspace whose `language` is `typescript`", "the workspace's implementer in `salvia-agents.md`") and tells the agent to read the path there
- Project constraints (data flow, write ownership, protected files) live in the project's own `.claude/rules/project-constraints.md`; a pack file cites that path, never a copy of its content
- A pack rule may hold a default the project overrides — say "unless `project-constraints.md` states otherwise"

## Structural Rules
- Skill frontmatter: `name` (equals the directory name), `description`. Agent frontmatter: `name`, `description`, `tools` (least-privilege allowlist), `model`; `skills`, `color` only when used
- Description: about three lines of routing signal in plain sentences, in the third person — first what the skill does, then when to use it: the situations and the words a user would say. Encourage use plainly where the skill should be picked up (`Use it whenever …`); write no capitalised emphasis (`ALWAYS`, `MUST`, `NEVER`, `Do NOT`) and no directory paths (an output path relative to a dispatched directory, `<session-dir>/…`, may stay). Add a sentence on what it does not cover only where a neighbouring skill is easily mistaken for it. Name no agent and no other skill in it. A user command's description says what it does; its `disable-model-invocation: true` keeps the model from running it. An agent description follows `subagent-contract.md`
- Body sections: set by the skill's kind (Skill Kind above); an agent body follows `subagent-contract.md`. There is no fixed section set

---

# User Memo (Claude Should ignore this section)

이 룰의 의도:
- code-switching으로 인한 instruction following 약화 방지
- 토큰 효율 (한국어 대비 영어가 ~50% 절약)
- 재사용성 (영어 base는 커뮤니티 skill과 호환)