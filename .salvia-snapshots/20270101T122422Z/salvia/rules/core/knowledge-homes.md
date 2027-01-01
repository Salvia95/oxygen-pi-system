# Where Knowledge Lives

Each kind of knowledge has one home. Write it there; anywhere else it is a duplicate that drifts. Paths below are the defaults: `docs/` is the project's documentation root, which `docs.root` in `.claude/salvia.json` may move (`doc/` in older projects), and `project-constraints.md` may name other homes.

| Kind | Home | Not here |
|------|------|----------|
| Binding procedure, standing user preferences | `CLAUDE.md`, `.claude/rules/**`, skills | the rationale of a decision |
| What the system is — its purpose, users, role, boundaries and operating environment | `docs/OVERVIEW.md`, every edit logged in its change log | current features and rules (`docs/PRODUCT.md`, BDRs), structure (`docs/ARCHITECTURE.md`, ADRs), one piece of work's requirement (a PRD), progress, versions, figures |
| The requirement a piece of work meets — its problem, goals, requirements and acceptance criteria | `docs/prd/*` when `docs.records` lists `prd`; else where `project-constraints.md` names | a choice among options (an ADR or BDR), schedule and rollout (a CIR) |
| A system decision and why | `docs/adr/*`, synthesized in `docs/ARCHITECTURE.md` when the project keeps one | procedure, a business rule |
| A business decision and why — what the service does, for whom, under which policy | `docs/bdr/*` when `docs.records` lists `bdr`, synthesized in `docs/PRODUCT.md` when the project keeps one; else `docs/adr/*` | procedure, system design |
| How a part works, contracts | `docs/schema/*`, workspace `docs/` — updated in the same change that adds or changes a feature, a contract or an operator-visible behavior | the rationale — point to the ADR or BDR |
| Local mechanics | code comments, plus a one-line pointer to the doc that holds the rule | policy, the reason behind a value, task ids |
| Traps and recipes the code cannot show | the subject domain's traps doc — workspace `docs/traps/`, else `docs/reference/traps/`; a trap of a skill or agent that holds wherever it is installed, the unit's `references/<unit>-traps.md`; one that holds only in this project, the unit's `references/project-traps.md`; format, index and the split in `traps-docs.md` | who found it, when, in which task |
| What is true right now that code and docs cannot show, and ends on a condition it names | the memory note — `.claude/memory/notes/<scope>.md`, at most 1000 characters, injected at start (`.claude/skills/memory-note/SKILL.md`) | decisions, traps, finished work, standing preferences, facts about the machine or runtime |

## Decisions bind

- An accepted ADR or BDR binds every plan and change in its scope. A plan that conflicts with one proposes a new record of the same type (superseding or amending it) before implementation starts — never deviate silently, and never rewrite the accepted record's decision in place.
- A change that reverses or extends a decision without a decision record is a gap: name it in the plan or the report.
- An approved PRD binds the work that carries it out: a change that meets one of its requirements differently, or drops one, is a new PRD that amends or supersedes it, never an edit of the approved requirement.
- The system overview bounds every PRD and decision record: work outside its purpose, users or boundaries first changes the overview through a decision record, and the edit is logged in its change log.

## Reading order

Before acting in an area, read in this order: rules → the system overview (`docs/OVERVIEW.md`) → the PRD the work carries out, when there is one → the area's ADRs and BDRs → its contract and workspace docs, traps included → code. The memory note is background already in context, a hint to verify rather than a step in that order. A rule or trap you find only in a comment or in a note is a doc gap: move it to its home.
