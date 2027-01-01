---
paths:
  - "**/adr/**"
---

# Writing an ADR in <docs>/adr/

An ADR records one system decision and nothing else: what was decided about the system's
structure, boundaries, stores, contracts or tools, under which constraints, which alternatives
lost, and what the decision costs. In a project whose `docs.records` lists `bdr`, a business
decision — what the service does, for whom and why — is a BDR in `<docs>/bdr/`
([docs-bdr-records.md](docs-bdr-records.md)), and the ADR that designs the system for it names it
with `realizes`; which record a decision belongs in is [docs-bdr-records.md §BDR or ADR](docs-bdr-records.md#bdr-or-adr). How the decision was carried out — the changes,
their order, the evidence behind them — is a CIR in `<docs>/cir/` ([docs-cir-records.md](docs-cir-records.md)).
ADRs and CIRs form one decision graph through their frontmatter: an agent reading an ADR follows
`intention` to the CIRs that carried it out, and `related` to the decisions it builds on.

Write the body in the language `.claude/rules/project-constraints.md` names for decision records, else in
English, in the plain register of the existing ADRs. Start every new ADR from
`<docs>/adr/TEMPLATE.md`.

## Reading the graph

Frontmatter shows only a record's outgoing edges; a later ADR that amends or supersedes this one
is not visible from it. Ask the graph through the queries in [§Finding decisions](docs.md#finding-decisions).

## Frontmatter

| Field | Value | Rule |
|---|---|---|
| `id` | `ADR-NNNN` | The file's number, zero-padded to 4 digits; the file is `NNNN-<kebab-slug>.md`. Number = the next free number: `new` takes one past the highest any record holds in the working tree, another worktree of the repository, or any local or remote-tracking branch, after fetching origin. Never pick a number by hand. |
| `title` | one sentence | The decision itself, stated as a rule; the body's `#` heading repeats it after `NNNN.` |
| `description` | 1–2 sentences on one line, at most 400 characters | First what the decision decides, then every scope its `Decision` items reach, side clauses included. Never the rules themselves; where it and the body disagree, the body holds. |
| `status` | `proposed` \| `accepted` \| `superseded` \| `deprecated` | `proposed` until the user accepts the decision. `superseded` only when a later ADR's `related` carries `supersedes` for it. |
| `date` | `YYYY-MM-DD` | The day the status last changed. |
| `related` | list of `{ id: ADR-NNNN, kind: <kind> }`, `{ id: BDR-NNNN, kind: realizes }` and `{ id: PRD-NNNN, kind: addresses }` | Edges to earlier decisions and to the PRDs the ADR answers, written on the newer record only. `[]` when none. |
| `intention` | list of `CIR-NNNN` | The CIRs that carried this decision out, oldest first. `[]` until the first one exists. |
| `legacy` | `true`, or absent | Only on an ADR written before this format or imported from another ledger: only its frontmatter is checked, and a missing `description` is a warning. Never on a new ADR. |

`related` kinds:

| kind | Meaning |
|---|---|
| `supersedes` | replaces the target decision whole; the target's `status` becomes `superseded` |
| `amends` | changes part of the target decision |
| `extends` | adds to the target decision without changing it |
| `depends_on` | holds only while the target decision holds |
| `context` | the target is background only |
| `realizes` | the target is a BDR; this ADR designs the system that carries out its business rule. The only kind that targets a BDR |
| `addresses` | the target is a PRD, in a project whose `docs.records` lists `prd`; this ADR answers its requirements, and its `Context` names the requirement ids. The only kind that targets a PRD ([docs-prd-records.md](docs-prd-records.md)) |

## Body

Exactly four sections, in this order: `## Context`, `## Decision`, `## Alternatives`,
`## Consequences`. `Alternatives` may be omitted only when no alternative was considered.

Never in an ADR body — each goes to the CIR named in parentheses:

- PR numbers, commit hashes, rollout order, "first … then …" plans (Scope)
- measurements, counts taken at a point in time, quotes from sources, URLs (Basis)
- how the change was verified (Verification), what is left to do (Follow-ups)
- a change log — the `intention` list is the log
- its own status ("this ADR is accepted", `**Status**:`) — the frontmatter holds it, and the check
  fails on prose that contradicts it

In the body:

- A figure taken from git history names its date boundary and the commit it was counted at, and
  defines any class squash merges blur ("direct push").
- A decision that restores part of something an earlier decision removed states in `Context`, with
  numbers, what it takes back on; a `related` edge alone is not enough.
- A rule with arithmetic (counts, attempt numbering, maxima) lives as one sentence in its contract
  doc (`knowledge-homes.md`); the ADR points there instead of restating it.
- Work the decision defers to a later change is named under `Consequences` and tracked where the
  project tracks follow-ups before the ADR is accepted; dropping it later takes a new ADR.

## Changing an ADR

- **Proposed:** edit freely.
- **Accepted:** the body and every frontmatter field except `intention` and `description` are
  frozen. Append a CIR id to the end of `intention` when a new change carries the decision out;
  never reorder or remove one. Correct `description` when it misses a scope the body reaches;
  never change the decision through it.
- **A different decision:** write a new ADR whose `related` names the old one (`supersedes`,
  `amends` or `extends`). For `supersedes`, set the old ADR's `status` to `superseded` and its
  `date` to that day — the only edit an accepted ADR takes besides `intention` and `description`.

## ARCHITECTURE.md

A project that keeps `<docs>/ARCHITECTURE.md` — the synthesis of every decision in force, read
instead of the ledger — maps it in `<docs>/architecture-map.json`:
`{"sections": {"<id>": {"heading": "## <heading as written>", "adrs": [N, …]}}, "no_architecture_impact": {"NNNN": "<reason>"}}`.

- In the change that accepts an ADR, rewrite the sections it changes to the new final state, with
  no ADR numbers in the prose, and add its number to those sections' `adrs`. An ADR that shapes no
  structure goes under `no_architecture_impact` with its reason.
- An ADR that amends or supersedes another also joins every section that maps the older one
  (`architecture <ADR-NNNN>` in [§Finding decisions](docs.md#finding-decisions) lists them).
- Without the map, the project keeps no synthesis and this section does not apply.

## Procedure

Commands are `python3 .claude/skills/decision-records/scripts/decision_write.py …`; each edits
only what a hand edit would, and the check holds a hand edit to the same conditions.

1. `new adr --title "<title>" --slug <kebab-slug>` numbers the file (the next free number) and
   scaffolds it from `TEMPLATE.md` as `proposed`, dated in `docs.timezone`. Replace every
   remaining `{…}` placeholder and delete every `<!-- … -->` comment; write `description` once the
   `Decision` section is final.
2. Fill the four sections from the decision the user made. Ask the user when the decision itself
   is unclear; never decide it while writing.
3. Fill `related` by reading the existing ADRs' titles and `Decision` sections.
4. On the user's acceptance run `accept ADR-NNNN`. When the ADR rides in the change that carries it
   out, accept it after that change's review has passed, not when the change opens: the accepted
   body is frozen, so a finding on its wording would need a new record. `accept` refuses while the
   body still states a status or puts acceptance in the future. For `supersedes`, run `supersede ADR-<old> --by ADR-<new>`:
   it writes the edge and sets the old ADR's `status` and `date`. Other kinds are written by hand.
5. When the change that carries the decision out is written up, create its CIR (`<docs>/cir/`) and
   append its id to `intention`.
6. Update `ARCHITECTURE.md` and its map when the project keeps them ([§ARCHITECTURE.md](#architecturemd)).
7. Regenerate the index and run the check below. Just before merge, run it with `--remote`: it
   fetches origin and fails when another worktree or branch uses one of this tree's numbers for a
   different record. Move the record not yet merged with `renumber <ID>`, which rewrites every
   reference to it under `<docs>`, and update by hand each file outside `<docs>` it lists.

## Check

`python3 .claude/skills/decision-records/scripts/decision_graph.py` — 0 errors before the work is done.
It checks ids and numbering, every edge's target and kind, each PRD's status rules ([docs-prd-records.md §Status](docs-prd-records.md#status)), that ADR `intention` and CIR `decisions`
agree, each record's sections, that no template placeholder or comment is left, that no body
contradicts its status, the architecture map when it exists, and that
`<docs>/decision-graph.md` is current — regenerate it with the same command and `--write`. The docs
pack's Stop gate refuses to end a run that leaves it failing. It warns on an ADR `proposed` for more
than 90 days: confirm with the user that it is still undecided, or accept it.
