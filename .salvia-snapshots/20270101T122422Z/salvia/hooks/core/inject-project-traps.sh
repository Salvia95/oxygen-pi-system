#!/usr/bin/env bash
# SubagentStart: name the project-traps files of the starting agent and of the skills its
# frontmatter `skills:` preloads, as additionalContext (traps-docs.md §Unit traps).
#
# A project-traps file is `.claude/{agents,skills}/<name>/references/project-traps.md`, a project
# file beside the links sync installs. Only files that exist are named; none, no output. Never
# blocks: every failure path exits 0 with no output.
set -uo pipefail

PROJ="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "$0")/../../../.." && pwd)}"  # hooks live at <project>/.salvia/packs/core/hooks

# shellcheck source=./_lib.sh
. "$(dirname "$0")/_lib.sh" 2>/dev/null || exit 0
_hook_resolve_python || exit 0

# -I: isolated mode, so a module in the session's working directory cannot shadow the stdlib.
"$HOOK_PY" -I -X utf8 -c '
import json, os, re, sys

proj = sys.argv[1]
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
if not isinstance(d, dict) or d.get("hook_event_name") != "SubagentStart":
    sys.exit(0)
agent = d.get("agent_type")
if not isinstance(agent, str) or not NAME.fullmatch(agent) or agent == "main":
    sys.exit(0)

claude = os.path.join(proj, ".claude")

def traps(kind, name):
    rel = ".claude/%s/%s/references/project-traps.md" % (kind, name)
    return rel if os.path.isfile(os.path.join(proj, rel)) else None

def preloaded(agent):
    """The `skills:` list of the agent file, flat or in its directory."""
    for rel in (agent + ".md", os.path.join(agent, agent + ".md")):
        try:
            with open(os.path.join(claude, "agents", rel), encoding="utf-8") as f:
                text = f.read(65536)
        except (OSError, ValueError):
            continue
        m = re.match(r"---\n(.*?)\n---\n", text, re.S)
        if not m:
            return []
        out, inside = [], False
        for line in m.group(1).splitlines():
            if re.match(r"skills:\s*$", line):
                inside = True
            elif inside and re.match(r"\s+-\s+", line):
                s = line.split("-", 1)[1].strip().strip("\"\x27")
                if NAME.fullmatch(s):
                    out.append(s)
            elif inside:
                inside = False
            m2 = re.match(r"skills:\s*\[(.*)\]\s*$", line)
            if m2:
                out += [s.strip().strip("\"\x27") for s in m2.group(1).split(",")
                        if NAME.fullmatch(s.strip().strip("\"\x27"))]
        return out
    return []

found = [traps("agents", agent)] + [traps("skills", s) for s in preloaded(agent)]
found = [f for f in dict.fromkeys(found) if f]
if not found:
    sys.exit(0)
text = ("Project traps: how your agent or a skill it preloads misbehaves in this project. Before acting, "
        "read the sections whose situation matches the work:\n" + "\n".join("- `%s`" % f for f in found))
sys.stdout.write(json.dumps({"hookSpecificOutput": {"hookEventName": "SubagentStart",
                                                     "additionalContext": text}}, ensure_ascii=True))
' "$PROJ" 2>/dev/null || true
exit 0
