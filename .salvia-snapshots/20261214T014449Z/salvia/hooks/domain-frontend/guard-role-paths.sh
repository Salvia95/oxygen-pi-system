#!/usr/bin/env bash
# PreToolUse hook (Write|Edit|MultiEdit|NotebookEdit): keep the frontend designer and implementer
# inside their own files. Usage: guard-role-paths.sh <designer|implementer>
#
# Bound through this pack's pack.json `roles.<role>.hooks` into the frontmatter of the designer
# and implementer salvia-sync generates for a workspace whose `domain` is `frontend`, so it runs
# only for those agents. The ownership split is the view-contract skill
# (.claude/skills/view-contract/SKILL.md §Ownership). The defaults are the bundle's file names in the
# workspace's stack binding (contract, fixtures, stories — domain-frontend rule §Stack binding); the
# project adds globs per workspace under `frontend.ownership.<workspace>` in .claude/salvia.json.
#
# - implementer: blocked on a designer-owned file (binding defaults + `designer` globs).
# - designer: blocked on an implementer-owned file (`implementer` globs; no defaults).
# - A workspace that sets "designer": false is not guarded; a file outside every frontend
#   workspace is not this hook's concern.
#
# Modes (HOOK_MODE): blocking (default) | advisory (print, exit 0) | off (exit 0).
# Reads the tool's file path only: a path a Bash command builds is not seen
# (.claude/rules/salvia/core/salvia-system.md §Hooks).
set -u

MODE="${HOOK_MODE:-blocking}"
[ "$MODE" = "off" ] && exit 0
ROLE="${1:-}"
case "$ROLE" in
  designer|implementer) ;;
  *) echo "guard-role-paths: unknown role '$ROLE' — expected designer or implementer; check skipped" >&2; exit 0 ;;
esac

# shellcheck source=../../core/hooks/_lib.sh
. "$(dirname "$0")/../../core/hooks/_lib.sh"
hook_parse || exit 0

case "$HOOK_TOOL_NAME" in
  Write|Edit|MultiEdit|NotebookEdit) ;;
  *) exit 0 ;;
esac
FILE="$HOOK_TOOL_FILE_PATH"
[ -n "$FILE" ] || exit 0
ROOT="$(hook_project_root)"
[ -n "$ROOT" ] || exit 0
ROOT="$(realpath -m -- "$ROOT" 2>/dev/null || printf '%s' "$ROOT")"
CFG="$ROOT/.claude/salvia.json"
[ -f "$CFG" ] || exit 0
case "$FILE" in
  /*) ABS="$FILE" ;;
  *) ABS="$ROOT/$FILE" ;;
esac
ABS="$(realpath -m -- "$ABS" 2>/dev/null || printf '%s' "$ABS")"

if ! _hook_resolve_python; then
  echo "guard-role-paths: no python found; ownership of $FILE not checked" >&2
  exit 0
fi

MSG="$("$HOOK_PY" -I -c '
import json, os, re, sys
cfg_path, root, abs_path, role, scripts = sys.argv[1:6]
sys.path.insert(0, scripts)
import binding

def glob_re(g):
    out, i = "", 0
    while i < len(g):
        if g.startswith("**/", i):
            out += "(?:.*/)?"; i += 3
        elif g.startswith("**", i):
            out += ".*"; i += 2
        elif g[i] == "*":
            out += "[^/]*"; i += 1
        elif g[i] == "?":
            out += "[^/]"; i += 1
        else:
            out += re.escape(g[i]); i += 1
    return re.compile(out + r"\Z")

try:
    cfg = json.load(open(cfg_path, encoding="utf-8"))
except Exception:
    sys.exit(0)
best = None
for name, ws in (cfg.get("workspaces") or {}).items():
    if not isinstance(ws, dict) or ws.get("domain") != "frontend" or not isinstance(ws.get("path"), str):
        continue
    p = ws["path"].strip("/")
    while p.startswith("./"):
        p = p[2:]
    base = os.path.normpath(os.path.join(root, p)) if p not in ("", ".") else root
    if (abs_path + "/").startswith(base.rstrip("/") + "/") and (best is None or len(base) > len(best[2])):
        best = (name, ws, base)
if best is None:
    sys.exit(0)
name, ws, base = best
if ws.get("designer") is False:
    sys.exit(0)
rel = os.path.relpath(abs_path, base)
try:
    _, _, b = binding.resolve(cfg, name)
    defaults = ["**/" + p.replace("{view}", "*") for p in [b["contract"], *b["fixtures"], *b["stories"]]]
except binding.BindingError as e:
    print(f"NOTE\t{name}\t{e}")
    defaults = []
own = ((cfg.get("frontend") or {}).get("ownership") or {}).get(name) or {}
def globs(key):
    v = own.get(key) or []
    return [g for g in v if isinstance(g, str)] if isinstance(v, list) else []
if role == "implementer":
    owner, pats = "designer", defaults + globs("designer")
else:
    owner, pats = "implementer", globs("implementer")
hit = next((g for g in pats if glob_re(g).match(rel)), None)
if hit:
    print(f"{name}\t{rel}\t{owner}\t{hit}")
 ' "$CFG" "$ROOT" "$ABS" "$ROLE" "$(dirname "$0")/../skills/view-contract/scripts" 2>/dev/null)"

if [ "${MSG%%$'\t'*}" = "NOTE" ]; then
  echo "guard-role-paths: ${MSG#NOTE$'\t'} — only the frontend.ownership globs are guarded" | head -1 >&2
  MSG="$(printf '%s\n' "$MSG" | sed -n '2p')"
fi
[ -n "$MSG" ] || exit 0
IFS=$'\t' read -r WS REL OWNER GLOB <<<"$MSG"
{
  echo "guard-role-paths: $REL in frontend workspace '$WS' is the $OWNER's (matches \`$GLOB\`; .claude/skills/view-contract/SKILL.md §Ownership)."
  if [ "$ROLE" = "implementer" ]; then
    echo "Do not edit it. Report what the view or its contract needs as a CONTRACT-REQUEST line (view-contract §Report lines); the orchestrator sends it to the designer."
  else
    echo "Do not edit it. Put the data or action the screen needs in the view contract and report it for the implementer under Not done."
  fi
} >&2
[ "$MODE" = "advisory" ] && exit 0
exit 2
