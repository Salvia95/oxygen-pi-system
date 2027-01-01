# Test runner (test capability)

Owns how a workspace's unit and integration tests are run. The runner is a provider selected per workspace; what each test proves and how a stack is tested stay with the language and framework packs. Read the workspace's `path`, `gates` and selection in `.claude/salvia.json`, and its testing catalog in `.claude/rules/salvia-agents.md`.

## The `test` key of a workspace

```json
"workspaces": { "web": { "path": "frontend", "test": { "provider": "<runner>" } } }
```

- `provider` — one runner. `bash .salvia/scripts/salvia-sync.sh --options capability=test` lists them, the languages each runs and what each provides. A runner whose languages exclude the workspace's `language` is refused.
- Absent → the framework pack's default runner, else the language pack's (`defaults` in their `pack.json`). No default either → no runner; the catalog is the stack skill alone, or the fallback in `.claude/skills/tdd-workflow/SKILL.md`.
- The runner reaches the workspace's implementer and designer as a preloaded usage skill; it generates no agent.

## Testing catalog contract

A workspace's testing catalog is two skills, both listed in its `salvia-agents.md` row and both read by `tdd-workflow`, `verification-loop` and the implementer:

- **the runner's usage skill** (the provider) states, for that runner:
  - the commands to run one test file, the tests related to a set of touched files, and coverage scoped to touched files — defaults that the workspace's `gates.test` overrides for the full suite;
  - the scratch-tier naming, a glob `verification-loop` can match, and how the default suite, CI and coverage exclude it;
  - the feature-tier file globs and the marker that opens a test case (for the added-case read in `verification-loop`'s Diff Review);
  - the runner's mocking, timer and snapshot API, and its configuration basics.
- **the stack skill** (the framework pack's `## Testing catalog`, else the language pack's) states what to test and how on that stack, the step check after each plan step and the done check before DONE, and, per recipe, a runner feature it needs (`vite-transform`).

Defaults when a part is missing:

- No stack skill → step check: the `typecheck` then `lint` gates; done check: the runner's related run on every touched file, then the `test` gate.
- A runner that does not provide `related` → the related run is the runner's single-file command over the touched files' mirror tests (`<name>.test.*`, `test_<name>.*`, `<Name>Test.*`) plus every test file that imports a touched module (`rg -l`), as its usage skill spells out.
- A recipe whose feature the runner lacks is not used; name it under Risks.
- No runner and no stack skill → the fallback in `tdd-workflow`; name the gap in the delivery report.
