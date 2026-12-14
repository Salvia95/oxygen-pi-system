#!/usr/bin/env bash
# PreToolUse(Bash) — block mutating SQL that a psql call receives inline: a -c / --command
# value, a heredoc or here-string, or text piped into psql that holds INSERT, UPDATE, DELETE,
# MERGE, ALTER, CREATE, DROP, TRUNCATE, GRANT, REVOKE, COPY ... FROM, a DO / CALL block, a
# maintenance statement or \gexec (case-insensitive; comments and string literals ignored).
# Allowed: read-only inline SQL, `psql -f <file>`, and a migration tool's apply commands.
#
# Bound through this pack's pack.json `roles.operator.hooks` into the frontmatter of the
# operator salvia-sync generates for a workspace whose `language` is `postgresql`, so it runs
# only for that agent. Blocking = exit 2 with the reason on stderr.
#
# Rules live in guard-operator-sql.py. Fails closed: when no python is available, or the
# command cannot be parsed, a command that mentions psql is blocked.
# Tests: python3 packs/lang-postgresql/hooks/tests/guard-operator-sql.cases.py (repo root).
# HOOK_MODE=advisory downgrades blocking to a warning, HOOK_MODE=off disables.

HOOK_MODE="${HOOK_MODE:-blocking}"
[ "$HOOK_MODE" = off ] && exit 0

RAW=
IFS= read -r -d '' RAW

re_tool='"tool_name"[[:space:]]*:[[:space:]]*"Bash"'
[[ $RAW =~ $re_tool ]] || exit 0
case $RAW in
  *psql*) ;;
  *) exit 0 ;;
esac

# shellcheck source=../../core/hooks/_lib.sh
. "$(dirname "$0")/../../core/hooks/_lib.sh"
if _hook_resolve_python; then
  MSG="$(printf '%s' "$RAW" | "$HOOK_PY" -I "$(dirname "$0")/guard-operator-sql.py" 2>/dev/null)"
  RC=$?
  [ "$RC" = 0 ] && exit 0
  [ -n "$MSG" ] || MSG="guard-operator-sql: the SQL check failed (exit $RC); a psql call is not run unchecked."
else
  MSG="guard-operator-sql: no python found to check this psql call; it is not run unchecked."
fi

if [ "$HOOK_MODE" = blocking ]; then
  printf '%s\n' "$MSG" >&2
  exit 2
fi
printf '(advisory) %s\n' "$MSG" >&2
exit 0
