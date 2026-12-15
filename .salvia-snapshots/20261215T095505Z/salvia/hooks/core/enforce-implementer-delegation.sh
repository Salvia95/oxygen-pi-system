#!/usr/bin/env bash
set -euo pipefail

# Warn (advisory by default) on main-context Write/Edit on workspace source files.
# Workspaces come from .claude/salvia.json (`workspaces.<name>.path`); none set → no-op.
# Delegate to the workspace's implementer (a database workspace: its dba) in .claude/rules/salvia-agents.md.
# The documentation root (`docs.root`, default `docs`) is the main context's own.
# Silent under `"policy": {"delegation": "direct"}`.
# HOOK_MODE=blocking turns the warning into a block (exit 2).

HOOK_MODE="${HOOK_MODE:-advisory}"

# shellcheck source=./_lib.sh
. "$(dirname "$0")/_lib.sh"

hook_parse || exit 0

# In a subagent? Allow.
[ -n "$HOOK_AGENT_ID" ] && exit 0

# policy delegation: direct — the main context may read and edit workspace code itself (salvia-policy.md).
[ "$(hook_policy delegation)" = direct ] && exit 0

case "$HOOK_TOOL_NAME" in
  Write|Edit|MultiEdit|NotebookEdit) ;;
  *) exit 0 ;;
esac

[ -z "$HOOK_TOOL_FILE_PATH" ] && exit 0

# Normalize: strip project-dir prefix and backslashes so matching is repo-relative.
PROJ="$(hook_project_root)"
WS_RE="$(hook_workspace_regex "$PROJ")"
[ -z "$WS_RE" ] && exit 0
DOCS="$(hook_docs_root "$PROJ")"
REL="$HOOK_TOOL_FILE_PATH"
if [ -n "$PROJ" ]; then
  case "$HOOK_TOOL_FILE_PATH" in
    "$PROJ"/*)  REL="${HOOK_TOOL_FILE_PATH#"$PROJ"/}" ;;
    "$PROJ"\\*) REL="${HOOK_TOOL_FILE_PATH#"$PROJ"\\}" ;;
  esac
fi
REL="${REL//\\//}"

# The allow-list below is lexical: a `..` segment is folded first (`docs/../src/x`
# is src/x), and a control character, which no real path needs, never earns it
# (`docs/<newline>/../src/x` lands in src/ once that directory exists).
SUSPECT=""
if hook_has_ctrl "$REL"; then
  SUSPECT=1
  REL="$(printf '%q' "$REL")"
else
  case "/$REL/" in
    */../*)
      case "$REL" in /*) ABS="$REL" ;; *) ABS="${PROJ:-$PWD}/$REL" ;; esac
      ABS="$(realpath -m -s -- "$ABS" 2>/dev/null)" || SUSPECT=1
      if [ -z "$SUSPECT" ]; then
        REL="$ABS"
        [ -n "$PROJ" ] && case "$ABS" in "$PROJ"/*) REL="${ABS#"$PROJ"/}" ;; esac
      fi ;;
  esac
fi

# Explicit allow-list: orchestrator-owned and doc paths.
[ -n "$SUSPECT" ] || case "$REL" in
  CLAUDE.md|README.md|.gitignore|.gitattributes) exit 0 ;;
  .claude/*|*/.claude/*) exit 0 ;;
  .salvia/*)
    printf '(advisory) %s\n' "Main context $HOOK_TOOL_NAME on \"$REL\": .salvia/ is the salvia-agent-system submodule. Make the change in that repo and bump the submodule; a local edit is lost on the next sync." >&2
    exit 0 ;;
  "$DOCS"/*) exit 0 ;;   # the documentation root, at the top level only
esac

if [ -n "$SUSPECT" ] || printf '%s' "$REL" | grep -qE "$WS_RE"; then
  MSG="Main context $HOOK_TOOL_NAME on \"$REL\". Delegate to the workspace's implementer in .claude/rules/salvia-agents.md (see .claude/rules/salvia/core/delegation-policy.md)."
  if [ "$HOOK_MODE" = "blocking" ]; then
    printf '%s\n' "$MSG" >&2
    exit 2
  else
    printf '(advisory) %s\n' "$MSG" >&2
    exit 0
  fi
fi

exit 0
