#!/usr/bin/env bash
# PostToolUse (Write|Edit|MultiEdit): after a memory note is written, run the note check
# (`memory.sh check <scope>`: cap and shape in .claude/skills/memory-note/SKILL.md) from the
# working tree that holds the note. A note over the cap, not in the `## 지시` / `## 상태`
# shape, or that is a link, is reported back to Claude (exit 2 + stderr); the edit itself stays. Any other path, and every failure to
# run the check, exits 0 silently. HOOK_MODE=off disables the hook.
#
# The tree is taken from the tool input, so its memory.sh runs only when the tree, with
# symlinks resolved, is the project dir or one of the project's registered git worktrees.
# A note anywhere else is ignored: running a script from a caller-chosen tree would execute
# whatever that tree holds.
set -uo pipefail

[ "${HOOK_MODE:-}" = "off" ] && exit 0

HOOK_DIR="$(cd "$(dirname "$0")" 2>/dev/null && pwd -P)" || exit 0
PROJ="${CLAUDE_PROJECT_DIR:-$HOOK_DIR/../../../..}"  # hooks live at <project>/.salvia/packs/core/hooks

# Physical path of an existing directory, or nothing (cd + pwd -P is builtin-only).
canon_dir() { (cd "$1" 2>/dev/null && pwd -P); }

# shellcheck source=./_lib.sh
. "$(dirname "$0")/_lib.sh" 2>/dev/null || exit 0
hook_parse 2>/dev/null || exit 0

case "$HOOK_TOOL_NAME" in
  Write|Edit|MultiEdit) ;;
  *) exit 0 ;;
esac

# Re-read the path from the raw input as one string and, with python, normalize it lexically
# as the file tools do.
if [ -n "${HOOK_PY:-}" ]; then
  path="$(printf '%s' "$HOOK_INPUT_RAW" | "$HOOK_PY" -c '
import json, os, sys
p = (json.loads(sys.stdin.read()).get("tool_input") or {}).get("file_path") or ""
if not isinstance(p, str) or not p or "\0" in p:
    sys.exit(1)
p = p.replace("\\", "/")
if not os.path.isabs(p):
    p = os.path.join(sys.argv[1], p)
sys.stdout.buffer.write((os.path.normpath(p) + "|").encode("utf-8", "replace"))
' "$PROJ" 2>/dev/null)" || exit 0
  path="${path%|}"
else
  path="$(printf '%s' "$HOOK_INPUT_RAW" | jq -r '.tool_input.file_path // empty' 2>/dev/null)" || exit 0
  path="${path//\\//}"
fi
case "$path" in
  */.claude/memory/notes/*) root="${path%/.claude/memory/notes/*}"; rest="${path##*/.claude/memory/notes/}" ;;
  .claude/memory/notes/*) root="$PROJ"; rest="${path#.claude/memory/notes/}" ;;
  *) exit 0 ;;
esac

# A note is notes/<scope>.md directly; anything nested or oddly named is not a note.
case "$rest" in
  */*) exit 0 ;;
esac
scope="${rest%.md}"
[ "$scope.md" = "$rest" ] || exit 0
[[ "$scope" =~ ^[a-z0-9][a-z0-9._-]*$ ]] || exit 0

# Trust gate: the tree must be the project or one of its worktrees.
case "$root" in
  /*) ;;
  *) root="$PROJ/$root" ;;
esac
root="$(canon_dir "$root")"
[ -n "$root" ] || exit 0
proj="$(canon_dir "$PROJ")"
[ -n "$proj" ] || exit 0

trusted=0
if [ "$root" = "$proj" ]; then
  trusted=1
elif command -v git >/dev/null 2>&1; then
  while IFS= read -r line; do
    case "$line" in
      "worktree "*) ;;
      *) continue ;;
    esac
    wt="$(canon_dir "${line#worktree }")"
    if [ -n "$wt" ] && [ "$wt" = "$root" ]; then
      trusted=1
      break
    fi
  done < <(git -C "$proj" worktree list --porcelain 2>/dev/null)
fi
[ "$trusted" -eq 1 ] || exit 0

script="$root/.claude/skills/memory-note/scripts/memory.sh"
[ -f "$script" ] || exit 0

out="$(cd "$root" 2>/dev/null && bash "$script" check "$scope" 2>&1)"
rc=$?
[ "$rc" -eq 0 ] && exit 0

if printf '%s\n' "$out" | grep -Eq '^(OVER|LINK|FORMAT) '; then
  printf 'N1: memory note %s fails the note check:\n%s\nRebuild it in shape and under the cap through .claude/skills/memory-note/SKILL.md (steps 2-4).\n' \
    "$scope" "$out" >&2
  exit 2
fi
exit 0
