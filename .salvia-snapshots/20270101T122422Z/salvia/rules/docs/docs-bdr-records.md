---
paths:
  - "**/bdr/**"
---

# Writing a BDR in <docs>/bdr/

A BDR (Business Decision Record) records one business decision: what the product does, for whom and why — a policy, a scope, a user-facing behaviour, a rule of the service — with the evidence it rests on and the signals that would show it wrong. How the system realizes it is an ADR whose `related` carries `realizes` for it ([docs-adr-records.md](docs-adr-records.md)); the change that carries it out is a CIR ([docs-cir-records.md](docs-cir-records.md)). BDRs exist only in a project whose `docs.records` lists `bdr` ([§Docs key](docs.md#docs-key)).

Write the body in the language `.claude/rules/project-constraints.md` names for decision records, else in English, in the plain register of the existing BDRs. Start every new BDR from `<docs>/bdr/TEMPLATE.md`.

## BDR or ADR

- A BDR decides what the service does and why it is worth doing: who it serves, what a user can and cannot do, a retention or pricing policy, a scope cut, a rule a user would notice.
- An ADR decides how the system does it: structure, boundaries, stores, contracts, tools.
- A decision that is both is two records: the BDR states the business rule, the ADR states the system design and names the BDR with `realizes`. Never put the system design in the BDR or the business rule in the ADR.
- A decision with no business consequence a user, operator or owner would notice is an ADR only.

## Frontmatter

The fields and their rules are those of an ADR ([docs-adr-records.md §Frontmatter](docs-adr-records.md#frontmatter)), with these differences:

- `id` is `BDR-NNNN`, numbered in `<docs>/bdr/` on its own sequence.
- `related` names earlier BDRs with the same kinds, and the PRDs the BDR answers with `addresses` ([docs-adr-records.md §Frontmatter](docs-adr-records.md#frontmatter)); an ADR reaches a BDR, never the reverse.
- `intention` may stay `[]`: a decision not to build, or a policy with no code change, needs no CIR.
- There is no `legacy`.

## Body

Six sections, in this order: `## Context`, `## Decision`, `## Basis`, `## Success signals`, `## Alternatives`, `## Consequences`. `Alternatives` may be omitted only when no alternative was considered.

- **Context** — the user or business problem, who has it, and the baseline observed before the decision.
- **Decision** — the business rule as the service will hold it, in terms a non-engineer can check.
- **Basis** — the evidence: research, interviews, metrics, legal or contractual constraints, each with its source and date. Measurements name how they were taken. This is the decision's evidence; a CIR's Basis holds only the evidence of its change.
- **Success signals** — what observation would confirm the decision and what would call it into question, and when to look.
- **Consequences** — what the decision costs or rules out, and the work it defers.

Never in a BDR body: system design (an ADR), PR numbers, commit hashes, rollout order or verification (a CIR), and its own status. Personal data never enters a BDR (`.claude/rules/salvia/core/personal-data.md`): cite research by its source, never by a participant's details.

## Changing a BDR

As for an ADR ([docs-adr-records.md §Changing an ADR](docs-adr-records.md#changing-an-adr)): proposed is edited freely; accepted is frozen except `intention`, `description` and the status change a `supersedes` makes. A business decision revisited because its Success signals turned is a new BDR that `supersedes` or `amends` it.

## PRODUCT.md

A project that keeps `<docs>/PRODUCT.md` — the synthesis of every business decision in force, read instead of the ledger — maps it in `<docs>/product-map.json`:
`{"sections": {"<id>": {"heading": "## <heading as written>", "bdrs": [N, …]}}, "no_product_impact": {"NNNN": "<reason>"}}`.

- In the change that accepts a BDR, rewrite the sections it changes to the new final state, with no BDR numbers in the prose, and add its number to those sections' `bdrs`. A BDR that changes no standing rule (a one-off scope cut) goes under `no_product_impact` with its reason.
- A BDR that amends or supersedes another also joins every section that maps the older one (`product <BDR-NNNN>` in [§Finding decisions](docs.md#finding-decisions) lists them).
- Without the map, the project keeps no synthesis and this section does not apply.

## Procedure

Commands are `python3 .claude/skills/decision-records/scripts/decision_write.py …`.

1. `new bdr --title "<title>" --slug <kebab-slug>` numbers and scaffolds it as `proposed`. Replace every `{…}` placeholder and delete every `<!-- … -->` comment; write `description` once `Decision` is final.
2. Fill the sections from the decision the user or the product owner made. Ask when the decision itself is unclear; never decide it while writing.
3. Fill `related` from the existing BDRs' titles and `Decision` sections. When the system must change, write the ADR that `realizes` it.
4. On acceptance run `accept BDR-NNNN`; for `supersedes`, `supersede BDR-<old> --by BDR-<new>`.
5. When a change carries it out, create its CIR with this BDR in `decisions`.
6. Update `PRODUCT.md` and its map when the project keeps them ([§PRODUCT.md](#productmd)).
7. Run the check in [docs-adr-records.md §Check](docs-adr-records.md#check); it covers BDRs and the product map.
