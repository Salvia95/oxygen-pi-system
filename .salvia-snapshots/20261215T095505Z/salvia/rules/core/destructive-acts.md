# Destructive Acts

Acts nothing inside the session can undo. Each ban below binds the main context and every subagent, whatever the task or the dispatch says. A guard hook blocks the command forms it can read; the ban binds for every other form too, and without the hook.

When a task seems to need one of these acts, stop and report: name the target and why. The act is the user's.

## Uncommitted work

Never discard or overwrite uncommitted changes or untracked files — your own or another agent's. Untracked files have no history, so nothing brings them back.

- The commands that do it: `git stash` (every form but `list` and `show`), `git reset --hard`, `git restore <path>`, `git checkout` of a path or with `-f`, `git switch --discard-changes`, `git clean`, and writing `git show <rev>:<path>` over the working file.
- `git stash` reads as harmless, but it resets the tree, and while agents run in parallel it sweeps up another agent's in-flight edits.
- "Leave file X out of the commit" means not staging X. It never means reverting or deleting X.
- Editing your own lines back with an edit tool is not one of these acts. Another agent's lines stay untouched.
- The forms that destroy nothing stay available: `git reset` (`--soft`, `--mixed`) and `git restore --staged` to unstage, `git clean -n` to preview, `git merge --ff-only origin/<branch>` to sync a local branch. To compare with another revision use `git show <ref>:<path>` or `git diff <ref> -- <path>`, never a stash.

Guard: `guard-destructive-git`.

## Pushed history and remote refs

- Never force-push with `--force`, `-f`, a `+<refspec>` or `--mirror`, to any branch.
- `--force-with-lease` and `--force-if-includes` rewrite only the session's own branch — never `main`, `master`, the project's `default_branch`, or a target the command does not name.
- Never delete a remote branch or tag with a push.

Guard: `guard-irreversible`.

## Recursive deletes

Delete recursively only what can be made again or what its owner's procedure removes, named by a literal path: a path under the system temp directory or `~/.cache`, a build-output directory inside the project, the salvia submodule's clone under `.git/modules/` when salvia is removed, or one session directory of a finished run when an installed skill's cleanup step names it. A target built at run time — a variable, a command substitution, names read from a pipe — counts as any other path. Remove one file with plain `rm <file>`.

Guard: `guard-irreversible`.

## Processes

Stop only a process this session started, by the PID recorded when it started. Never kill by name or pattern, and never by a name or port lookup made at kill time: other sessions share the machine, and the lookup returns their processes too. A server started through a launcher stops through that launcher's stop command.

Guard: `guard-broad-kill`.

## Author identity

Never write `user.name` or `user.email` in git config. Reads are fine.

Guard: `guard-destructive-git`.

---

The guards live in `.salvia/packs/core/hooks/`; what a guard cannot see, and who may turn one off, is [§Hooks](salvia-system.md#hooks-enforcement-and-the-way-out). An act that needs the user's approval instead of a ban is [§When to ask](operating-principles.md#when-to-ask).
