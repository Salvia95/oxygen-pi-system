"""Shared shell-command reading for the Python guard rules (guard-commit-policy, guard-salvia-files).

commands(cmd) splits a Bash command into simple commands with a quote-aware lexer, so a separator
inside quotes stays part of its word. Each simple command is unwrapped past assignments and wrappers
(sudo, env, timeout, nohup, xargs, …); the script of `bash|sh|zsh|dash -<opts>c` and of `eval` is read
recursively, and a shell that reads its script from stdin (a pipe, a here-string, a here-doc) is
reported as STDIN_SHELL. writes(words) names the paths a simple command writes, moves or deletes.

Here-doc bodies are dropped before lexing (they are data); line continuations are joined; a newline
and a backtick end a command like `;` does; shell keywords (if/then/do/{ …) are skipped.
Known limit, by design: a command reads text, so a path or program built at run time (variables,
string concatenation inside an interpreter, `$(…)` that prints a name) is not seen.
"""
import fnmatch
import os
import posixpath
import re
import shlex

SHELLS = {"bash", "sh", "zsh", "dash", "ksh"}
INTERPRETERS = {"python", "python3", "node", "perl", "ruby", "php", "deno", "bun"}
OPERATORS = {";", "&&", "||", "|", "|&", "&", "(", ")", ";;", "\n"}
REDIRECTS = {">", ">>", ">|", "&>", "&>>", "<", "<<", "<<<", "<>", "<&", ">&"}
WRAPPERS = {"sudo": {"-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U"}, "env": {"-u", "-C"},
            "command": set(), "exec": {"-a"}, "time": set(), "nohup": set(), "nice": {"-n"},
            "timeout": {"-s", "-k", "--signal", "--kill-after"},
            "xargs": {"-I", "-n", "-L", "-P", "-d", "-E", "-s", "-a"}, "stdbuf": {"-i", "-o", "-e"},
            "unbuffer": set(), "watch": {"-n"}, "doas": {"-u"}}
STDIN_SHELL = "<stdin-shell>"
WRITERS = {"rm", "rmdir", "mv", "cp", "tee", "truncate", "install", "ln", "touch", "chmod", "chown", "dd",
           "unlink", "shred", "rsync"}
GIT_OPTS_WITH_ARG = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"}
GIT_WORKTREE_WRITERS = {"checkout", "restore", "apply", "am", "mv", "rm", "reset", "stash", "switch", "merge",
                        "cherry-pick", "revert", "pull", "rebase"}


KEYWORDS = {"if", "then", "else", "elif", "fi", "while", "until", "do", "done", "for", "case", "esac",
            "select", "!", "{", "}", "[[", "]]"}
HEREDOC = re.compile(r"<<(-?)[ \t]*(['\"]?)([A-Za-z0-9_.-]+)\2")


def strip_heredocs(cmd):
    """Drop here-doc bodies (data, not code); keep the `<<WORD` operator so a shell reading one still shows."""
    out, pending = [], []
    for line in cmd.split("\n"):
        if pending:
            delim, dash = pending[0]
            if (line.lstrip("\t") if dash else line) == delim:
                pending.pop(0)
            continue
        out.append(line)
        pending += [(m.group(3), bool(m.group(1))) for m in HEREDOC.finditer(line)]
    return "\n".join(out)


def prepare(cmd):
    cmd = strip_heredocs(cmd)
    cmd = re.sub(r"\\\n", "", cmd)          # line continuations
    return cmd.replace("`", "\n")             # a backtick substitution is a separate command


def _tokens(cmd):
    lex = shlex.shlex(prepare(cmd), posix=True, punctuation_chars=";&|()<>\n")
    lex.whitespace = " \t\r"
    lex.whitespace_split = True
    lex.commenters = "#"
    try:
        return list(lex)
    except ValueError:
        return None


def _split(tokens):
    """[(words, redirects)] per simple command; redirects are (operator, target) pairs."""
    out, words, redir, i = [], [], [], 0
    while i < len(tokens):
        t = tokens[i]
        if t in OPERATORS or set(t) <= set(";&|()\n") and t:
            if words or redir:
                out.append((words, redir, t))
            words, redir = [], []
        elif t in REDIRECTS or re.fullmatch(r"\d?[<>]+&?|&>+", t):
            target = tokens[i + 1] if i + 1 < len(tokens) else ""
            redir.append((t, target))
            i += 1
        else:
            words.append(t)
        i += 1
    if words or redir:
        out.append((words, redir, ""))
    return out


