"""Rules for guard-salvia-files.sh. Reads the PreToolUse JSON on stdin.

Exit 0: allowed. Exit 1: one violation line, then the remedy, on stdout.
  F1  a Write/Edit/MultiEdit/NotebookEdit on a file under .salvia/ (also through a symlink into it, or on
      a copy sync made of one in a clone without symlinks: .claude/.salvia-copies.json)
  F2  a Write/Edit/... on a file sync generated (.claude/.salvia-generated.json)
  F3  a settings edit or Bash write that sets disableAllHooks or env HOOK_MODE, or removes salvia's
      hook entries (an edit is judged on the settings JSON it would leave)
  F4  a Bash command that writes, moves or deletes a path under .salvia/ (also through a symlink into it),
      a copy sync made of one, or a generated file
  F5  while .claude/salvia.json sets "policy": {"commits": "user"}: an edit that drops or changes that
      policy; a Bash command that writes, moves or deletes salvia.json (a glob or a bare name after a
      `cd` counts, git worktree commands included); interpreter code that names salvia and writes
Reads never trip a rule. git commands and running a .salvia script are allowed for F1 and F4: they
restore, update, sync and remove salvia (`git submodule …`, `salvia-sync.sh --update`, `git rm -f .salvia`,
`salvia-sync.sh --uninstall`). A command the lexer cannot read is allowed, except under F5 when it names
salvia.json. Known limit: a path built at run time is not seen (see _shell.py).
"""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _shell  # noqa: E402

MARKS = (".salvia/packs/", ".salvia/scripts/salvia-hook.sh", ".claude/hooks/salvia-bootstrap.sh")
SETTINGS = (".claude/settings.json", ".claude/settings.local.json")
EDIT_TOOLS = {"Write", "Edit", "MultiEdit", "NotebookEdit"}
REMEDY = {
    "F1": "Change salvia-agent-system itself, push, then `bash .salvia/scripts/salvia-sync.sh --update` "
          "(.claude/skills/salvia-manage/references/playbook.md#update).",
    "F2": "Change .claude/salvia.json or the pack, then re-run `bash .salvia/scripts/salvia-sync.sh`.",
    "F3": "Salvia's hooks stay registered; the user can turn hooks off for one session with "
          "`claude --settings '{\"disableAllHooks\": true}'` or HOOK_MODE=off, or remove salvia with "
          "`bash .salvia/scripts/salvia-sync.sh --uninstall`.",
}
REMEDY["F4"] = REMEDY["F1"]
REMEDY["F5"] = ("A policy only tightens; relaxing it is the user's change. The user edits .claude/salvia.json "
                "themselves, or turns the guard off for one session with HOOK_MODE=off.")
CONFIG = ".claude/salvia.json"
# Interpreter code that writes a salvia file: a write-mode open of it, or a write/delete call on it.
# Reading it and printing (sys.stdout.write, print, json.dump to stdout) is not a write.
WRITE_CODE = re.compile(
    r"""open\([^)]*salvia[^)]*,\s*['"][^'"]*[wax+]"""
    r"""|salvia[^\n;]{0,120}\.(write_text|write_bytes|unlink|rename|replace|touch)\("""
    r"""|(writeFileSync|appendFileSync|writeFile|appendFile|unlinkSync|rmSync|renameSync|os\.remove|os\.unlink|os\.rename|os\.replace|shutil\.(move|copy\w*))\([^)]*salvia""")


def read(proj, rel_path):
    try:
        return open(os.path.join(proj, rel_path), encoding="utf-8").read()
    except OSError:
        return ""


def commits_policy(text):
    try:
        cfg = json.loads(text)
    except ValueError:
        return None
    return ((cfg.get("policy") or {}).get("commits") or "agent") if isinstance(cfg, dict) else None


def apply_edits(text, edits):
    for e in edits:
        old, new = e.get("old_string", ""), e.get("new_string", "")
        text = text.replace(old, new) if e.get("replace_all") else text.replace(old, new, 1)
    return text


def after_edit(tool, ti, cur):
    if tool == "Write":
        return ti.get("content", "")
    if tool == "MultiEdit":
        return apply_edits(cur, ti.get("edits") or [])
    return apply_edits(cur, [ti])


def generated(proj):
    try:
        raw = json.load(open(os.path.join(proj, ".claude", ".salvia-generated.json"), encoding="utf-8"))
    except (OSError, ValueError):
        return set()
    files = raw.get("files", raw) if isinstance(raw, dict) else {}
    return {k for k in files if not k.startswith("#")} if isinstance(files, dict) else set()


def copies(proj):
    """Project-relative paths of sync's copies: each copied entry and every file in it."""
    try:
        raw = json.load(open(os.path.join(proj, ".claude", ".salvia-copies.json"), encoding="utf-8"))
    except (OSError, ValueError):
        return set()
    recs = raw.get("copies") if isinstance(raw, dict) else None
    out = set()
    for link, rec in (recs.items() if isinstance(recs, dict) else []):
        out.add(link)
        out.update((rec or {}).get("files") or {})
    return out


def is_copy(path, cps):
    return path in cps or any(path.startswith(c + "/") for c in cps)


