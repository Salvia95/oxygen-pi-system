#!/usr/bin/env bash
# PreToolUse(Bash) — with `"policy": {"commits": "user"}` in .claude/salvia.json, ask the user before
# every commit, push, tag, pull request creation or merge, and release (permission decision "ask"):
#   C1  git commit|merge|cherry-pick|revert|am|pull|rebase|commit-tree|update-ref   C2  git push
#   C3  git tag that creates or deletes
#   C4  gh pr create|merge   C5  gh release create|edit|delete   C6  gh api writes to pulls/releases/refs
#   C7  salvia-sync --update (moves the pinned salvia), --propose without --validate (pushes a proposal)
#   Also inside bash -c, eval, $(…), backticks, if/for/{ } bodies and wrappers (sudo, env, timeout, nohup, xargs, …).
# Silent at the default policy. Applies to the main context and subagents alike.
# Rules live in guard-commit-policy.py. Without python the policy cannot be read: it warns and lets the
# command run, like the other Bash guards.
# Tests: python3 packs/core/hooks/tests/guard-commit-policy.cases.py (from the repo root).
# HOOK_MODE=advisory turns the ask into a warning, HOOK_MODE=off disables it (the user's switches).

[ "${HOOK_MODE:-}" = off ] && exit 0

RAW=
IFS= read -r -d '' RAW

# Fast path: only a command naming git, gh or salvia's sync can match.
probe=${RAW//[\\\"\']/}   # drop quotes and backslashes so g""it and g\it still reach the parser
case $probe in
  *git*|*gh*|*salvia*sync*) ;;
  *) exit 0 ;;
esac

# shellcheck source=./_lib.sh
. "$(dirname "$0")/_lib.sh"
if ! _hook_resolve_python; then
  echo "guard-commit-policy: no python; the commits policy was not checked" >&2
  exit 0
fi
printf '%s' "$RAW" | "$HOOK_PY" -I -X utf8 "$(dirname "$0")/guard-commit-policy.py"
exit 0
