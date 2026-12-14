#!/usr/bin/env bash
# PreToolUse(Agent|Task) — an enhance-loop cycle builds nothing before its acceptance set.
#   A1  a planner, implementer or dba dispatch naming a session dir that has task-spec.md and
#       no acceptance-tests.md
# A dispatch that names no session dir (a Tier 2 change outside the pipeline) passes.
# Rules live in guard-acceptance-first.py. Fails open when no python is available.
# Tests: python3 packs/pipeline/hooks/tests/guard-acceptance-first.cases.py (from the salvia repo root).
# Set HOOK_MODE=advisory to downgrade blocking to a warning, HOOK_MODE=off to disable.

HOOK_MODE="${HOOK_MODE:-blocking}"
[ "$HOOK_MODE" = off ] && exit 0

RAW=
IFS= read -r -d '' RAW

# Parser-free fast path: every rule needs an Agent/Task call naming pipeline-state.
re_tool='"tool_name"[[:space:]]*:[[:space:]]*"(Agent|Task)"'
[[ $RAW =~ $re_tool ]] || exit 0
case $RAW in
  *pipeline-state*) ;;
  *) exit 0 ;;
esac

# shellcheck source=../../core/hooks/_lib.sh
. "$(dirname "$0")/../../core/hooks/_lib.sh"
_hook_resolve_python || exit 0

MSG="$(printf '%s' "$RAW" | "$HOOK_PY" -I "$(dirname "$0")/guard-acceptance-first.py" 2>/dev/null)"
RC=$?
[ "$RC" = 1 ] && [ -n "$MSG" ] || exit 0

if [ "$HOOK_MODE" = blocking ]; then
  printf '%s\n' "$MSG" >&2
  exit 2
fi
printf '(advisory) %s\n' "$MSG" >&2
exit 0
