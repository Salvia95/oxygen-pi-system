---
paths:
  - "**/*.ts"
  - "**/*.tsx"
  - "**/*.js"
  - "**/*.jsx"
  - "**/*.mjs"
  - "**/*.cjs"
---

# TypeScript Direct-Edit Floor

Applies when a file inside a workspace whose `language` is `typescript` (`.claude/salvia.json`) is edited **without** the workspace's implementer (listed in `.claude/rules/salvia-agents.md`) — by the main context or any other agent. A file outside those workspaces is not covered here. Delegation stays the default (`delegation-policy.md`); this is the floor a direct edit must still meet.

A workspace whose `CLAUDE.md` departs from a pack premise ([§Pack premises](lang-typescript.md#pack-premises), or the framework rule's) follows its own convention for that premise; every other line here still binds.

## Every edit

- Read the workspace `CLAUDE.md` and `.claude/rules/project-constraints.md` before the first edit.
- No hardcoded secrets; environment variables only.
- Immutable updates — never mutate a prop, state value, or argument in place.
- After a type, build, lint or test failure, stop and find the cause. Never loosen a type, disable a lint rule, or delete the failing test to get green.

## TypeScript

- Strict TypeScript: no `any`. Narrow `unknown` with a schema parse or `instanceof`.
- Validate every external input with the workspace's schema library before use.
- No `console.log` in committed code. A `cli`-domain workspace's command data on stdout is not logging (the cli domain's stream rule).
- Before commit: the workspace's `typecheck` and `lint` gates from `salvia.json` (none configured → say so; never report them as passing).

## When a direct edit would break this floor

Stop, back out your own edit (never another agent's in-flight work), and delegate the task to the workspace's implementer (`.claude/rules/salvia-agents.md`).
