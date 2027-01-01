# Salvia upstream proposals

## scm/skills/scm-git
- [improvement] Make `git-commit.sh` exit non-zero before the pre-commit tests and commit nothing when it unstages a path the caller named in `-f`, naming the path and `scm.env_templates`. — evidence: a commit called with 74 paths printed `Sensitive files detected — removing from staging: <template>.env.example` then `Proceeding with remaining files.`, ran a 20-minute gate and committed 73; the dispatch's "stop if a file is unstaged" could not take effect because the script never paused.
- [trap] When a `-f` path matches `.env`, `.credentials` or `.secret` anywhere in its name (a committed `*.env.example` included) and is not listed in `scm.env_templates`, `git-commit.sh` unstages it, commits the rest and exits 0, so the commit is silently incomplete. Before the run, check the file list for such names; after it, compare `git show --stat HEAD` with the list. — evidence: as above.

## core/hooks/guard-irreversible
- [improvement] Add to the D1 message the accepted way to remove a directory whose path sits in a variable, a `mktemp -d` result included: print the path, then delete that literal path in a second command. — evidence: `recursive delete: … cannot be resolved to a literal path` refused 5 cleanups of a path held in a variable (`$T`, `$D`, `$S/<dir>`), in the main context and in separate subagents.

## core/hooks/guard-secret-output
- [improvement] Let a command through when its only use of a `.env` file is as an operand of a command that prints no file content (`git check-ignore`, `cp`). — evidence: `git check-ignore -v <dir>/<name>.env` in a pipeline with `head`, and `cp <fixture>.env <dir>/` followed by `<script> | tail -5`, were both refused with `this command dumps a .env-family secret file to stdout`.
