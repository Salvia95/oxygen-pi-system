#!/usr/bin/env bash
# PreToolUse(Bash) — block process kills by name or pattern. Several sessions run dev
# servers, e2e runners and Playwright on this box at once, and a pattern cannot tell
# their owners apart.
#   K1  pkill (any args)
#   K2  killall (any args)
#   K3  fuser -k / --kill
#   K4  kill whose PID arguments come from a pgrep / pidof / lsof -t substitution
#   K5  pgrep / pidof / lsof -t ... | xargs kill
# Allowed: kill <pid>, kill "$PID", kill "$(cat pidfile)", pgrep or lsof listing alone,
# and the one
# install-recovery lookup kill $(pgrep -f 'playwright/cli.js install')
# (the Playwright install recovery, web-verify-playwright pack).
# Applies to the main context and subagents alike.
# Rules live in guard-broad-kill.py. Fails open when no python is available.
# Tests: python3 packs/core/hooks/tests/guard-broad-kill.cases.py (from the repo root).
# Set HOOK_MODE=advisory to downgrade blocking to a warning, HOOK_MODE=off to disable.

HOOK_MODE="${HOOK_MODE:-blocking}"
[ "$HOOK_MODE" = off ] && exit 0

RAW=
IFS= read -r -d '' RAW

# Parser-free fast path: every rule needs "kill" or "fuser" in the payload once quotes
# and backslashes are dropped (so `pk\ill` and `pk''ill` still reach the parser).
re_tool='"tool_name"[[:space:]]*:[[:space:]]*"Bash"'
[[ $RAW =~ $re_tool ]] || exit 0
probe=${RAW//[\\\"\']/}
case $probe in
  *kill*|*fuser*) ;;
  *) exit 0 ;;
esac

# shellcheck source=./_lib.sh
. "$(dirname "$0")/_lib.sh"
_hook_resolve_python || exit 0

MSG="$(printf '%s' "$RAW" | "$HOOK_PY" -I -X utf8 "$(dirname "$0")/guard-broad-kill.py" 2>/dev/null)"
RC=$?
[ "$RC" = 1 ] && [ -n "$MSG" ] || exit 0

if [ "$HOOK_MODE" = blocking ]; then
  printf '%s\n' "$MSG" >&2
  exit 2
fi
printf '(advisory) %s\n' "$MSG" >&2
exit 0
