"""Stop / SubagentStop hook: an agent that changed <docs>/prd, <docs>/adr, <docs>/bdr, <docs>/cir or
<docs>/OVERVIEW.md cannot finish while the decision graph has errors (.claude/rules/salvia/docs/
docs-prd-records.md, docs-adr-records.md, docs-bdr-records.md, docs-cir-records.md, docs-overview.md).

Runs the decision-records check only when <docs>/prd, <docs>/adr, <docs>/bdr, <docs>/cir or <docs>/OVERVIEW.md differ from the merge base with
origin/<default_branch>, or have uncommitted or untracked changes. The check includes, without fetching,
a number of the working tree that another worktree or local or remote-tracking branch uses for a
different record. On errors it blocks the stop
(exit 2, the errors on stderr). The same agent is blocked at most MAX_BLOCKS times per session;
after that the stop goes through and the user sees a warning, so an agent that cannot fix the
graph never loops. <docs> and the project are resolved as in decision_graph.py.
"""
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

PACK = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PACK / "skills" / "decision-records" / "scripts"))
import decision_graph  # noqa: E402

MAX_BLOCKS = 3


def git(root, *args):
    r = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, encoding="utf-8", errors="replace")
    return r.stdout if r.returncode == 0 else None


def graph_touched(root, paths):
    if git(root, "status", "--porcelain", "--untracked-files=all", "--", *paths):
        return True
    branch = "main"
    try:
        branch = json.loads((root / ".claude" / "salvia.json").read_text(encoding="utf-8")).get("default_branch") or branch
    except (OSError, ValueError, AttributeError):
        pass
    base = git(root, "merge-base", "HEAD", f"origin/{branch}")
    return bool(base and git(root, "diff", "--name-only", base.strip(), "HEAD", "--", *paths))


def counter_path(event):
    key = f"{event.get('session_id', '')}|{event.get('agent_id') or 'main'}"
    name = "decision-graph-gate-" + hashlib.sha256(key.encode()).hexdigest()[:16]
    return Path(os.environ.get("DECISION_GRAPH_GATE_STATE", tempfile.gettempdir())) / name


def main():
    try:
        event = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        event = {}
    if not isinstance(event, dict):
        event = {}
    root = decision_graph.project_root()
    docs = decision_graph.docs_rel(root)
    counter = counter_path(event)
    if not graph_touched(root, [f"{docs}/prd", f"{docs}/adr", f"{docs}/bdr", f"{docs}/cir", f"{docs}/OVERVIEW.md"]):
        counter.unlink(missing_ok=True)
        return 0
    errors, _ = decision_graph.check(root)
    errors += decision_graph.collisions(root)
    if not errors:
        counter.unlink(missing_ok=True)
        return 0
    count = int(counter.read_text(encoding="utf-8")) if counter.is_file() else 0
    listing = "\n".join(f"- {e}" for e in errors[:20])
    if count >= MAX_BLOCKS:
        counter.unlink(missing_ok=True)
        print(json.dumps({"systemMessage": f"decision graph still has {len(errors)} error(s) after "
                                           f"{MAX_BLOCKS} attempts; stopping anyway.\n{listing}"}))
        return 0
    counter.write_text(str(count + 1), encoding="utf-8", newline="\n")
    types = decision_graph.records(root)[0]
    dirs = ", ".join(f"{docs}/{k}" for k in ("prd", "adr", "bdr", "cir") if k in types or k == "cir")
    sys.stderr.write(f"The decision graph ({dirs}) has {len(errors)} error(s). Fix them before "
                     f"finishing ({decision_graph.rules(root)}); re-check with `python3 {decision_graph.SCRIPTS}/"
                     "decision_graph.py`. If the fix needs a decision you do not own, say so in your report.\n"
                     f"{listing}\n")
    return 2


if __name__ == "__main__":
    for _stream in (sys.stdin, sys.stdout, sys.stderr):  # the locale's code page on Windows
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8")
    sys.exit(main())
