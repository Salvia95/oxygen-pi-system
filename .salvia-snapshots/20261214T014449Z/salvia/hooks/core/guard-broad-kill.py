"""Rules for guard-broad-kill.sh. Reads the PreToolUse JSON on stdin.

Exit 0: nothing to report. Exit 1: one violation line per rule, then the remedy, on stdout.
Any parse problem exits 0 (fail-open), matching guard-wait-pattern.py.

Rules read a word-level lexing of the command that mirrors guard-wait-pattern.py: quoted
text, comments and quoted-delimiter heredoc bodies never count as code. Command
substitutions ($(...) and backticks, also inside double quotes and unquoted-delimiter
heredoc bodies) are code, and so are the scripts of `bash|sh|zsh|dash -c` and `eval`.
A command word is resolved past assignments and wrappers (sudo, env, timeout, xargs, ...).
"""
import json
import os
import re
import sys

HEREDOC_RE = re.compile(r"<<-?[ \t]*(\\?)(['\"]?)([A-Za-z0-9_.-]+)\2")
OPERATORS = ("&>>", "<<<", "&&", "||", ";;", "|&", "&>", ">>", ">&", "<&", "<>", ">|",
             "&", "|", ";", "(", ")", "<", ">")
REDIRECTS = {"&>>", "<<<", "&>", ">>", ">&", "<&", "<>", ">|", "<", ">"}
PIPES = {"|", "|&"}
SHELLS = {"bash", "sh", "zsh", "dash"}
PGREP = {"pgrep", "pidof"}
# lsof short options whose argument may be attached (`-itcp:3000`); scanning a flag
# cluster stops at the first of these, so their argument never reads as `-t`.
LSOF_ARG_OPTS = set("cdegikmoprsuxzADFKLST")
# The one name-based PID lookup allowed under kill: the Playwright install-recovery step
# that the e2e runner's provider documents (web-verify-playwright pack).
ALLOWED_PGREP_ARGS = ["-f", "playwright/cli.js install"]
RESERVED = {"if", "then", "else", "elif", "do", "while", "until", "!", "{", "}", "fi", "done"}
ASSIGN_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*(\[[^]]*\])?\+?=.*", re.S)
FUSER_KILL_RE = re.compile(r"--kill|-[a-z]*k[a-z]*")
SHELL_C_RE = re.compile(r"-[a-zA-Z]*c[a-zA-Z]*")
# wrapper -> (options that take a separate argument, positional words before the command)
WRAPPERS = {
    "sudo": ({"-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-T", "-U"}, 0),
    "doas": ({"-u", "-C"}, 0),
    "env": ({"-u", "-C", "--unset", "--chdir"}, 0),
    "nice": ({"-n", "--adjustment"}, 0),
    "ionice": ({"-c", "-n", "--class", "--classdata"}, 0),
    "nohup": (set(), 0),
    "setsid": (set(), 0),
    "stdbuf": ({"-i", "-o", "-e"}, 0),
    "timeout": ({"-s", "-k", "--signal", "--kill-after"}, 1),
    "xargs": ({"-I", "-n", "-P", "-L", "-d", "-E", "-s", "-a",
               "--max-args", "--max-procs", "--delimiter", "--arg-file"}, 0),
    "command": (set(), 0),
    "builtin": (set(), 0),
    "exec": ({"-a"}, 0),
    "time": (set(), 0),
}
MAX_DEPTH = 4
REMEDY = ("Stop only the PID you started (record it at launch); other sessions share this "
          "box. Record a server you launched with `ss -ltnp 'sport = :<port>'` right after "
          "it is up, then `kill <that pid>`; a pgrep, pidof or lsof -t lookup at kill time "
          "also returns other sessions' PIDs. "
          "A server started through a project launcher stops through that launcher's own stop command.")
