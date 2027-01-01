"""Rules for guard-commit-policy.sh. Reads the PreToolUse JSON on stdin.

When `.claude/salvia.json` sets `"policy": {"commits": "user"}`, a Bash command that commits, pushes,
tags, creates or merges a pull request, or creates a release gets a permission decision of "ask":
Claude Code shows the user that one command and runs it only on their approval. Prints the hook JSON
on stdout and exits 0; prints nothing when the policy is at its default or the command does none of these.
  C1  git commit
  C2  git push
  C3  git tag that creates or deletes a tag (listing is not asked)
  C4  gh pr create / gh pr merge
  C5  gh release create / gh release edit / gh release delete
  C6  gh api writing to pulls, merges, releases or git refs
  C7  salvia-sync --update (it moves the pinned salvia, as a `git pull` of the submodule would) and
      salvia-sync --propose without --validate (it pushes a proposal branch to salvia)
  C0  a shell that reads its script from stdin (`… | bash`, `bash <<<…`), or a command that cannot be parsed
C1 covers the subcommands that make or move commits: commit, merge, cherry-pick, revert, am, pull, rebase,
commit-tree, update-ref (not their --abort/--quit). Commands are read with a quote-aware lexer (_shell.py),
inside `bash|sh -…c`, `eval`, `env -S` and wrappers (sudo, env, timeout, nohup, xargs, …).
Known limit: a command assembled at run time (variables, interpreter code that spawns git) is not seen;
this guard catches a cooperating agent's slip, not an adversary.
"""
import json
import os
import re
import shlex
import sys

GIT_OPTS_WITH_ARG = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"}
GH_OPTS_WITH_ARG = {"-R", "--repo", "--hostname"}


def policy(proj):
    try:
        cfg = json.load(open(os.path.join(proj, ".claude", "salvia.json"), encoding="utf-8"))
    except (OSError, ValueError):
        return "agent"
    return ((cfg.get("policy") or {}).get("commits")) or "agent"


sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _shell  # noqa: E402

COMMITTING = {"commit": "C1 git commit", "merge": "C1 git merge", "cherry-pick": "C1 git cherry-pick",
              "revert": "C1 git revert", "am": "C1 git am", "pull": "C1 git pull", "rebase": "C1 git rebase",
              "commit-tree": "C1 git commit-tree", "update-ref": "C1 git update-ref", "push": "C2 git push"}
NOT_COMMITTING = {"--abort", "--quit", "--skip", "--show-current-patch"}


def gh_method(g):
    for k, a in enumerate(g):
        if a in ("-X", "--method") and k + 1 < len(g):
            return g[k + 1].upper()
        m = re.fullmatch(r"(?:-X|--method=)(\w+)", a)
        if m:
            return m.group(1).upper()
    return ""


def acts(cmd):
    hits = []
    for words, _ in _shell.commands(cmd):
        if words is None:
            hits.append("C0 a command that cannot be parsed")
            continue
        if not words:
            continue
        if words[0] == _shell.STDIN_SHELL:
            hits.append("C0 a shell reading its script from stdin")
            continue
        prog = os.path.basename(words[0])
        sync = any(os.path.basename(w) in ("salvia-sync.sh", "salvia_sync.py") for w in words)
        if sync and any(w == "--update" or w.startswith("--update=") for w in words):
            hits.append("C7 salvia-sync --update")
        elif sync and any(w == "--propose" or w.startswith("--propose=") for w in words) \
                and "--validate" not in words:
            hits.append("C7 salvia-sync --propose")
        elif prog == "git":
            sub, rest = _shell.git_sub(words)
            if sub in COMMITTING and not (set(rest) & NOT_COMMITTING):
                hits.append(COMMITTING[sub])
            elif sub == "tag" and rest and not any(a in ("-l", "--list", "-v", "--verify", "-n") or a.startswith("--contains")
                                                   or a.startswith("--points-at") for a in rest):
                hits.append("C3 git tag")
        elif prog == "gh":
            g = list(words[1:])
            pos, i = [], 0
            while i < len(g):
                if g[i] in GH_OPTS_WITH_ARG or g[i] in ("-X", "--method", "-f", "-F", "--field", "--raw-field", "--input", "-H", "--jq", "-q"):
                    i += 2
                    continue
                if not g[i].startswith("-"):
                    pos.append(g[i])
                i += 1
            if len(pos) >= 2 and pos[0] == "pr" and pos[1] in ("create", "merge"):
                hits.append(f"C4 gh pr {pos[1]}")
            elif len(pos) >= 2 and pos[0] == "release" and pos[1] in ("create", "edit", "delete"):
                hits.append(f"C5 gh release {pos[1]}")
            elif pos and pos[0] == "api":
                text = " ".join(g)
                if len(pos) > 1 and pos[1] == "graphql":
                    if re.search(r"\bmutation\b", text):
                        hits.append("C6 gh api graphql mutation")
                    continue
                method = gh_method(g)
                writes = method in ("POST", "PUT", "PATCH", "DELETE") or (
                    not method and any(a in ("-f", "-F", "--field", "--raw-field", "--input") for a in g))
                path = " ".join(pos[1:])
                if writes and re.search(r"/pulls(/\d+/merge)?\b|/merges\b|/releases\b|/git/(refs|tags|commits)\b", path):
                    hits.append("C6 gh api write to pulls/merges/releases/git refs")
    return hits


def main():
    try:
        data = json.load(sys.stdin)
    except ValueError:
        return 0
    if data.get("tool_name") != "Bash":
        return 0
    proj = os.environ.get("CLAUDE_PROJECT_DIR") or data.get("cwd") or os.getcwd()
    if policy(proj) != "user":
        return 0
    hits = acts((data.get("tool_input") or {}).get("command", ""))
    if not hits:
        return 0
    reason = (f"guard-commit-policy: this project's policy is commits: user ({', '.join(hits)}). "
              f"Approve only if you asked for exactly this.")
    if os.environ.get("HOOK_MODE") == "advisory":
        sys.stderr.write(f"(advisory) {reason}\n")
        return 0
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "ask",
                                             "permissionDecisionReason": reason}}))
    return 0


if __name__ == "__main__":
    for _stream in (sys.stdin, sys.stdout, sys.stderr):  # the locale's code page on Windows
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8")
    sys.exit(main())
