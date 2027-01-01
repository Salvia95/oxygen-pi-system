---
paths:
  - "**/cir/**"
---

# Writing a CIR in <docs>/cir/

A CIR (Change Intent Record) records why and how one change carried out one or more decisions:
the problem it met, what it changed and left alone, the evidence it rested on, how it was
verified, and what it left open. The decision itself lives in the ADR (`<docs>/adr/`,
[docs-adr-records.md](docs-adr-records.md)) or, in a project whose `docs.records` lists `bdr`, the BDR
(`<docs>/bdr/`, [docs-bdr-records.md](docs-bdr-records.md)); a CIR points at it and never restates it.
Together they form the decision graph: ADR and BDR `intention` → CIR, CIR `decisions` → ADR or
BDR, CIR `requirements` → the PRDs it meets ([docs-prd-records.md](docs-prd-records.md)), CIR `follows` → the CIR it continues.

Write the body in the language `.claude/rules/project-constraints.md` names for decision records, else in
English, in the plain register of the existing CIRs. Start every new CIR from
`<docs>/cir/TEMPLATE.md`.

## Reading the graph

Frontmatter shows only a record's outgoing edges; a later ADR that amends or supersedes this one
is not visible from it. Ask the graph through the queries in [§Finding decisions](docs.md#finding-decisions).

## Frontmatter

| Field | Value | Rule |
|---|---|---|
| `id` | `CIR-NNNN` | The file's number, zero-padded to 4 digits; the file is `NNNN-<kebab-slug>.md`. Number = the next free number: `new` takes one past the highest any record holds in the working tree, another worktree of the repository, or any local or remote-tracking branch, after fetching origin. Never pick a number by hand. |
| `title` | one sentence | What the change does; the body's `#` heading repeats it after `NNNN.` |
| `date` | `YYYY-MM-DD` | The day the status last changed. |
| `status` | `planned` \| `in_progress` \| `done` \| `abandoned` | `done` once the change is merged; `abandoned` keeps the record of a change that was dropped, with the reason under Follow-ups. |
| `decisions` | list of `ADR-NNNN` and `BDR-NNNN` | The decisions this change carries out. Every listed record has this CIR in its `intention`, and only those. Never empty unless `requirements` is not: a change that carries out no decision and meets no PRD needs no CIR. |
| `requirements` | list of `PRD-NNNN` | Only where `docs.records` lists `prd`: the PRDs this change meets directly. `[]` or absent when none. A change that meets a PRD only through a decision that addresses it lists the decision alone. |
| `follows` | `CIR-NNNN` or `null` | The CIR this change continues (the next batch of the same rollout, a fix to its result). |
| `changes` | list of `PR#N` or commit hashes | What was merged for this change. `[]` while `planned`. |

## Body

Five sections, in this order: `## Intent`, `## Scope`, `## Basis`, `## Verification`,
`## Follow-ups`.

- **Intent** — the problem and the baseline observed before the change, which part of each
  decision in `decisions` this change carries out, and the requirement ids (`FR-n`) of each PRD it meets.
- **Scope** — what changed, and what was deliberately left unchanged and why.
- **Basis** — sources (title and location) and measurements (the command and its result) the
  change rests on, and for an ADR the decision's too: when several CIRs carry out one ADR, its
  sources sit in the first CIR; later ones cite it by id. A BDR holds its own evidence; cite it
  by id, never copy it.
- **Verification** — each check as the command run and its result, including deliberate-breakage
  tests. Never a result that no command in the change produced.
- **Follow-ups** — open and deferred work, each with its reason; `없음` when there is none.

Never in a CIR: the decision's rule restated as a rule (cite the ADR or BDR id instead), a secret
value (`.claude/rules/salvia/core/secret-handling.md`), or personal data
(`.claude/rules/salvia/core/personal-data.md`).

## Changing a CIR

- While `planned` or `in_progress`, edit freely.
- Once `done` or `abandoned`, the record is closed: add a later change as a new CIR with
  `follows` pointing at it, and correct a factual error only, noting the correction under
  Follow-ups.

## Procedure

1. Run `python3 .claude/skills/decision-records/scripts/decision_write.py new cir --title "<title>" --slug <kebab-slug> --decisions ADR-NNNN[,BDR-NNNN,…]`:
   it numbers the file, scaffolds it from `TEMPLATE.md` as `planned`, and appends the new id to
   the `intention` of every record in `decisions`. Add `--requirements PRD-NNNN[,…]` for the PRDs
   the change meets directly. Replace every remaining `{…}` placeholder and
   delete every `<!-- … -->` comment; the comments hold the template's guidance and a short
   example of each section.
2. Set `status` as the work stands (`in_progress` once it starts).
3. Fill the five sections from the change's own record: its PRs, commits, test output.
4. When the change merges, set `status: done`, `date`, `changes`.
5. Regenerate the index and run the check below.

## Check

`python3 .claude/skills/decision-records/scripts/decision_graph.py` — 0 errors before the work is done.
It checks ids and numbering, every edge's target and kind, that ADR `intention` and CIR `decisions`
agree, each record's sections, that no template placeholder or comment is left, and that
`<docs>/decision-graph.md` is current — regenerate it with the same command and `--write`. The docs
pack's Stop gate refuses to end a run that leaves it failing.
