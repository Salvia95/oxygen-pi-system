#!/usr/bin/env bash
# SubagentStart (matcher Explore|Plan): inject personal-data.md into the built-in Explore and Plan
# agents, which load no CLAUDE.md and no unscoped rule. Every other agent loads the rule itself.
#
# The rule is read at run time from the project-side link `.claude/rules/salvia/core/`, so this
# hook holds no copy of its text. A missing or unreadable rule, another agent, or bad input:
# no output. Never blocks: every failure path exits 0.
# Regression cases: python3 packs/core/hooks/tests/inject-personal-data.cases.py (from the repo root).
set -uo pipefail

PROJ="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "$0")/../../../.." && pwd)}"  # hooks live at <project>/.salvia/packs/core/hooks

# shellcheck source=./_lib.sh
. "$(dirname "$0")/_lib.sh" 2>/dev/null || exit 0
_hook_resolve_python || exit 0

# -I: isolated mode, so a module in the session's working directory cannot shadow the stdlib.
"$HOOK_PY" -I -X utf8 -c '
import json, os, sys

proj = sys.argv[1]
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
if not isinstance(d, dict) or d.get("hook_event_name") != "SubagentStart":
    sys.exit(0)
if d.get("agent_type") not in ("Explore", "Plan"):
    sys.exit(0)

rel = ".claude/rules/salvia/core/personal-data.md"
try:
    with open(os.path.join(proj, rel), encoding="utf-8") as f:
        text = f.read(16384)
except (OSError, ValueError):
    sys.exit(0)
body = text.split("\n---\n", 1)[0].strip()   # drop the footer about where the rule lives
if not body:
    sys.exit(0)
ctx = ("This project binds every agent, you included, to the rule below (`%s`). "
       "It governs what you read, output and report.\n\n%s" % (rel, body))
sys.stdout.write(json.dumps({"hookSpecificOutput": {"hookEventName": "SubagentStart",
                                                     "additionalContext": ctx}}, ensure_ascii=True))
' "$PROJ" 2>/dev/null || true
exit 0