def marks(text):
    return sum((text or "").count(m) for m in MARKS)


def under_salvia(p):
    return p == ".salvia" or p.startswith(".salvia/")


def via_symlink_into_salvia(path, proj):
    full = os.path.realpath(os.path.join(proj, path))
    root = os.path.realpath(os.path.join(proj, ".salvia"))
    return full == root or full.startswith(root + os.sep)


def settings_change(old_text, new_text):
    """What a settings edit would relax, judged on the JSON when both sides parse."""
    try:
        old, new = json.loads(old_text or "{}"), json.loads(new_text or "{}")
    except ValueError:
        old = new = None
    if isinstance(old, dict) and isinstance(new, dict):
        if new.get("disableAllHooks") is True and old.get("disableAllHooks") is not True:
            return "sets disableAllHooks"
        if (new.get("env") or {}).get("HOOK_MODE") != (old.get("env") or {}).get("HOOK_MODE") \
                and "HOOK_MODE" in (new.get("env") or {}):
            return "sets env HOOK_MODE"
        if marks(json.dumps(new)) < marks(json.dumps(old)):
            return "removes salvia hook entries"
        return None
    if re.search(r'disableAllHooks"?\s*:\s*true', new_text or "") or ("HOOK_MODE" in (new_text or "") and "HOOK_MODE" not in (old_text or "")):
        return "sets disableAllHooks or HOOK_MODE"
    if marks(new_text) < marks(old_text):
        return "removes salvia hook entries"
    return None


def check_edit(ti, tool, proj, gen):
    path = _shell.norm(ti.get("file_path") or ti.get("notebook_path") or "", proj)
    if under_salvia(path) or (path and via_symlink_into_salvia(path, proj)):
        return "F1", f"{tool} on {path}: it lands in .salvia/, the salvia-agent-system submodule"
    if path and is_copy(path, copies(proj)):
        return "F1", f"{tool} on {path}: a copy salvia-sync made of a .salvia/ file in this clone"
    if path in gen:
        return "F2", f"{tool} on {path}: a file salvia-sync generates"
    if path == CONFIG:
        cur = read(proj, CONFIG)
        if commits_policy(cur) == "user" and commits_policy(after_edit(tool, ti, cur)) != "user":
            return "F5", f"{tool} on {CONFIG} drops or changes policy commits: user"
    if path in SETTINGS:
        cur = read(proj, path)
        if tool in ("Edit", "MultiEdit") and not cur:
            new_text = "\n".join(e.get("new_string", "") for e in (ti.get("edits") or [ti]))
            old_text = "\n".join(e.get("old_string", "") for e in (ti.get("edits") or [ti]))
        else:
            new_text, old_text = after_edit(tool, ti, cur), cur
        what = settings_change(old_text, new_text)
        if what:
            return "F3", f"{tool} on {path} {what}"
    return None


def check_bash(cmd, proj, gen):
    locked = commits_policy(read(proj, CONFIG)) == "user"
    cps = copies(proj)
    names_config = "salvia.json" in cmd
    for words, redir in _shell.commands(cmd):
        if words is None:
            if locked and names_config:
                return "F5", "Bash names salvia.json in a command that cannot be parsed"
            return None
        is_git = bool(words) and os.path.basename(words[0]) == "git"
        targets = _shell.writes(words, redir, proj)
        if locked and _shell.matches_any(targets, [CONFIG]):
            return "F5", f"Bash writes salvia.json while policy commits: user is set"
        if any(t in SETTINGS or _shell.matches(t, list(SETTINGS)) for t in targets) and \
                ("disableAllHooks" in cmd or "HOOK_MODE" in cmd):
            return "F3", "Bash writes disableAllHooks or HOOK_MODE into a settings file"
        if locked and names_config or locked and "salvia" in cmd:
            code = _shell.interpreter_code(words)
            if code and WRITE_CODE.search(code):
                return "F5", "interpreter code writes a salvia file while policy commits: user is set"
        if is_git:
            continue
        for t in targets:
            if under_salvia(t) or t in gen or _shell.matches(t, sorted(gen)) and any(c in t for c in "*?[") \
                    or via_symlink_into_salvia(t, proj) or is_copy(t, cps):
                return "F4", f"Bash writes, moves or deletes {t}"
    return None


def main():
    try:
        data = json.load(sys.stdin)
    except ValueError:
        return 0
    tool = data.get("tool_name", "")
    ti = data.get("tool_input") or {}
    proj = os.environ.get("CLAUDE_PROJECT_DIR") or data.get("cwd") or os.getcwd()
    gen = generated(proj)
    if tool in EDIT_TOOLS:
        hit = check_edit(ti, tool, proj, gen)
    elif tool == "Bash":
        hit = check_bash(ti.get("command", ""), proj, gen)
    else:
        hit = None
    if not hit:
        return 0
    rule, what = hit
    print(f"guard-salvia-files {rule}: {what}.")
    print(REMEDY[rule])
    return 1


if __name__ == "__main__":
    for _stream in (sys.stdin, sys.stdout, sys.stderr):  # the locale's code page on Windows
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8")
    sys.exit(main())
