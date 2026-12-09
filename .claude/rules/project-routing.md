# Project Routing

Routing rows for this project's own agents and skills — the ones under `.claude/agents/` and `.claude/skills/` that are not links into `.salvia/`. These rows merge into the delegation map with the installed pack rules (`.claude/rules/salvia/core/delegation-policy.md` §Routing); on a conflict this file wins.

## Routing

| Situation | Primary call | Parallel helpers |
|-----------|--------------|------------------|
| The development process: a requirement into a spec, a spec's state and next step, an agent definition or verification step, a repeated mistake into a rule | `harness-engineer` | — |
| A pi skill or other model-facing text: add, tune or re-measure (`agent/skill-library/**`, its component wiring, `tests/skill-eval`, `tests/scenario-eval`) | `skill-evaluator` | — |
| An installer, Tweak or selection screen: layout, wording, keys, step flow | main context plans from the approved `docs/tui-spec.md` section; `cli-harness-implementer` for `installer/*.mjs` steps, `cli-oxy-tui-implementer` for `installer/oxy-tui` steps | the workspace's explorer |

## Gates

| Trigger | Delegate to | Pass criteria |
|---------|-------------|---------------|
| An installer, Tweak or selection screen, or `installer/oxy-tui`, changed | the implementer that changed it | every check in `.claude/skills/oxygen-tui/references/verification.md` PASS, with capture paths and window size in the report |
| A skill or other model-facing text changed | `skill-evaluator` | `after` no worse than `before` in every case type (P, N, G), with connection and model named |
| `docs/dev-board.md` or `docs/dev-process.md` changed | main context, `bash tests/repo-hygiene.sh` and `./runtime/node/node.exe tests/board-check.mjs` | both pass |
