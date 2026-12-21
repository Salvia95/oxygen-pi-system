#!/usr/bin/env bash
set -euo pipefail

# Warn (advisory by default) on main-context Grep/Glob into workspace source directories.
# Workspaces come from .claude/salvia.json (`workspaces.<name>.path`); none set → no-op.
# Delegate to the workspace's explorer in .claude/rules/salvia-agents.md instead.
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

# Only Grep / Glob.
case "$HOOK_TOOL_NAME" in
  Grep|Glob) ;;
  *) exit 0 ;;
esac

PROJ="$(hook_project_root)"
WS_RE="$(hook_workspace_regex "$PROJ")"
[ -z "$WS_RE" ] && exit 0
DOCS="$(hook_docs_root "$PROJ")"

# Each candidate path gets the allow-list / workspace-pattern check.
VIOLATION=""
# A Grep pattern is a regex, not a path; only Glob's pattern names files.
GLOB_PATTERN=""
[ "$HOOK_TOOL_NAME" = Glob ] && GLOB_PATTERN="$HOOK_TOOL_PATTERN"
for arg in "$HOOK_TOOL_PATH" "$GLOB_PATTERN" "$HOOK_TOOL_GLOB"; do
  [ -z "$arg" ] && continue
  # A control character or a `..` segment defeats the lexical allow-list below
  # (`.claude/<newline>/../src`, `docs/../src`), so neither earns it. A Grep
  # pattern is a regex, not a path, and may hold a newline.
  if hook_has_ctrl "$arg" && ! { [ "$HOOK_TOOL_NAME" = Grep ] && [ "$arg" = "$HOOK_TOOL_PATTERN" ]; }; then
    VIOLATION="$(printf '%q' "$arg") (control character in the path)"
    break
  fi
  case "/$arg/" in
    */../*) ;;
    *) case "$arg" in
         .claude/*|*/.claude/*|.salvia/*|*/.salvia/*|"$DOCS"|"$DOCS"/*|.github/*|*/.github/*) continue ;;
       esac ;;
  esac
  rel="$arg"
  # Fold a `..` segment against the project root before the workspace match.
  case "/$rel/" in
    */../*)
      case "$rel" in /*) abs="$rel" ;; *) abs="${PROJ:-$PWD}/$rel" ;; esac
      rel="$(realpath -m -s -- "$abs" 2>/dev/null)" || rel="$arg" ;;
  esac
  [ -n "$PROJ" ] && case "$rel" in "$PROJ"/*) rel="${rel#"$PROJ"/}" ;; esac
  rel="${rel#./}"
  if printf '%s' "$rel" | grep -qE "$WS_RE"; then
    VIOLATION="$arg"
    break
  fi
done

if [ -n "$VIOLATION" ]; then
  MSG="Main context $HOOK_TOOL_NAME targeting \"$VIOLATION\". Delegate to the workspace's explorer in .claude/rules/salvia-agents.md (see .claude/rules/salvia/core/delegation-policy.md)."
  if [ "$HOOK_MODE" = "blocking" ]; then
    printf '%s\n' "$MSG" >&2
    exit 2
  else
    printf '(advisory) %s\n' "$MSG" >&2
    exit 0
  fi
fi

exit 0