MESSAGES = {
    "K1": "`pkill` kills every process the pattern matches, other sessions' included.",
    "K2": "`killall` kills every process with that name, other sessions' included.",
    "K3": "`fuser -k` kills every process holding that file or port, other sessions' included.",
    "K4": "`kill $(pgrep|pidof|lsof -t ...)` kills every process the pattern, name or port "
          "matches, other sessions' included.",
    "K5": "`pgrep|pidof|lsof -t ... | xargs kill` kills every process the pattern, name or "
          "port matches, other sessions' included.",
}


def sub_end(cmd, i):
    """cmd[i:] starts with `$(`; (end of the inner script, index past the closing paren)."""
    depth, j, n = 1, i + 2, len(cmd)
    while j < n:
        c = cmd[j]
        if c == "\\":
            j += 2
            continue
        if c == "'":
            k = cmd.find("'", j + 1)
            j = n if k < 0 else k + 1
            continue
        if c == '"':
            j = dq_end(cmd, j)
            continue
        if c == "`":
            j = bt_end(cmd, j)[1]
            continue
        if c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0:
                return j, j + 1
        j += 1
    return n, n


def bt_end(cmd, i):
    """cmd[i] is a backtick; (end of the inner script, index past the closing backtick)."""
    j, n = i + 1, len(cmd)
    while j < n:
        if cmd[j] == "\\":
            j += 2
            continue
        if cmd[j] == "`":
            return j, j + 1
        j += 1
    return n, n


def dq_end(cmd, i):
    """cmd[i] is a double quote; index past its closing quote."""
    j, n = i + 1, len(cmd)
    while j < n:
        if cmd[j] == "\\":
            j += 2
        elif cmd.startswith("$(", j) and not cmd.startswith("$((", j):
            j = sub_end(cmd, j)[1]
        elif cmd[j] == "`":
            j = bt_end(cmd, j)[1]
        elif cmd[j] == '"':
            return j + 1
        else:
            j += 1
    return n


def unescape_bt(s):
    return re.sub(r"\\([\\`$])", r"\1", s)


def text_subs(text):
    """Command substitutions in text where quotes are literal (an unquoted heredoc body)."""
    subs, j, n = [], 0, len(text)
    while j < n:
        if text[j] == "\\":
            j += 2
        elif text.startswith("$(", j) and not text.startswith("$((", j):
            inner, after = sub_end(text, j)
            subs.append(text[j + 2:inner])
            j = after
        elif text[j] == "`":
            inner, after = bt_end(text, j)
            subs.append(unescape_bt(text[j + 1:inner]))
            j = after
        else:
            j += 1
    return subs


def skip_heredocs(cmd, i, delims):
    """cmd[i] is the newline that ends a line with heredoc starts; skip their bodies.

    Returns (index after the bodies, substitutions found in unquoted-delimiter bodies).
    """
    i += 1
    subs = []
    for delim, strip, quoted in delims:
        body = []
        while i < len(cmd):
            end = cmd.find("\n", i)
            line = cmd[i:] if end < 0 else cmd[i:end]
            i = len(cmd) if end < 0 else end + 1
            if (line.lstrip("\t") if strip else line) == delim:
                break
            body.append(line)
        if not quoted:
            subs.extend(text_subs("\n".join(body)))
    return i, subs


def paren_end(cmd, i, depth):
    """Index just past the parenthesis that closes `depth` open ones before cmd[i]."""
    n = len(cmd)
    while i < n:
        c = cmd[i]
        if c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return n


def brace_end(cmd, i):
    """cmd[i:] starts with `${`; index just past its closing brace."""
    j = cmd.find("}", i + 2)
    return len(cmd) if j < 0 else j + 1


