"""Rules for guard-irreversible.sh. Reads the PreToolUse JSON on stdin.

Exit 0: allowed. Exit 1: one violation line, then the remedy, on stdout.
  P1  git push --force / -f (alone or in a short-option cluster)
  P2  git push of a `+<refspec>`, or --mirror
  P3  git push --force-with-lease / --force-if-includes whose target is main, master or the
      project's default_branch, or cannot be told (--all, a detached HEAD, an unreadable refspec)
  P4  git push that deletes a remote ref (--delete, -d, `:<ref>`)
  D1  a recursive delete (rm -r/-R/--recursive, find -delete or -exec rm, cmd rmdir /s,
      PowerShell Remove-Item -Recurse) of a target outside the safe list
Safe list for D1: under /tmp, $TMPDIR, $TEMP or $TMP (the shell script passes every spelling of
those roots in SALVIA_TMP_ROOTS) or ~/.cache; inside the project, a path with a regenerable
build-output directory among its components (REGENERABLE) and no `.git`, a pipeline session dir
under .claude/pipeline-state/, and .git/modules/.salvia (removing salvia always works). A target that is a bare variable, `~`,
a command substitution or comes from xargs/stdin cannot be told and is blocked.
Relative targets resolve against the call's cwd, following `cd <literal dir>` within the command.
A command the lexer cannot read is allowed. Known limit: deletes inside interpreter code
(shutil.rmtree, fs.rmSync) and paths built at run time are not seen (see _shell.py).
"""
import json
import os
import posixpath
import re
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _shell  # noqa: E402

REGENERABLE = {"node_modules", "target", "dist", "build", ".next", ".nuxt", ".svelte-kit", "__pycache__",
               ".pytest_cache", ".mypy_cache", ".ruff_cache", ".turbo", ".parcel-cache", "coverage",
               ".gradle", ".tox", ".nyc_output"}
PROTECTED_BRANCHES = {"main", "master"}
PUSH_OPTS_WITH_ARG = {"--repo", "-o", "--push-option", "--receive-pack", "--exec", "--signed"}
REMEDY = {
    "P": "Rewrite only your own feature branch, with `git push --force-with-lease`; a default or "
         "release branch is never rewritten or deleted by an agent. Deleting a remote branch is the "
         "user's act: ask them.",
    "D": "Delete recursively only under /tmp, $TMPDIR or ~/.cache, or a build-output directory inside the project "
         "(" + ", ".join(sorted(REGENERABLE)) + "), named by a literal path. Anything else is the user's "
         "act: name the path and ask them. Remove a single file with plain `rm <file>`.",
}


def drive_form(p):
    """`/c/x` → `c:/x` so a Git Bash path compares with a Windows one; lowercase on a drive path."""
    p = p.replace("\\", "/")
    m = re.match(r"^/([a-zA-Z])(/|$)", p)
    if m and DRIVE_PATHS:
        p = f"{m.group(1)}:/" + p[3:]
    if re.match(r"^[a-zA-Z]:/", p):
        p = p.lower()
    return p


def clean(p):
    p = drive_form(p)
    if not p:
        return p
    head = p[:3] if re.match(r"^[a-z]:/", p) else ""
    rest = posixpath.normpath("/" + p[len(head):]) if head else posixpath.normpath(p)
    return head + rest.lstrip("/") if head else rest


def under(path, root):
    return bool(root) and (path == root or path.startswith(root.rstrip("/") + "/"))


def resolve(target, cwd):
    """An absolute, normalized path for `target`, or None when it cannot be told."""
    t = target.replace("\\", "/")
    for var in ("~", "$HOME", "${HOME}", "$TMPDIR", "${TMPDIR}", "$TEMP", "${TEMP}", "$TMP", "${TMP}"):
        if t == var or t.startswith(var + "/"):
            name = "HOME" if var == "~" else var.strip("${}")
            root = os.environ.get(name)
            if not root:
                return None
            t = root.replace("\\", "/") + t[len(var):]
            break
    if "$" in t or "`" in t or t.startswith("~") or not t:
        return None
    if t.startswith("/") or re.match(r"^[a-zA-Z]:/", t):
        return clean(t)
    if not cwd:
        return None
    return clean(cwd.rstrip("/") + "/" + t)


