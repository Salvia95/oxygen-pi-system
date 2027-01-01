#!/usr/bin/env bash
# Stop: the main session's final answer is written in the script of the user's last message
# (.claude/rules/salvia/core/working-preferences.md §Language). The rule is in
# guard-answer-language.py; it names no language and compares scripts only.
# A stop that already follows a block (stop_hook_active) passes, so it blocks at most once in a row.
# No python, or a transcript that cannot be read: the stop passes.
# Set HOOK_MODE=advisory to downgrade the block to a warning, HOOK_MODE=off to disable.
set -uo pipefail

HOOK_MODE="${HOOK_MODE:-blocking}"
[ "$HOOK_MODE" = off ] && exit 0

# shellcheck source=./_lib.sh
. "$(dirname "$0")/_lib.sh"
_hook_resolve_python || exit 0

TMO=()
command -v timeout >/dev/null 2>&1 && TMO=(timeout -k 1 8)

rc=0
MSG="$("${TMO[@]}" "$HOOK_PY" -I -X utf8 "$(dirname "$0")/guard-answer-language.py" 2>/dev/null)" || rc=$?
[ "$rc" -eq 1 ] && [ -n "$MSG" ] || exit 0

if [ "$HOOK_MODE" = blocking ]; then
  printf '%s\n' "$MSG" >&2
  exit 2
fi
printf '(advisory) %s\n' "$MSG" >&2
exit 0
