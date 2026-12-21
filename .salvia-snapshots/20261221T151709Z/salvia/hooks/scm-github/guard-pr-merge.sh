#!/usr/bin/env bash
# PreToolUse(Bash) — PRs merge only through .claude/skills/github-scm/scripts/git-merge-pr.sh,
# which runs the project's pre-merge check (`scm.merge_check` in .claude/salvia.json) first.
#   M1  gh pr merge               (except --help / -h / --disable-auto)
#   M2  gh api ... pulls/<n>/merge with method PUT
#   M3  gh api graphql with a mergePullRequest / enablePullRequestAutoMerge mutation
# Allowed: running git-merge-pr.sh itself — its own `gh pr merge` is a child process, not a
# Bash tool call, so this hook never sees it. Text that only mentions the command (quoted
# arguments, heredoc bodies written to a file, rg patterns) is not a call and passes.
# Applies to the main context and subagents alike, whether or not a merge check is configured.
# Rules live in guard-pr-merge.py, which reuses core's guard-broad-kill.py lexing. Fails open,
# with a warning on stderr, when no python is available.
# Tests: python3 packs/scm/providers/github/hooks/tests/guard-pr-merge.cases.py (from the salvia repo root).
# Set HOOK_MODE=advisory to downgrade blocking to a warning, HOOK_MODE=off to disable.

HOOK_MODE="${HOOK_MODE:-blocking}"
[ "$HOOK_MODE" = off ] && exit 0

RAW=
IFS= read -r -d '' RAW

# Parser-free fast path: every rule needs "gh" and "merge" (any case) in the payload once
# quotes and backslashes are dropped.
re_tool='"tool_name"[[:space:]]*:[[:space:]]*"Bash"'
[[ $RAW =~ $re_tool ]] || exit 0
probe=${RAW//[\\\"\']/}
case $probe in
  *gh*) ;;
  *) exit 0 ;;
esac
case $probe in
  *[Mm][Ee][Rr][Gg][Ee]*) ;;
  *) exit 0 ;;
esac

# core's _lib.sh: at each level up from this hook, the project's checkout (.salvia/packs) first, then
# the level's own core/hooks/ — the packs dir of the checkout or of the held copies (salvia.json `hold`).
LIBDIR="$(dirname "$0")"
while [ ! -f "$LIBDIR/.salvia/packs/core/hooks/_lib.sh" ] && [ ! -f "$LIBDIR/core/hooks/_lib.sh" ] \
    && [ "$(cd "$LIBDIR/.." && pwd)" != "$(cd "$LIBDIR" && pwd)" ]; do
  LIBDIR="$LIBDIR/.."
done
[ -f "$LIBDIR/.salvia/packs/core/hooks/_lib.sh" ] && LIBDIR="$LIBDIR/.salvia/packs"
# shellcheck source=../../../../core/hooks/_lib.sh
. "$LIBDIR/core/hooks/_lib.sh"
if ! _hook_resolve_python; then
  echo "guard-pr-merge: no python; merge commands were not checked" >&2
  exit 0
fi

MSG="$(printf '%s' "$RAW" | "$HOOK_PY" -I -B -X utf8 "$(dirname "$0")/guard-pr-merge.py" 2>/dev/null)"
RC=$?
if [ "$RC" = 3 ]; then
  echo "guard-pr-merge: core's guard-broad-kill.py not found; merge commands were not checked" >&2
  exit 0
fi
[ "$RC" = 1 ] && [ -n "$MSG" ] || exit 0

if [ "$HOOK_MODE" = blocking ]; then
  printf '%s\n' "$MSG" >&2
  exit 2
fi
printf '(advisory) %s\n' "$MSG" >&2
exit 0
