"""Rules for guard-acceptance-first.sh. Reads the PreToolUse JSON on stdin.

Exit 1 with a message on stdout when the call must be blocked, 0 otherwise.
  A1  an Agent/Task dispatch of a planner, implementer or dba whose prompt names an enhance-loop
      session dir (.claude/pipeline-state/<YYYYMMDD-HHMMSS>-<hex4>/) that holds task-spec.md
      and no acceptance-tests.md
A session dir that does not exist, an archived one, or one without task-spec.md is not judged.
"""
import json
import os
import re
import sys

SESSION = re.compile(r"((?:[A-Za-z]:)?[^\s\"'`<>()]*?)\.claude/pipeline-state/(\d{8}-\d{6}-[0-9a-f]{4})(?![0-9A-Za-z-])")
ROLE = re.compile(r"(?:.+-(?:implementer|dba)|domain-planner)")


def main():
    try:
        data = json.loads(sys.stdin.buffer.read().decode("utf-8", "replace"))
    except ValueError:
        return 0
    if data.get("tool_name") not in ("Agent", "Task"):
        return 0
    inp = data.get("tool_input") or {}
    role = inp.get("subagent_type") or ""
    if not ROLE.fullmatch(role):
        return 0
    base = os.environ.get("CLAUDE_PROJECT_DIR") or data.get("cwd") or os.getcwd()
    missing = []
    for head, sid in SESSION.findall(inp.get("prompt") or ""):
        root = head if os.path.isabs(head) else os.path.join(base, head)
        d = os.path.join(root, ".claude", "pipeline-state", sid)
        if (os.path.isfile(os.path.join(d, "task-spec.md"))
                and not os.path.isfile(os.path.join(d, "acceptance-tests.md")) and sid not in missing):
            missing.append(sid)
    if not missing:
        return 0
    print(f"[A1] {role} dispatched for session {', '.join(missing)}, which has task-spec.md and no "
          "acceptance-tests.md. Write pipeline-state/acceptance-tests.md first "
          "(enhance-loop 1-D, .claude/skills/enhance-loop/references/acceptance-tests-schema.md), "
          "then dispatch again.")
    return 1


sys.exit(main())