def unwrap(words):
    """(words past assignments and wrappers, [inner scripts])."""
    inner = []
    while words:
        if words[0] in KEYWORDS:
            if words[0] in ("for", "select", "case") :
                return [], inner                 # `for x in …`: the list is data; the body is its own command
            words = words[1:]
            continue
        if re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", words[0]):
            words = words[1:]
            continue
        prog = os.path.basename(words[0])
        if prog in SHELLS:
            for k, a in enumerate(words[1:], 1):
                if re.fullmatch(r"-[A-Za-z]*c[A-Za-z]*", a):
                    if k + 1 < len(words):
                        inner.append(words[k + 1])
                    return [], inner
                if not a.startswith("-"):
                    return words, inner          # `bash script.sh`: a file, not inspected
            return [STDIN_SHELL], inner          # no -c and no file: the script comes from stdin
        if prog == "eval":
            inner.append(" ".join(words[1:]))
            return [], inner
        if prog in WRAPPERS:
            opts, i = WRAPPERS[prog], 1
            while i < len(words) and words[i].startswith("-"):
                if prog == "env" and words[i] in ("-S", "--split-string") and i + 1 < len(words):
                    inner.append(words[i + 1])
                    return [], inner
                i += 2 if words[i] in opts else 1
            if prog == "timeout" and i < len(words):
                i += 1
            if prog == "env":
                while i < len(words) and re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", words[i]):
                    i += 1
            words = words[i:]
            continue
        return words, inner
    return words, inner


def commands(cmd, depth=0):
    """Yield (words, redirects) for every simple command, inner scripts included.
    A command that cannot be lexed yields (None, []) once."""
    toks = _tokens(cmd)
    if toks is None:
        yield None, []
        return
    for words, redir, _ in _split(toks):
        w, inner = unwrap(words)
        for script in inner:
            if depth < 4:
                yield from commands(script, depth + 1)
        if w or redir:
            yield w, redir


def git_sub(words):
    """(subcommand, args) of a git command line, global options skipped."""
    i = 1
    while i < len(words) and words[i].startswith("-"):
        i += 2 if words[i] in GIT_OPTS_WITH_ARG else 1
    return (words[i] if i < len(words) else ""), words[i + 1:]


def norm(path, proj):
    p = (path or "").replace("\\", "/")
    for root in (proj, "$CLAUDE_PROJECT_DIR", "${CLAUDE_PROJECT_DIR}"):
        if root and p.startswith(root.rstrip("/") + "/"):
            p = p[len(root.rstrip("/")) + 1:]
    p = posixpath.normpath(p) if p else p
    while p.startswith("./"):
        p = p[2:]
    return "" if p == "." else p


def matches(target, protected):
    """True when a path, a glob, or a bare file name (as after a `cd`) can name a protected path."""
    if not target:
        return False
    wild = any(ch in target for ch in "*?[")
    for p in protected:
        if target == p:
            return True
        if wild and (fnmatch.fnmatch(p, target) or fnmatch.fnmatch(posixpath.basename(p), posixpath.basename(target))):
            return True
        if "/" not in target and target == posixpath.basename(p):
            return True
    return False


def matches_any(targets, protected):
    return any(matches(t, protected) for t in targets)


def writes(words, redir, proj):
    """Paths (normalized) this simple command writes, moves or deletes."""
    out = [norm(t, proj) for op, t in redir if ">" in op]
    if not words:
        return out
    prog = os.path.basename(words[0])
    args = [norm(a, proj) for a in words[1:] if not a.startswith("-")]
    if prog in ("sed", "perl") and any(a == "-i" or a.startswith("-i") or a.startswith("--in-place") for a in words[1:]):
        out += args
    elif prog == "cp" and args:
        out.append(args[-1])
    elif prog == "dd":
        out += [norm(a[3:], proj) for a in words[1:] if a.startswith("of=")]
    elif prog in WRITERS:
        out += args
    elif prog == "git":
        sub, rest = git_sub(words)
        if sub in GIT_WORKTREE_WRITERS:
            out += [norm(a, proj) for a in rest if not a.startswith("-")] or ["<git worktree>"]
    return out


def interpreter_code(words):
    """The inline code of `python -c`, `node -e`, `perl -e` …, or None."""
    if not words or os.path.basename(words[0]).rstrip("0123456789.") not in INTERPRETERS:
        return None
    for k, a in enumerate(words[1:], 1):
        if a in ("-c", "-e", "--eval", "-E") and k + 1 < len(words):
            return words[k + 1]
    return None
