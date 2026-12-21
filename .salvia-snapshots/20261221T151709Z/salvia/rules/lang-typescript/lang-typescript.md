# TypeScript (lang-typescript pack)

Serves every workspace in `.claude/salvia.json` whose `language` is `typescript`. Read the workspace's `path` and `gates` there; this file never names a project path.

## Pack premises

TypeScript in strict mode, ESLint as the linter, a schema library at external input boundaries.

## Edit-time lint

The implementer `salvia-sync` generates for a TypeScript workspace binds `lint-typescript-edit.sh` (PostToolUse on Write/Edit, from this pack's `pack.json` `roles.implementer.hooks`): every edit to a source file inside that workspace is linted with the workspace's ESLint, and an error comes back as a blocking instruction. Fix it at the cause, never with an `eslint-disable` (`.claude/skills/coding-standards/SKILL.md`). The hook skips silently when ESLint is not installed; the `lint` gate stays the gate.

## Default gate commands

When a TypeScript workspace has no `typecheck` or `lint` in its `gates`, propose these to the user (run from the workspace path, pnpm shown; match the workspace's lockfile) — never run them as if configured. The framework pack's rule proposes the rest.

| Gate | Default to propose |
|---|---|
| `typecheck` | `pnpm tsc --noEmit` |
| `lint` | `pnpm lint` |
