#!/usr/bin/env bash
# PreToolUse(Write|Edit|MultiEdit|NotebookEdit|Bash) — keep salvia's installed state intact:
#   F1  no tool edit under .salvia/ (the submodule), also through a symlink into it
#   F2  no tool edit of a file salvia-sync generated (.claude/.salvia-generated.json)
#   F3  no settings edit or Bash write that sets disableAllHooks or env HOOK_MODE, or removes salvia's hook entries
#   F4  no Bash write, move or delete into .salvia/ (also through a symlink into it) or a generated file
#   F5  under policy commits: user, no edit that relaxes it and no Bash or interpreter write to salvia.json
# Reads never trip a rule. Commands are read with the quote-aware lexer in _shell.py; a path built at
# run time is not seen (a guard against a cooperating agent's slip, not an adversary).
# git commands and running .salvia scripts stay allowed for F1/F4: they restore, update, sync and remove salvia.
# Applies to the main context and subagents alike. Rules live in guard-salvia-files.py.
# Fails open, with a warning on stderr, when no python is available.
# Tests: python3 packs/core/hooks/tests/guard-salvia-files.cases.py (from the repo root).
# Set HOOK_MODE=advisory to downgrade blocking to a warning, HOOK_MODE=off to disable.

HOOK_MODE="${HOOK_MODE:-blocking}"
[ "$HOOK_MODE" = off ] && exit 0

RAW=
IFS= read -r -d '' RAW

# Parser-free fast path: every rule needs one of these words in the payload.
case $RAW in
  *salvia*|*settings*|*disableAllHooks*|*HOOK_MODE*|*.claude/agents/*|*.claude/skills/*|*.claude/hooks/*) ;;
  *) exit 0 ;;
esac

# shellcheck source=./_lib.sh
. "$(dirname "$0")/_lib.sh"
if ! _hook_resolve_python; then
  echo "guard-salvia-files: no python; edits to salvia's files were not checked" >&2
  exit 0
fi

MSG="$(printf '%s' "$RAW" | "$HOOK_PY" -I -X utf8 "$(dirname "$0")/guard-salvia-files.py" 2>/dev/null)"
RC=$?
[ "$RC" = 1 ] && [ -n "$MSG" ] || exit 0

if [ "$HOOK_MODE" = blocking ]; then
  printf '%s\n' "$MSG" >&2
  exit 2
fi
printf '(advisory) %s\n' "$MSG" >&2
exit 0