def lex(cmd):
    """(tokens, heredoc substitutions). A token is ("w", word, subs) or ("op", operator, ()).

    Newlines are ("op", "\\n", ()); subs holds the inner scripts of the word's substitutions.
    """
    toks, word, wsubs, pending, extra = [], None, [], [], []
    i, n = 0, len(cmd)

    def flush():
        nonlocal word, wsubs
        if word is not None:
            toks.append(("w", word, tuple(wsubs)))
            word, wsubs = None, []

    while i < n:
        c = cmd[i]
        if c in " \t":
            flush()
            i += 1
        elif c == "\n":
            flush()
            toks.append(("op", "\n", ()))
            if pending:
                i, subs = skip_heredocs(cmd, i, pending)
                extra.extend(subs)
                pending = []
            else:
                i += 1
        elif c == "#" and word is None:
            end = cmd.find("\n", i)
            i = n if end < 0 else end
        elif c == "\\":
            if cmd.startswith("\\\n", i):
                i += 2
                continue
            word = (word or "") + cmd[i + 1:i + 2]
            i += 2
        elif c == "'":
            end = cmd.find("'", i + 1)
            end = n if end < 0 else end
            word = (word or "") + cmd[i + 1:end]
            i = end + 1
        elif c == '"':
            buf, i = [], i + 1
            while i < n and cmd[i] != '"':
                if cmd[i] == "\\" and i + 1 < n and cmd[i + 1] in '"\\$`\n':
                    buf.append(cmd[i + 1])
                    i += 2
                elif cmd.startswith("$(", i) and not cmd.startswith("$((", i):
                    inner, after = sub_end(cmd, i)
                    wsubs.append(cmd[i + 2:inner])
                    buf.append(cmd[i:after])
                    i = after
                elif cmd[i] == "`":
                    inner, after = bt_end(cmd, i)
                    wsubs.append(unescape_bt(cmd[i + 1:inner]))
                    buf.append(cmd[i:after])
                    i = after
                else:
                    buf.append(cmd[i])
                    i += 1
            word = (word or "") + "".join(buf)
            i += 1
        elif cmd.startswith("$((", i):
            end = paren_end(cmd, i + 3, 2)
            word = (word or "") + cmd[i:end]
            i = end
        elif cmd.startswith("$(", i):
            inner, after = sub_end(cmd, i)
            wsubs.append(cmd[i + 2:inner])
            word = (word or "") + cmd[i:after]
            i = after
        elif c == "`":
            inner, after = bt_end(cmd, i)
            wsubs.append(unescape_bt(cmd[i + 1:inner]))
            word = (word or "") + cmd[i:after]
            i = after
        elif cmd.startswith("((", i) and word is None:
            end = paren_end(cmd, i + 2, 2)
            toks.append(("w", cmd[i:end], ()))
            i = end
        elif cmd.startswith("${", i):
            end = brace_end(cmd, i)
            word = (word or "") + cmd[i:end]
            i = end
        elif cmd.startswith("<<", i) and not cmd.startswith("<<<", i):
            flush()
            m = HEREDOC_RE.match(cmd, i)
            if m:
                quoted = bool(m.group(1) or m.group(2))
                pending.append((m.group(3), cmd.startswith("<<-", i), quoted))
                i = m.end()
            else:
                i += 2
            toks.append(("op", "<<", ()))
        elif c in "&|;()<>":
            flush()
            op = next(o for o in OPERATORS if cmd.startswith(o, i))
            toks.append(("op", op, ()))
            i += len(op)
        else:
            word = (word or "") + c
            i += 1
    flush()
    return toks, extra


def pipelines(toks):
    """Pipelines as lists of simple commands; a simple command is a list of (word, subs)."""
    out, pipe, cur, skip = [], [], [], False
    for kind, val, subs in toks:
        if kind == "w":
            if skip:
                skip = False
            else:
                cur.append((val, subs))
        elif val in REDIRECTS:
            if cur and cur[-1][0].isdigit():
                cur.pop()
            skip = True
        elif val == "<<":
            continue
        elif val in PIPES:
            pipe.append(cur)
            cur, skip = [], False
        else:
            pipe.append(cur)
            out.append([c for c in pipe if c])
            pipe, cur, skip = [], [], False
    pipe.append(cur)
    out.append([c for c in pipe if c])
    return [p for p in out if p]


