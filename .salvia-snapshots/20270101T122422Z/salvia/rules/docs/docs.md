# Docs Pack

Narrative docs go to `doc-updater`. The requirements a piece of work starts from are recorded as PRDs where the project enables them, system decisions as ADRs, business decisions as BDRs where the project enables them, and the changes that carry them out as CIRs, joined into one decision graph by their frontmatter. What the system is for, whom it serves and what it does not do lives in one identity document, `<docs>/OVERVIEW.md`, outside the graph. Structural truth (file lists, import edges, module boundaries) is read from the code, never written into prose.

`<docs>` below is the project's documentation root: `docs.root` in `.claude/salvia.json`, default `docs`. PRDs live in `<docs>/prd/`, ADRs in `<docs>/adr/`, BDRs in `<docs>/bdr/`, CIRs in `<docs>/cir/`, the generated index in `<docs>/decision-graph.md`, the identity document in `<docs>/OVERVIEW.md` ([docs-overview.md](docs-overview.md)); writing the records follows [docs-prd-records.md](docs-prd-records.md), [docs-adr-records.md](docs-adr-records.md), [docs-bdr-records.md](docs-bdr-records.md) and [docs-cir-records.md](docs-cir-records.md). Which record a decision belongs in is [docs-bdr-records.md §BDR or ADR](docs-bdr-records.md#bdr-or-adr); what is a requirement rather than a decision is [docs-prd-records.md §PRD or decision](docs-prd-records.md#prd-or-decision).

## Routing

| Situation | Primary call | Parallel helpers |
|---|---|---|
| README, guide, workspace `docs/**`, glossary upkeep, a decision-record skeleton | `doc-updater` | — |
| Write or edit the system overview (`<docs>/OVERVIEW.md`) | main context, with the user's approval, [docs-overview.md](docs-overview.md) | — |
| Write, approve, deliver or drop a PRD | main context, [docs-prd-records.md](docs-prd-records.md) | — |
| Record, accept, supersede, or revise a decision; write the CIR of a change | main context, [docs-adr-records.md](docs-adr-records.md), [docs-bdr-records.md](docs-bdr-records.md) and [docs-cir-records.md](docs-cir-records.md) | `doc-updater` for the narrative docs the decision changes |
| A project whose ADRs are an adr-recorder ledger (`architecture-map.json` with `revisions`, ADRs without `id` frontmatter) | main context, `.claude/skills/salvia-manage/references/migrate.md` §Decision records | — |

## Gates

| Trigger | Delegate to | Pass criteria |
|---|---|---|
| `<docs>/prd/**`, `<docs>/adr/**`, `<docs>/bdr/**`, `<docs>/cir/**` or `<docs>/OVERVIEW.md` changed | main context, `python3 .claude/skills/decision-records/scripts/decision_graph.py` | `0 error(s)`, the result line quoted verbatim; the Stop gate enforces it |
| `<docs>/ARCHITECTURE.md` or `<docs>/architecture-map.json` changed, or an ADR accepted where they exist | main context, [docs-adr-records.md §ARCHITECTURE.md](docs-adr-records.md#architecturemd), then the check above | `0 error(s)`; every accepted ADR mapped to a section or to `no_architecture_impact` |
| `<docs>/PRODUCT.md` or `<docs>/product-map.json` changed, or a BDR accepted where they exist | main context, [docs-bdr-records.md §PRODUCT.md](docs-bdr-records.md#productmd), then the check above | `0 error(s)`; every accepted BDR mapped to a section or to `no_product_impact` |
| Before merging a change that adds a PRD, ADR, BDR or CIR | main context, the check above with `--remote` (it fetches origin); a merge path that runs a pre-merge command runs it there with `--remote --rev <head>` | `0 error(s)`: no number another worktree or branch uses for a different record |

## Finding decisions

Before a change to what a file does, before creating one, and when asked why something is as it is, find the decisions that govern it. Use the `salvia-decisions` MCP tools; when they are not served, run the same queries with `python3 .claude/skills/decision-records/scripts/decision_query.py <query>`. Start from whichever entry the work has:

- **A file or directory** — `why <path>`: each ADR and BDR behind the CIRs whose commits changed the path, the BDRs those ADRs realize, whether each is in force, the later records built on them, the PRDs those CIRs and decisions meet, and the path's commits no CIR records. For a path with no history yet it answers from the nearest directory with history, below the top level: keep only the decisions that fit the new file.
- **A topic** — `list` (or `list adr`, `list bdr`, `list prd`): every record with its status, whether it is in force, its title and its description. Pick every record whose description reaches the work; a change to what the service does for its users reaches BDRs, a change to how the system does it reaches ADRs, and the requirement a change starts from is a PRD.

Then `show <ADR-NNNN>` or `show <BDR-NNNN>` for each record you keep and for each record its `in force` line names, and decide what it requires from the `Decision` section `show` prints, never from the title or description. `show <PRD-NNNN>` gives a PRD's state, the decisions that address it, the CIRs that meet it and its `Requirements` and `Acceptance criteria` verbatim. `show <CIR-NNNN>` gives a CIR's decisions, the PRDs it meets and the files its commits changed; `gaps` lists changes no CIR records. Where the project keeps `<docs>/ARCHITECTURE.md`, `architecture <ADR-NNNN>` names the sections a decision shaped and `architecture <section id>` the decisions behind a section; `product` does the same for `<docs>/PRODUCT.md` and BDRs. A path `why` answers with "no recorded decision governs it" has no decision through its history; a decision can still bind it by topic, which only `list` finds.

When neither the tools nor the script can run, read `<docs>/decision-graph.md`, or find the reverse edges with `rg "id: ADR-NNNN" <docs>/adr`, `rg "id: BDR-NNNN" <docs>/adr <docs>/bdr`, `rg "PRD-NNNN" <docs>/adr <docs>/bdr <docs>/cir` and `rg "follows: CIR-NNNN" <docs>/cir`.

## Docs key

The `docs` key in `.claude/salvia.json`:

| Field | Read by | Meaning; absent → |
|---|---|---|
| `root` | the decision-records scripts, the `salvia-decisions` server and core's delegation hooks | the documentation root, relative to the project; absent → `docs` |
| `records` | the decision-records scripts, the Stop gate, `--docs-init` | the record types the project keeps: a list holding `adr`, and `bdr`, `prd` or both; absent → `["adr"]`. Add `bdr` when the service is built around business decisions that deserve their own record, and `prd` when work starts from requirements that deserve their own record; a BDR or PRD, or a `BDR-NNNN` or `PRD-NNNN` reference, without its type is an error |
| `timezone` | `decision_write.py` (`new`, `accept`, `approve`, `deliver`, `drop`, `supersede`) | IANA zone the default record dates are written in; absent or invalid → the machine's local zone |
