# Docs Pack

Narrative docs go to `doc-updater`. System decisions are recorded as ADRs, business decisions as BDRs where the project enables them, and the changes that carry either out as CIRs, joined into one decision graph by their frontmatter. Structural truth (file lists, import edges, module boundaries) is read from the code, never written into prose.

`<docs>` below is the project's documentation root: `docs.root` in `.claude/salvia.json`, default `docs`. ADRs live in `<docs>/adr/`, BDRs in `<docs>/bdr/`, CIRs in `<docs>/cir/`, the generated index in `<docs>/decision-graph.md`; writing them follows [docs-adr-records.md](docs-adr-records.md), [docs-bdr-records.md](docs-bdr-records.md) and [docs-cir-records.md](docs-cir-records.md). Which record a decision belongs in is [docs-bdr-records.md §BDR or ADR](docs-bdr-records.md#bdr-or-adr).

## Routing

| Situation | Primary call | Parallel helpers |
|---|---|---|
| README, guide, workspace `docs/**`, glossary upkeep, a decision-record skeleton | `doc-updater` | — |
| Record, accept, supersede, or revise a decision; write the CIR of a change | main context, [docs-adr-records.md](docs-adr-records.md), [docs-bdr-records.md](docs-bdr-records.md) and [docs-cir-records.md](docs-cir-records.md) | `doc-updater` for the narrative docs the decision changes |
| A project whose ADRs are an adr-recorder ledger (`architecture-map.json` with `revisions`, ADRs without `id` frontmatter) | main context, `.claude/skills/salvia-manage/references/migrate.md` §Decision records | — |

## Gates

| Trigger | Delegate to | Pass criteria |
|---|---|---|
| `<docs>/adr/**`, `<docs>/bdr/**` or `<docs>/cir/**` changed | main context, `python3 .claude/skills/decision-records/scripts/decision_graph.py` | `0 error(s)`, the result line quoted verbatim; the Stop gate enforces it |
| `<docs>/ARCHITECTURE.md` or `<docs>/architecture-map.json` changed, or an ADR accepted where they exist | main context, [docs-adr-records.md §ARCHITECTURE.md](docs-adr-records.md#architecturemd), then the check above | `0 error(s)`; every accepted ADR mapped to a section or to `no_architecture_impact` |
| `<docs>/PRODUCT.md` or `<docs>/product-map.json` changed, or a BDR accepted where they exist | main context, [docs-bdr-records.md §PRODUCT.md](docs-bdr-records.md#productmd), then the check above | `0 error(s)`; every accepted BDR mapped to a section or to `no_product_impact` |
| Before merging a change that adds an ADR, BDR or CIR | main context, the check above with `--remote` (it fetches origin); a merge path that runs a pre-merge command runs it there with `--remote --rev <head>` | `0 error(s)`: no number another worktree or branch uses for a different record |

## Finding decisions

Before a change to what a file does, before creating one, and when asked why something is as it is, find the decisions that govern it. Use the `salvia-decisions` MCP tools; when they are not served, run the same queries with `python3 .claude/skills/decision-records/scripts/decision_query.py <query>`. Start from whichever entry the work has:

- **A file or directory** — `why <path>`: each ADR and BDR behind the CIRs whose commits changed the path, the BDRs those ADRs realize, whether each is in force, the later records built on them, and the path's commits no CIR records. For a path with no history yet it answers from the nearest directory with history, below the top level: keep only the decisions that fit the new file.
- **A topic** — `list` (or `list adr`, `list bdr`): every record with its status, whether it is in force, its title and its description. Pick every record whose description reaches the work; a change to what the service does for its users reaches BDRs, a change to how the system does it reaches ADRs.

Then `show <ADR-NNNN>` or `show <BDR-NNNN>` for each record you keep and for each record its `in force` line names, and decide what it requires from the `Decision` section `show` prints, never from the title or description. `show <CIR-NNNN>` gives a CIR's decisions and the files its commits changed; `gaps` lists changes no CIR records. Where the project keeps `<docs>/ARCHITECTURE.md`, `architecture <ADR-NNNN>` names the sections a decision shaped and `architecture <section id>` the decisions behind a section; `product` does the same for `<docs>/PRODUCT.md` and BDRs. A path `why` answers with "no recorded decision governs it" has no decision through its history; a decision can still bind it by topic, which only `list` finds.

When neither the tools nor the script can run, read `<docs>/decision-graph.md`, or find the reverse edges with `rg "id: ADR-NNNN" <docs>/adr`, `rg "id: BDR-NNNN" <docs>/adr <docs>/bdr` and `rg "follows: CIR-NNNN" <docs>/cir`.

## Docs key

The `docs` key in `.claude/salvia.json`:

| Field | Read by | Meaning; absent → |
|---|---|---|
| `root` | the decision-records scripts, the `salvia-decisions` server and core's delegation hooks | the documentation root, relative to the project; absent → `docs` |
| `records` | the decision-records scripts, the Stop gate, `--docs-init` | the record types the project keeps: `["adr"]` or `["adr", "bdr"]`; absent → `["adr"]`. Add `bdr` when the service is built around business decisions that deserve their own record; a BDR or a `BDR-NNNN` reference without it is an error |
| `timezone` | `decision_write.py` (`new`, `accept`, `supersede`) | IANA zone the default record dates are written in; absent or invalid → the machine's local zone |
