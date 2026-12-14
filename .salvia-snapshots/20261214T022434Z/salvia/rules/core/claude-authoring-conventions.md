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
---

# Skill/Agent/Hook Authoring Conventions

The following rules apply when creating or modifying files in:
- `.claude/agents/**/*.md`, `.claude/skills/*/SKILL.md`, `.claude/hooks/**/*`, `.claude/rules/**/*.md`
- their salvia-agent-system sources: `packs/<pack>/{agents,skills,hooks,rules}/**`

## Language Policy
- Pack files and generated files are always English. A project-owned file follows the authoring-language policy in `.claude/rules/salvia-policy.md` when that file sets one
- Otherwise ALL file contents MUST be written in English (frontmatter + body + comments)
- NEVER mix languages within one file
- Korean is reserved for: user-facing chat responses, the `User Memo` section below, memory notes and fragments, technical blog drafts
- Use Korean technical proper nouns only when they are part of the codebase (e.g., domain entities named in Korean)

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
- Strip ADR and BDR numbers, phase/wave tags (`W1+`), and history (`pg_dump lineage`, `Supabase-era`, `no longer …`) — UNLESS the citation itself is the action (e.g. "propose a new ADR before deviating")
- Name the current entity or path, not its origin: `db/migrations/`, not `db/migrations/ (pg_dump baseline)`
- Rationale, decision context, and migration history belong in the project's decision records (ADRs, BDRs) and reference docs (`knowledge-homes.md`) — point there only when the agent must act on it

## Pattern, Not Mechanism
- Express an implementation rule as the pattern, not the framework mechanic that implements it — "queries run in a read-only transaction", not "add `@Transactional(readOnly = true)`". The annotation / API call / config key is baseline knowledge
- Name the boundary, layer, or ownership; leave the exact wiring to an on-demand `*-patterns` skill or a `references/` example
- This applies to always-injected principle skills; a dedicated `*-patterns` catalog is where concrete code legitimately lives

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
- Shared references across multiple parents are NOT allowed — promote shared content to a doc (project `doc/`, or a pack rule when every consumer ships in that pack) and link from each core file
- A file in one pack never cites a file in another pack, except `core`, which every pack requires. Cross-pack wiring goes through a routing row in the consumer pack's rule, which a project without that pack simply never reads

## Section References
- A unit is what sync links into a project as one piece: one skill directory, one agent directory, or one pack's `rules/` directory
- Inside one unit (a skill's `SKILL.md` and its `references/`, a rule and a sibling rule, the same file), cite a section as a markdown link: `[§Heading](references/topic.md#heading)`, or `[§Heading](#heading)` for the same file. A relative link never leaves its unit
- Across units, cite the project-side path as text, followed by the heading: `.claude/skills/<name>/SKILL.md §Heading`, `quality-gates.md §Severity handling`, `view-contract §Check` — with the path or name in code ticks. A bare `§Heading` names a heading of the same file; a section of another file always names that file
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

## Project Facts Stay Out of Packs
A pack is shared by every project that installs it. Never write a project's names, paths, hosts, table names, ADR or BDR numbers, or commands into a pack file.
- Workspace paths, stacks, and gate commands come from `.claude/salvia.json` (`salvia-system.md`); a pack file names the workspace by its stack keys ("a workspace whose `language` is `typescript`", "the workspace's implementer in `salvia-agents.md`") and tells the agent to read the path there
- Project constraints (data flow, write ownership, protected files) live in the project's own `.claude/rules/project-constraints.md`; a pack file cites that path, never a copy of its content
- A pack rule may hold a default the project overrides — say "unless `project-constraints.md` states otherwise"

## Structural Rules
- Skill frontmatter: `name` (equals the directory name), `description`. Agent frontmatter: `name`, `description`, `tools` (least-privilege allowlist), `model`; `skills`, `color` only when used
- Description: about three lines of routing signal in plain sentences, in the third person — first what the skill does, then when to use it: the situations and the words a user would say. Encourage use plainly where the skill should be picked up (`Use it whenever …`); write no capitalised emphasis (`ALWAYS`, `MUST`, `NEVER`, `Do NOT`) and no directory paths (an output path relative to a dispatched directory, `<session-dir>/…`, may stay). Add a sentence on what it does not cover only where a neighbouring skill is easily mistaken for it. Name no agent and no other skill in it. A user command's description says what it does; its `disable-model-invocation: true` keeps the model from running it. An agent description follows `subagent-contract.md`
- Body sections: set by the skill's kind (Skill Kind above); an agent body follows `subagent-contract.md`. There is no fixed section set

## Output Language Override
- The skill/agent itself may instruct Claude to respond in Korean at runtime
- Add: `Respond in Korean unless the user message is in English.` as the FINAL line of the body
- This keeps the matrix language English while preserving Korean output

---

# User Memo (Claude Should ignore this section)

이 룰의 의도:
- code-switching으로 인한 instruction following 약화 방지
- 토큰 효율 (한국어 대비 영어가 ~50% 절약)
- 재사용성 (영어 base는 커뮤니티 skill과 호환)