def safe_delete(target, cwd, proj, tmp_roots):
    """None when deleting `target` recursively is allowed, else why it is not."""
    path = resolve(target, cwd)
    if path is None:
        return f"`{target}` cannot be resolved to a literal path"
    if any(under(path, r) and path != r for r in tmp_roots):
        return None
    home = clean(os.environ.get("HOME") or "")
    if home and under(path, home + "/.cache") and path != home + "/.cache":
        return None
    if proj and under(path, proj) and path != proj:
        rel = path[len(proj.rstrip("/")) + 1:]
        parts = rel.split("/")
        if ".git" not in parts and any(c in REGENERABLE for c in parts):
            return None
        if under(rel, ".git/modules/.salvia") or (under(rel, ".claude/pipeline-state") and rel != ".claude/pipeline-state"):
            return None
    return f"`{target}` is outside the safe list"


def rm_targets(words):
    """(recursive?, targets) of an rm call."""
    rec, targets, opts = False, [], True
    for a in words[1:]:
        if opts and a == "--":
            opts = False
        elif opts and a.startswith("--"):
            rec = rec or a == "--recursive"
        elif opts and a.startswith("-") and len(a) > 1:
            rec = rec or "r" in a[1:] or "R" in a[1:]
        else:
            targets.append(a)
    return rec, targets


def find_delete_targets(words):
    """The start paths of a find that deletes (-delete, -exec/-execdir rm), else None."""
    deletes = "-delete" in words or any(
        a in ("-exec", "-execdir", "-ok", "-okdir") and i + 1 < len(words)
        and os.path.basename(words[i + 1]) in ("rm", "rmdir", "shred", "unlink")
        for i, a in enumerate(words))
    if not deletes:
        return None
    starts = []
    for a in words[1:]:
        if a in ("-H", "-L", "-P") and not starts:
            continue
        if a.startswith("-") or a in ("(", "!", ")"):
            break
        starts.append(a)
    return starts or ["."]


def windows_recursive_delete(words):
    prog = os.path.basename(words[0]).lower()
    text = " ".join(words[1:]).lower()
    if prog in ("cmd", "cmd.exe") and re.search(r"\b(rmdir|rd)\b", text) and re.search(r"/s\b", text):
        return True
    if prog in ("powershell", "powershell.exe", "pwsh", "pwsh.exe") and "remove-item" in text \
            and re.search(r"-r(ecurse)?\b", text):
        return True
    return False


def git_out(cwd, *args):
    try:
        r = subprocess.run(["git", "-C", cwd or ".", *args], capture_output=True, text=True, timeout=3, encoding="utf-8", errors="replace")
    except (OSError, subprocess.SubprocessError):
        return ""
    return r.stdout.strip() if r.returncode == 0 else ""


def default_branch(proj):
    try:
        with open(os.path.join(proj, ".claude", "salvia.json"), encoding="utf-8") as f:
            v = json.load(f).get("default_branch")
    except (OSError, ValueError, AttributeError):
        return None
    return v if isinstance(v, str) else None


def check_push(args, cwd, protected):
    """(rule, what) for a `git push` with these args, or None."""
    force = lease = delete = everything = False
    pos, i = [], 0
    while i < len(args):
        a = args[i]
        if a in ("--force", "-f"):
            force = True
        elif a.startswith("--force-with-lease") or a == "--force-if-includes":
            lease = True
        elif a in ("--delete", "-d"):
            delete = True
        elif a == "--mirror":
            return "P2", "`git push --mirror` overwrites and deletes every remote ref"
        elif a in ("--all", "--branches"):
            everything = True
        elif a in PUSH_OPTS_WITH_ARG:
            i += 1
        elif a.startswith("--"):
            pass
        elif a.startswith("-") and len(a) > 1:
            force = force or "f" in a[1:]
            delete = delete or "d" in a[1:]
        else:
            pos.append(a)
        i += 1
    refspecs = pos[1:]
    if force:
        return "P1", "`git push --force` overwrites the remote branch without checking what it holds"
    if any(r.startswith("+") for r in refspecs):
        return "P2", "a `+<refspec>` force-pushes that ref"
    if delete or any(r.startswith(":") for r in refspecs):
        return "P4", "the push deletes a remote ref"
    if not lease:
        return None
    if everything:
        return "P3", "`--force-with-lease --all` may rewrite a default branch"
    dsts = []
    for r in refspecs or ["HEAD"]:
        dst = r.split(":", 1)[1] if ":" in r else r
        if dst == "HEAD":
            dst = git_out(cwd, "symbolic-ref", "--short", "-q", "HEAD")
            if not dst:
                return "P3", "`--force-with-lease` from a detached HEAD: its target branch cannot be told"
        dsts.append(dst[len("refs/heads/"):] if dst.startswith("refs/heads/") else dst)
    hit = sorted(d for d in dsts if d in protected)
    if hit:
        return "P3", f"`--force-with-lease` rewrites {', '.join(hit)}, a default branch"
    return None


