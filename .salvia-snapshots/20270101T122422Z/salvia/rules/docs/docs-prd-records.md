---
paths:
  - "**/prd/**"
---

# Writing a PRD in <docs>/prd/

A PRD (Product Requirements Document) records the starting point of a piece of work: the problem, who has it, the business and technical goals, the requirements that meet them and how the result is accepted. It is not a decision. The decisions it calls for are BDRs ([docs-bdr-records.md](docs-bdr-records.md)) and ADRs ([docs-adr-records.md](docs-adr-records.md)) that name it with `addresses`; the changes that meet it are CIRs ([docs-cir-records.md](docs-cir-records.md)) that list it in `requirements`. PRDs exist only in a project whose `docs.records` lists `prd` ([§Docs key](docs.md#docs-key)).

Write the body in the language `.claude/rules/project-constraints.md` names for decision records, else in English, in the plain register of the existing PRDs. Start every new PRD from `<docs>/prd/TEMPLATE.md`.

## PRD or decision

- A PRD states what must be true when the work is done and how that is checked: goals, non-goals, stories, requirements, acceptance criteria.
- A choice between options found while writing it is a decision: the business rule goes to a BDR, the system design to an ADR, and that record names the PRD with `addresses`. Never record the choice in the PRD.
- Schedule, rollout order, PR numbers, commits and verification results go to the CIR.
- Personal data never enters a PRD (`.claude/rules/salvia/core/personal-data.md`): cite research by its source, never by a participant's details.

## Frontmatter

| Field | Value | Rule |
|---|---|---|
| `id` | `PRD-NNNN` | Numbered in `<docs>/prd/` on its own sequence, as an ADR is ([docs-adr-records.md §Frontmatter](docs-adr-records.md#frontmatter)) |
| `title` | one sentence | The requirement itself; the body's `#` heading repeats it after `NNNN.` |
| `description` | 1–2 sentences on one line, at most 400 characters | First what the work must achieve, then every scope its requirements reach |
| `status` | `draft` \| `approved` \| `delivered` \| `dropped` \| `superseded` | Moves only as [§Status](#status) says |
| `date` | `YYYY-MM-DD` | The day the status last changed |
| `related` | list of `{ id: PRD-NNNN, kind: <kind> }` | Edges to earlier PRDs only: `supersedes`, `amends`, `extends`, `depends_on`, `context`. `[]` when none |
| `reason` | one sentence | Only on a `dropped` PRD: why the work stopped |

A PRD carries no list of the records that answer it. The decisions name it with `addresses` and the CIRs with `requirements`; `show PRD-NNNN` ([§Finding decisions](docs.md#finding-decisions)) reads those edges back.

## Body

Nine sections, in this order, none omitted: `## Context`, `## Goals`, `## Non-goals`, `## Users and stories`, `## Requirements`, `## Acceptance criteria`, `## Success metrics`, `## Dependencies and risks`, `## Open questions`. A section with nothing to say holds the word for "none" in the records language.

- **Context** — the problem, who has it, and the baseline observed before the work.
- **Goals** — `### Business goals` (what the service and its users gain) and `### Technical goals` (the properties the system must have), both present.
- **Requirements** — one item per requirement: `- **FR-n** (Must|Should|Could) <requirement>`, `NFR-n` for a non-functional one. An id is unique in the PRD and never reused.
- **Acceptance criteria** — observable conditions, each citing the requirement ids it proves.
- **Open questions** — what is still undecided; the single item meaning "none" (`- 없음`, `- none`) once settled.

A decision that answers a requirement names its id (`FR-2`) in its `Context`; a CIR names the ids it meets in its `Intent`.

## Status

| Move | When | Command |
|---|---|---|
| → `draft` | the PRD is created | `new prd` |
| `draft` → `approved` | `Open questions` is the single "none" item and the user approved the PRD. An agent's report is not an approval | `approve PRD-NNNN` |
| `approved` → `delivered` | a `done` CIR reaches the PRD, directly or through a decision that addresses it, and the user confirmed the acceptance criteria are met | `deliver PRD-NNNN` |
| `draft` or `approved` → `dropped` | the user stopped the work | `drop PRD-NNNN --reason "<why>"` |
| any → `superseded` | a newer PRD's `related` carries `supersedes` for it | `supersede PRD-<old> --by PRD-<new>` |

## Changing a PRD

- **Draft:** edit freely.
- **Approved:** add items to `Requirements` and `Acceptance criteria`, and correct `description`. Never reword, reprioritize or remove an existing requirement item; every other change is a new PRD that `amends` or `supersedes` it.
- **Delivered, dropped, superseded:** closed. Correct a factual error only.

## Procedure

Commands are `python3 .claude/skills/decision-records/scripts/decision_write.py …`.

1. `new prd --title "<title>" --slug <kebab-slug>` numbers and scaffolds it as `draft`. Replace every `{…}` placeholder and delete every `<!-- … -->` comment; write `description` once `Requirements` is final.
2. Fill the sections from what the user asked for. Ask the user what only they can answer — intent, priority, acceptance — and keep each open point under `Open questions` until they settle it.
3. Fill `related` from the existing PRDs' titles and `Requirements`.
4. On the user's approval run `approve PRD-NNNN`.
5. Write each decision the work needs as a BDR or ADR with `addresses`, and each change as a CIR whose `requirements` lists the PRD when it meets requirements directly (`new cir --requirements PRD-NNNN`).
6. When the user confirms the acceptance criteria, run `deliver PRD-NNNN`.
7. Run the check in [docs-adr-records.md §Check](docs-adr-records.md#check); it covers PRDs.
