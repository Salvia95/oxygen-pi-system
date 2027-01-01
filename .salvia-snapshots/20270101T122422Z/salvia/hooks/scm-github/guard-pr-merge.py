"""Rules for guard-pr-merge.sh. Reads the PreToolUse JSON on stdin.

Exit 0: nothing to report. Exit 1: one violation line per rule, then the remedy, on stdout.
Exit 3: core's lexer was not found. Any parse problem exits 0 (fail-open), matching guard-broad-kill.py.

  M1  gh pr merge               (except --help / -h / --disable-auto)
  M2  gh api ... pulls/<n>/merge with method PUT
  M3  gh api graphql with a mergePullRequest / enablePullRequestAutoMerge mutation

The command is read through the shell lexing in core's guard-broad-kill.py, loaded from the
nearest ancestor that holds it or from the project's .salvia/packs, never copied: quoted text,
comments and quoted-delimiter heredoc bodies never count as code, while command substitutions,
`bash -c` scripts and `eval` do.
"""
import importlib.util
import json
import os
import re
import sys

PULL_MERGE_RE = re.compile(r"(^|/)pulls/[^/]+/merge/?$")
GRAPHQL_MERGE_RE = re.compile(r"\b(mergePullRequest|enablePullRequestAutoMerge)\b")
NON_MERGE_FLAGS = {"--help", "-h", "--disable-auto"}
SCRIPT = ".claude/skills/github-scm/scripts/git-merge-pr.sh"
MESSAGES = {
    "M1": "`gh pr merge` skips the pre-merge check.",
    "M2": "`gh api` PUT on pulls/<n>/merge skips the pre-merge check.",
    "M3": "`gh api graphql` merge mutation skips the pre-merge check.",
}
REMEDY = ("Merge only through `bash %s <pr-number>` — it runs the project's "
          "`scm.merge_check` from .claude/salvia.json first. On MERGE-CHECK: REFUSE, satisfy "
          "the check on the PR head tree, then retry." % SCRIPT)


def find_lexer():
    """core/hooks/guard-broad-kill.py in the nearest ancestor, or in its .salvia/packs; None if absent.

    At each level the project's checkout (.salvia/packs) wins over a core/hooks/ of the directory
    itself, so a project file never stands in for salvia's lexer.
    """
    here = os.path.dirname(os.path.realpath(__file__))
    while True:
        for packs in (os.path.join(here, ".salvia", "packs"), here):
            path = os.path.join(packs, "core", "hooks", "guard-broad-kill.py")
            if os.path.isfile(path):
                return path
        if os.path.dirname(here) == here:
            return None
        here = os.path.dirname(here)


def load_lexer(path):
    spec = importlib.util.spec_from_file_location("guard_broad_kill", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.commands


def method_put(words):
    for k, w in enumerate(words):
        if w in ("-X", "--method") and k + 1 < len(words) and words[k + 1].upper() == "PUT":
            return True
        if w.upper() in ("-XPUT", "--METHOD=PUT"):
            return True
    return False


def gh_rules(words):
    positional = [w for w in words if not w.startswith("-")]
    if positional[:2] == ["pr", "merge"]:
        return [] if any(w in NON_MERGE_FLAGS for w in words) else ["M1"]
    if positional[:1] != ["api"]:
        return []
    found = []
    if method_put(words) and any(PULL_MERGE_RE.search(w) for w in positional[1:]):
        found.append("M2")
    if "graphql" in positional[1:2] and any(GRAPHQL_MERGE_RE.search(w) for w in words):
        found.append("M3")
    return found


def violations(cmd, commands):
    found = []
    for pipe in commands(cmd):
        for name, args, _ in pipe:
            if name != "gh":
                continue
            for rule in gh_rules([w for w, _ in args]):
                if rule not in found:
                    found.append(rule)
    return found


def main():
    try:
        d = json.load(sys.stdin)
    except Exception:
        return 0
    if not isinstance(d, dict) or d.get("tool_name") != "Bash":
        return 0
    ti = d.get("tool_input") or {}
    if not isinstance(ti, dict):
        return 0
    cmd = ti.get("command") or ""
    if not isinstance(cmd, str):
        return 0
    path = find_lexer()
    if path is None:
        return 3
    try:
        found = violations(cmd, load_lexer(path))
    except Exception:
        return 0
    if not found:
        return 0
    lines = ["pr-merge %s: %s" % (r, MESSAGES[r]) for r in sorted(found)]
    sys.stdout.write("\n".join(lines + [REMEDY]) + "\n")
    return 1


if __name__ == "__main__":
    for _stream in (sys.stdin, sys.stdout, sys.stderr):  # the locale's code page on Windows
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8")
    sys.exit(main())
