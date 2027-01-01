---
paths:
  - "**/OVERVIEW.md"
---

# Writing <docs>/OVERVIEW.md

`<docs>/OVERVIEW.md` is the system's identity: why it exists, for whom, what it does for them, what it does not do, and where it runs. It is the one home of these facts (`knowledge-homes.md`); `CLAUDE.md`, the root `README.md`, PRDs and decision records cite it and never restate it. It is not a decision record: no number, no frontmatter, no graph edge.

Write the body in the language `.claude/rules/project-constraints.md` names for decision records, else in English. Start it with `python3 .claude/skills/decision-records/scripts/decision_write.py new overview --title "<project name>"`, or from the copy `--docs-init` made; the user approves the text.

## Sections

`# <project name>`, then these six sections in this order:

| Section | Holds |
|---|---|
| `## Purpose` | why the system exists: the problem it solves and who has it, in one paragraph |
| `## Users` | who uses it, and in which situations |
| `## Role` | what it does for them, at the level that holds while features change — not a feature list |
| `## Boundaries` | what it does not do, and what does it instead when something does |
| `## Environment` | where it runs, and the fixed constraints that make it what it is (deployment form, network, platform) |
| `## Change log` | one entry per edit, below |

Never here: current features and service rules (`PRODUCT.md`, BDRs), structure and components (`ARCHITECTURE.md`, ADRs), one piece of work's requirement (a PRD), progress, schedules, versions, figures, PR numbers, personal data (`.claude/rules/salvia/core/personal-data.md`). A value that changes with the work does not belong in a document that should almost never change.

## Change log

One line per edit, oldest first:

- `- YYYY-MM-DD created` — the first entry, and the only `created`. An optional `— <note>` may follow.
- `- YYYY-MM-DD changed <sections> — <reason> (<record ids>)` — the edit changes what one or more sections mean. The ids name the accepted ADR or BDR that decided the change (a BDR where `docs.records` lists `bdr`), and the CIR that carries it out when there is one.
- `- YYYY-MM-DD corrected <sections> — <reason>` — wording, a typo or a fact fixed without changing the meaning. Record ids are optional.

`<sections>` are section names from the table, comma-separated; the kind words stay in English whatever the body's language.

- Append only. Never edit, reorder or delete an entry; a later `corrected` entry fixes an earlier one.
- Every change outside `## Change log` adds at least one entry in the same change. Adding an entry alone needs none.
- A `changed` edit waits until its decision is accepted, and is made in the change that carries that decision out.

## Editing

- The file is protected: edit it only with the user's explicit approval (`.claude/rules/salvia/core/salvia-system.md` §Protected files).
- Work that falls outside the Purpose, Users or Boundaries first changes the overview through a decision record (`knowledge-homes.md` §Decisions bind).
- When the edit changes what the root `README.md` or `CLAUDE.md` summarizes, update their summary in the same change.

## Check

`python3 .claude/skills/decision-records/scripts/decision_graph.py`, and the docs pack's Stop gate when `<docs>/OVERVIEW.md` changed:

- Always: the title and the six sections in order, no template placeholder or comment, each change-log line in the format above, `created` first and only once, dates never going down, every record id existing, a `changed` entry naming an ADR or BDR that is not `proposed`.
- Against the merge base with `origin/<default_branch>` (else `HEAD`): the base's entries still first, unchanged and in order; a change outside `## Change log` adds at least one entry. Without git history there is no base and this part does not run.
- A missing file is a warning, not an error.