def resolve(words):
    """(command name, args, via_xargs) past assignments and wrappers, or None."""
    i, n, via_xargs = 0, len(words), False
    while i < n:
        w = words[i][0]
        if w in RESERVED or ASSIGN_RE.fullmatch(w):
            i += 1
            continue
        base = os.path.basename(w)
        spec = WRAPPERS.get(base)
        if spec is None:
            return base, words[i + 1:], via_xargs
        takes_arg, positional = spec
        via_xargs = via_xargs or base == "xargs"
        i += 1
        while i < n and words[i][0].startswith("-") and words[i][0] != "-":
            opt = words[i][0]
            i += 1
            if opt == "--":
                break
            if base == "command" and re.fullmatch(r"-[a-zA-Z]*[vV][a-zA-Z]*", opt):
                return None
            if opt in takes_arg:
                i += 1
        i += positional
    return None


def shell_script(args):
    """The script argument of `bash|sh|zsh|dash -c`, or None."""
    k = 0
    while k < len(args) and args[k][0].startswith(("-", "+")) and args[k][0] not in ("-", "--"):
        a = args[k][0]
        if a in ("-o", "+o", "-O", "+O"):
            k += 2
            continue
        if SHELL_C_RE.fullmatch(a):
            return args[k + 1][0] if k + 1 < len(args) else None
        k += 1
    return None


def commands(cmd, depth=0):
    """Every pipeline in cmd and in its nested code, as lists of resolved commands."""
    toks, nested = lex(cmd)
    for _, _, subs in toks:
        nested.extend(subs)
    for pipe in pipelines(toks):
        resolved = []
        for words in pipe:
            r = resolve(words)
            if r is None:
                continue
            resolved.append(r)
            name, args, _ = r
            if name in SHELLS:
                script = shell_script(args)
                if script is not None:
                    nested.append(script)
            elif name == "eval":
                nested.append(" ".join(w for w, _ in args))
        yield resolved
    if depth < MAX_DEPTH:
        for script in nested:
            yield from commands(script, depth + 1)


def lsof_terse(args):
    """True when lsof prints PIDs only: `-t` alone or inside a flag cluster (`-ti:3100`)."""
    for w, _ in args:
        if not w.startswith("-") or w.startswith("--"):
            continue
        for ch in w[1:]:
            if ch == "t":
                return True
            if ch in LSOF_ARG_OPTS or not ch.isalpha():
                break
    return False


def pid_source(name, args):
    """A command that looks PIDs up by name, pattern or port (minus the allowed lookup)."""
    if name in PGREP:
        return [w for w, _ in args] != ALLOWED_PGREP_ARGS
    return name == "lsof" and lsof_terse(args)


def runs_pid_source(script):
    return any(pid_source(name, args)
               for pipe in commands(script, 1) for name, args, _ in pipe)


def violations(cmd):
    found = []

    def add(rule):
        if rule not in found:
            found.append(rule)

    for pipe in commands(cmd):
        for k, (name, args, via_xargs) in enumerate(pipe):
            if name == "pkill":
                add("K1")
            elif name == "killall":
                add("K2")
            elif name == "fuser" and any(FUSER_KILL_RE.fullmatch(w) for w, _ in args):
                add("K3")
            elif name == "kill":
                if any(runs_pid_source(s) for _, subs in args for s in subs):
                    add("K4")
                if via_xargs and any(pid_source(n, a) for n, a, _ in pipe[:k]):
                    add("K5")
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
    try:
        found = violations(cmd)
    except Exception:
        return 0
    if not found:
        return 0
    lines = ["broad-kill %s: %s" % (r, MESSAGES[r]) for r in sorted(found)]
    sys.stdout.write("\n".join(lines + [REMEDY]) + "\n")
    return 1


if __name__ == "__main__":
    sys.exit(main())
