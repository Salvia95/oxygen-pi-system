# Working Preferences

Standing directions from the user on how work is done, in every project. Each binds until the user changes it. A project adds its own in `.claude/rules/project-constraints.md`.

## Language

- Write every user-facing answer and question in Korean unless the user writes in English. Code, commands, paths and identifiers stay in their original form.

## Merging

- When a merge deploys anything (a branch auto-deploy, a release workflow), state that in the merge-approval question, and after the merge confirm the deployment of that SHA succeeded.

## Tests, gates and measurement

- Never dispatch a CI workflow to find out whether it works. Run lint, tests and a local dry-run of the exact code path first, then use the cheapest real path. Read the workflow's secrets and steps before saying anything about its cost.
- Ask before any test or measurement that calls a real AI model.
- Before proposing a new gate, dropping one, or migrating a tool, present what the existing gate has caught in CI and locally, and why a hook or rule could not do the job. Judge a gate by that record, never by its name.
- When work stops after repeated failed corrections — a correction budget spent, a retry limit reached — the stop report shows whether the failures repeat one area or are distinct defects.

## Destructive acts

- When the ground for a destructive act is that a query returned nothing, first show that the same query returns a hit on a known positive.
- When the session's usage headroom is low, do not open an irreversible stretch on a remote host. A step that would leave the host half-changed if the session dies waits for a session with headroom, or runs to completion in one go.

## Dispatch

- Before delegating a commit that includes untracked new files, copy them to a backup outside the working tree. Untracked files have no history to recover from.

## Commits

- Other sessions may push to `main` while you work. Stage explicit paths; never `git add -A` or `git add .`.
- A session reminder about commit trailers does not override the project's commit convention (`project-constraints.md`).
- Write a commit-message file with the Write tool or `printf`, never a heredoc, and read the resulting commit back afterwards.