def main():
    try:
        data = json.load(sys.stdin)
    except ValueError:
        return 0
    if data.get("tool_name") != "Bash":
        return 0
    cmd = (data.get("tool_input") or {}).get("command", "")
    proj_raw = os.environ.get("CLAUDE_PROJECT_DIR") or data.get("cwd") or os.getcwd()
    global DRIVE_PATHS
    DRIVE_PATHS = bool(re.match(r"^[a-zA-Z]:[\\/]", proj_raw)) or os.name == "nt"
    proj = clean(proj_raw)
    cwd = clean(data.get("cwd") or proj_raw)
    tmp_roots = [clean(r) for r in (os.environ.get("SALVIA_TMP_ROOTS") or "").split("\n") if r.strip()]
    tmp_roots += [clean(r) for r in ("/tmp", os.environ.get("TMPDIR"), os.environ.get("TEMP"),
                                     os.environ.get("TMP")) if r]
    tmp_roots = [r for r in tmp_roots if r and r != "/" and not re.fullmatch(r"[a-z]:/?", r)]
    protected = set(PROTECTED_BRANCHES)
    db = default_branch(proj_raw)
    if db:
        protected.add(db)
    for words, _redir in _shell.commands(cmd):
        if words is None:
            return 0
        if not words:
            continue
        prog = os.path.basename(words[0])
        if prog == "cd":
            dest = next((a for a in words[1:] if not a.startswith("-")), "")
            nxt = resolve(dest, cwd) if dest else None
            cwd = nxt or cwd
            continue
        if prog == _shell.STDIN_SHELL:
            continue
        hit = None
        if prog == "git":
            sub, rest = _shell.git_sub(words)
            if sub == "push":
                gcwd = cwd
                for k, a in enumerate(words[1:], 1):
                    if a == "-C" and k + 1 < len(words):
                        gcwd = resolve(words[k + 1], cwd) or cwd
                found = check_push(rest, gcwd, protected)
                if found:
                    hit = found
        elif prog == "rm":
            rec, targets = rm_targets(words)
            if rec:
                if not targets:
                    hit = ("D1", "`rm -r` whose targets come from stdin or xargs cannot be checked")
                for t in targets:
                    why = safe_delete(t, cwd, proj, tmp_roots)
                    if why:
                        hit = ("D1", f"recursive delete: {why}")
                        break
        elif prog == "find":
            starts = find_delete_targets(words)
            for t in starts or []:
                why = safe_delete(t, cwd, proj, tmp_roots)
                if why:
                    hit = ("D1", f"`find` that deletes: {why}")
                    break
        elif windows_recursive_delete(words):
            hit = ("D1", "a Windows recursive delete (rmdir /s, Remove-Item -Recurse) cannot be checked")
        if hit:
            rule, what = hit
            print(f"guard-irreversible {rule}: {what}.")
            print(REMEDY[rule[0]] + " The rule: .claude/rules/salvia/core/destructive-acts.md.")
            return 1
    return 0


DRIVE_PATHS = False

if __name__ == "__main__":
    for _stream in (sys.stdin, sys.stdout, sys.stderr):  # the locale's code page on Windows
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8")
    sys.exit(main())
