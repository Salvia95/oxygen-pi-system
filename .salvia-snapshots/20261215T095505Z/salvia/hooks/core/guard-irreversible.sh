#!/usr/bin/env bash
# PreToolUse(Bash) — block acts that cannot be undone from this session:
#   P1-P4  a force push (--force, -f, +refspec, --mirror), a --force-with-lease onto main, master or
#          the project's default_branch, and a push that deletes a remote ref
#   D1     a recursive delete (rm -r, find -delete, rmdir /s, Remove-Item -Recurse) outside /tmp,
#          $TMPDIR and the project's build-output directories
# Applies to the main context and subagents alike. Rules live in guard-irreversible.py.
# Fails open when no python is available.
# Tests: python3 packs/core/hooks/tests/guard-irreversible.cases.py (from the repo root).
# Set HOOK_MODE=advisory to downgrade blocking to a warning, HOOK_MODE=off to disable.

HOOK_MODE="${HOOK_MODE:-blocking}"
[ "$HOOK_MODE" = off ] && exit 0

RAW=
IFS= read -r -d '' RAW

# Parser-free fast path: every rule needs one of these words once quotes and backslashes are dropped.
re_tool='"tool_name"[[:space:]]*:[[:space:]]*"Bash"'
[[ $RAW =~ $re_tool ]] || exit 0
probe=${RAW//[\\\"\']/}
case $probe in
  *push*|*rm*|*find*|*rd*|*Remove-Item*|*remove-item*) ;;
  *) exit 0 ;;
esac

# Every spelling of the temp roots this shell sees (Git Bash: /tmp and its Windows path).
ROOTS=""
for d in /tmp "${TMPDIR:-}" "${TEMP:-}" "${TMP:-}"; do
  [ -n "$d" ] || continue
  ROOTS="$ROOTS$d"$'\n'
  if command -v cygpath >/dev/null 2>&1; then
    ROOTS="$ROOTS$(cygpath -m "$d" 2>/dev/null)"$'\n'"$(cygpath -u "$d" 2>/dev/null)"$'\n'
  elif [ -d "$d" ]; then
    ROOTS="$ROOTS$(cd "$d" && pwd -P)"$'\n'
  fi
done
export SALVIA_TMP_ROOTS="$ROOTS"

# shellcheck source=./_lib.sh
. "$(dirname "$0")/_lib.sh"
_hook_resolve_python || exit 0

MSG="$(printf '%s' "$RAW" | "$HOOK_PY" -I -X utf8 "$(dirname "$0")/guard-irreversible.py" 2>/dev/null)"
RC=$?
[ "$RC" = 1 ] && [ -n "$MSG" ] || exit 0

if [ "$HOOK_MODE" = blocking ]; then
  printf '%s\n' "$MSG" >&2
  exit 2
fi
printf '(advisory) %s\n' "$MSG" >&2
exit 0
