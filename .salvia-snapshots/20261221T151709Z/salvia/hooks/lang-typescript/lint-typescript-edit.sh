#!/usr/bin/env bash
# PostToolUse hook (Write|Edit|MultiEdit): lint the edited source file of a TypeScript
# workspace and feed every ESLint error back to the agent as a blocking instruction.
#
# Bound through this pack's pack.json `roles.implementer.hooks` and `roles.designer.hooks` into the
# frontmatter of the agents salvia-sync generates for a workspace whose `language` is `typescript`, so it
# runs only for those agents. Blocking = exit 2 with the diagnostics on stderr; the agent
# sees the text.
#
# Workspaces: every `workspaces.<name>` in <project>/.claude/salvia.json whose `language` is
# `typescript`. A file outside all of them is ignored. ESLint is the workspace's own
# (`<ws>/node_modules/.bin/eslint`), else the project root's (a hoisted monorepo install).
#
# Modes (HOOK_MODE): blocking (default) | advisory (print, exit 0) | off (exit 0).
# Never blocks when the tool cannot run (no config, no parser, no eslint): warn, exit 0 —
# this hook is for speed; the final lint gate is the workspace's `gates.lint`, run by
# .claude/skills/verification-loop/SKILL.md.
set -u

MODE="${HOOK_MODE:-blocking}"
[ "$MODE" = "off" ] && exit 0

# core's _lib.sh: at each level up from this hook, the project's checkout (.salvia/packs) first, then
# the level's own core/hooks/ — the packs dir of the checkout or of the held copies (salvia.json `hold`).
LIBDIR="$(dirname "$0")"
while [ ! -f "$LIBDIR/.salvia/packs/core/hooks/_lib.sh" ] && [ ! -f "$LIBDIR/core/hooks/_lib.sh" ] \
    && [ "$(cd "$LIBDIR/.." && pwd)" != "$(cd "$LIBDIR" && pwd)" ]; do
  LIBDIR="$LIBDIR/.."
done
[ -f "$LIBDIR/.salvia/packs/core/hooks/_lib.sh" ] && LIBDIR="$LIBDIR/.salvia/packs"
# shellcheck source=../../../core/hooks/_lib.sh
. "$LIBDIR/core/hooks/_lib.sh"
hook_parse || exit 0

case "$HOOK_TOOL_NAME" in
  Write|Edit|MultiEdit) ;;
  *) exit 0 ;;
esac

FILE="$HOOK_TOOL_FILE_PATH"
[ -n "$FILE" ] || exit 0
case "$FILE" in
  *.d.ts) exit 0 ;;
  *.ts|*.tsx|*.js|*.jsx|*.mjs|*.cjs) ;;
  *) exit 0 ;;
esac

ROOT="$(hook_project_root)"
[ -n "$ROOT" ] || exit 0
ROOT="$(realpath -m -- "$ROOT" 2>/dev/null || printf '%s' "$ROOT")"
CFG="$ROOT/.claude/salvia.json"
[ -f "$CFG" ] || exit 0

# Workspace paths whose language is typescript, one per line, normalized like
# hook_workspace_paths (no leading ./, no trailing /, `.` for the repo root).
typescript_paths() {
  if _hook_resolve_python; then
    "$HOOK_PY" -I -X utf8 -c '
import json, sys
try:
    ws = json.load(open(sys.argv[1], encoding="utf-8")).get("workspaces") or {}
except Exception:
    sys.exit(0)
for w in ws.values():
    if not isinstance(w, dict) or w.get("language") != "typescript":
        continue
    p = w.get("path")
    if not isinstance(p, str) or not p or any(ord(c) < 32 for c in p):
        continue
    p = p.strip("/")
    while p.startswith("./"):
        p = p[2:]
    print(p or ".")
' "$CFG" 2>/dev/null
  elif command -v jq >/dev/null 2>&1; then
    jq -r '(.workspaces // {}) | .[] | select(type == "object" and .language == "typescript") | .path // empty' \
      "$CFG" 2>/dev/null | sed -e 's#^\./##' -e 's#/*$##' -e 's#^$#.#'
  fi
}

# Resolve to an absolute path, then require it to live under a TypeScript workspace.
# HOOK_TOOL_FILE_PATH carries the whole value (newlines included), and realpath folds `..`
# and links the way the file tool's write did, so `/tmp/x<newline>/../../<ws>/a.tsx` is
# still linted.
case "$FILE" in
  /*) ABS="$FILE" ;;
  *) ABS="$ROOT/$FILE" ;;
esac
ABS="$(realpath -m -- "$ABS" 2>/dev/null || printf '%s' "$ABS")"

WS=""
while IFS= read -r p; do
  [ -n "$p" ] || continue
  if [ "$p" = "." ]; then cand="$ROOT"; else cand="$(realpath -m -- "$ROOT/$p" 2>/dev/null || printf '%s' "$ROOT/$p")"; fi
  case "$ABS" in
    "$cand"/*) [ "${#cand}" -gt "${#WS}" ] && WS="$cand" ;;
  esac
done < <(typescript_paths)
[ -n "$WS" ] || exit 0
[ -f "$ABS" ] || exit 0
REL="${ABS#"$WS"/}"
WS_REL="${WS#"$ROOT"}"; WS_REL="${WS_REL#/}"; WS_REL="${WS_REL:-.}"

# Build output, e2e artifacts, node_modules: never lint.
case "/$REL" in
  */node_modules/*|/.next/*|/out/*|/storybook-static/*|/test-results/*|/playwright-report/*|/coverage/*) exit 0 ;;
esac

ESLINT="$WS/node_modules/.bin/eslint"
[ -x "$ESLINT" ] || ESLINT="$ROOT/node_modules/.bin/eslint"
if [ ! -x "$ESLINT" ]; then
  echo "lint-typescript-edit: eslint not installed under $WS_REL/node_modules or the project root — skipped (the workspace's gates.lint is the gate)" >&2
  exit 0
fi

OUT="$(cd "$WS" && "$ESLINT" --no-warn-ignored --quiet -- "$REL" 2>&1)"
STATUS=$?

if [ "$STATUS" -eq 0 ]; then
  exit 0
fi

# --quiet hides warnings, so any non-zero status here is an error (or a crash).
LINES="$(printf '%s\n' "$OUT" | sed -e '/^[[:space:]]*$/d' | head -40)"
{
  echo "lint-typescript-edit: ESLint errors in $WS_REL/$REL — fix the cause (a UI rule: through the primitive, variant or token the project's design-system docs name, .claude/rules/project-constraints.md); never an eslint-disable, a class override, or inline style."
  echo "$LINES"
} >&2

if [ "$MODE" = "advisory" ]; then
  exit 0
fi
exit 2
