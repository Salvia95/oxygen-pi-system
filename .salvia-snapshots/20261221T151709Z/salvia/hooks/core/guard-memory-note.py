"""Bash rule (M2) for guard-memory-note.sh. Reads the PreToolUse JSON on stdin.

usage: guard-memory-note.py <project-dir>
Exit 0: nothing to report. Exit 1: one line per write found, on stdout.
A lexer error exits 1 when the command names memory at all, else 0.

The command is read through the shell lexing in guard-broad-kill.py (loaded, not copied):
quoted text, comments and quoted-delimiter heredoc bodies never count as code, while
command substitutions, the scripts of `bash|sh|zsh|dash -c`, `eval`, `su|runuser|script|
flock -c` and `watch`, a here-string or heredoc fed to a shell, `echo|printf … | bash`,
`bash|source <(…)`, `find -exec` and awk `system()` / `| "cmd"` all do. `$'…'` is decoded
and `$"…"` read as `"…"` first.

Kinds of write, by how far the protected set reaches:
  write   the target itself lies under .claude/memory/{notes,archive,inbox}
  tree    also the .claude or .claude/memory directory itself (a recursive copy, extract,
          rsync --delete, chmod -R, find -delete/-exec there)
  removal also any ancestor of a protected directory (rm, rmdir, unlink, shred, mv source)
A target is resolved against the call's cwd and any `cd` before it, with variables
(earlier `NAME=value`, `export`, then the hook's environment), `~`, brace lists and globs
expanded, `..` folded, symlinks — including ones the same command creates with `ln -s` —
resolved, and compared case-folded. A target that still holds `$` or a backtick is matched
on its literal text (`$(printf .claude/memory/notes/a)`), and when the whole command names
`memory`, such a target — or a mutator fed by xargs — blocks outright.
memory.sh passes only with count, active or check.
"""
import codecs
import fnmatch
import glob as globmod
import importlib.util
import json
import os
import re
import sys

PROTECTED_RE = re.compile(r"(^|/)\.claude/memory/(notes|archive|inbox)(/|$)")
LOOSE_RE = re.compile(r"\.claude/memory/(notes|archive|inbox)(/|$)")
TREE_RE = re.compile(r"(^|/)\.claude(/memory)?/*$")
SUBDIRS = ("notes", "archive", "inbox")
WRITE_REDIRECTS = {">", ">>", ">|", "&>", "&>>", "<>"}
SKIP_REDIRECTS = {"<", "<&"}
MEMORY_READ_ONLY = {"count", "active", "check"}
SHELLS = {"bash", "sh", "zsh", "dash", "ksh"}
SHELL_VALUE_OPTS = {"-o", "+o", "-O", "+O", "--rcfile", "--init-file"}
REMOVERS = {"rm", "rmdir", "unlink", "shred"}
TOUCHERS = {"truncate", "touch", "mkdir", "chmod", "chown", "chgrp"}
AWKS = {"awk", "gawk", "mawk", "nawk"}
# command -> options that take a separate value; a one-letter one also ends a short cluster
VALUE_OPTS = {
    "cp": {"-t", "--target-directory", "-S", "--suffix"},
    "install": {"-t", "--target-directory", "-m", "--mode", "-o", "--owner", "-g", "--group",
                "-S", "--suffix"},
    "mv": {"-t", "--target-directory", "-S", "--suffix"},
    "ln": {"-t", "--target-directory", "-S", "--suffix"},
    "rsync": {"-e", "--rsh", "--exclude", "--include", "--filter", "-f", "--files-from",
              "--exclude-from", "--include-from", "--chmod", "--chown", "--rsync-path",
              "--temp-dir", "-T", "--backup-dir", "--suffix", "--log-file", "--partial-dir",
              "--compare-dest", "--copy-dest", "--link-dest"},
    "tee": set(), "sponge": set(),
    "truncate": {"-s", "--size", "-r", "--reference"},
    "touch": {"-d", "--date", "-r", "--reference", "-t"},
    "mkdir": {"-m", "--mode"},
    "chmod": {"--reference"}, "chown": {"--reference", "--from"}, "chgrp": {"--reference"},
    "shred": {"-n", "--iterations", "-s", "--size", "--random-source"},
    "sed": {"-e", "--expression", "-f", "--file", "-l", "--line-length"},
    "unzip": {"-d", "-x", "-P"},
    "curl": {"-o", "--output", "-D", "--dump-header", "-c", "--cookie-jar", "--output-dir",
             "--trace", "--trace-ascii", "--stderr", "--etag-save", "-d", "--data", "-H",
             "--header", "-u", "--user", "-X", "--request", "-A", "--user-agent", "-e",
             "--referer", "-K", "--config", "-m", "--max-time", "-r", "--range", "-T",
             "--upload-file", "-w", "--write-out", "-x", "--proxy", "-b", "--cookie", "-E",
             "--cert", "-F", "--form", "-Y", "-y", "-z", "-C", "-U", "-P", "-Q", "-t"},
    "wget": {"-O", "--output-document", "-o", "--output-file", "-a", "--append-output",
             "-P", "--directory-prefix", "-e", "--execute", "-i", "--input-file", "-T", "-t",
             "-w", "-Q", "-U", "-l", "-D", "-A", "-R", "-I", "-X", "-B"},
    "watch": {"-n", "--interval", "-q", "--equexit"},
    "flock": {"-w", "--wait", "--timeout", "-E", "--conflict-exit-code", "-c", "--command"},
    "su": {"-c", "--command", "-s", "--shell", "-g", "--group", "-G", "-w"},
    "runuser": {"-c", "--command", "-s", "--shell", "-g", "--group", "-G", "-u", "-w"},
    "script": {"-c", "--command", "-E", "--echo", "-O", "--log-out", "-I", "--log-in",
               "-B", "--log-io", "-T", "--log-timing", "-m", "--logging-format"},
    "awk": {"-f", "-v", "-F", "-i", "--include", "-E"},
}
for _a in ("gawk", "mawk", "nawk"):
    VALUE_OPTS[_a] = VALUE_OPTS["awk"]
CURL_WRITE = {"-o", "--output", "-D", "--dump-header", "-c", "--cookie-jar", "--trace",
              "--trace-ascii", "--stderr", "--etag-save"}
WGET_WRITE = {"-O", "--output-document", "-o", "--output-file", "-a", "--append-output",
              "-P", "--directory-prefix"}
SED_W_RE = re.compile(r"(?:^|[;{}\n0-9$/!pgIiMme])\s*[wW]\s*([^\s;}]+)")
AWK_OUT_RE = re.compile(r"(>>?|\|)\s*\"([^\"]+)\"")
AWK_SYSTEM_RE = re.compile(r"system\s*\(\s*\"((?:[^\"\\]|\\.)*)\"")
ANSI_C_RE = re.compile(r"\$'((?:[^'\\]|\\.)*)'")
LOCALE_RE = re.compile(r"\$\"")
VAR_RE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)")
BRACE_RE = re.compile(r"(?<!\$)\{([^{}]*,[^{}]*)\}")
HEREDOC_LINE_RE = re.compile(r"(^|[\s|;&(])(bash|sh|zsh|dash|ksh|source|\.|eval)(\s|$)")
GLOB_CHARS = "*?["
# Bounds that keep one hook run far below its 10 s timeout. A word past MAX_WORD after
# expansion, or a brace product past MAX_BRACE, counts as unresolved. A glob touches the
# filesystem only when its literal head lies inside the repo or a cwd and it has at most
# MAX_GLOB_WILD wildcard segments; any other glob is matched lexically, segment by segment.
MAX_WORD = 65536
MAX_BRACE = 64
MAX_GLOB_WILD = 3
TOO_LONG = "$__WORD_TOO_LONG__"


def load_lexer():
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "guard-broad-kill.py")
    spec = importlib.util.spec_from_file_location("guard_broad_kill", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    for name in ("chronic", "busybox"):
        mod.WRAPPERS.setdefault(name, (set(), 0))
    return mod


def decode_ansi_c(cmd):
    """`$'…'` -> its decoded text single-quoted; `$"…"` -> `"…"`."""
    def sub(m):
        try:
            text = codecs.decode(m.group(1).encode("utf-8", "replace"), "unicode_escape")
        except Exception:
            text = m.group(1)
        return "'" + text.replace("'", "'\\''") + "'"
    return LOCALE_RE.sub('"', ANSI_C_RE.sub(sub, cmd))


def flatten(text):
    """The literal characters a dynamic word is built from: no quotes, `$`, parens, braces."""
    return re.sub(r"[\"'`$(){}\\]", "", text)


def expand_braces(word, limit=MAX_BRACE):
    """(alternatives, truncated). Every alternative of every group is also tried alone, the
    other groups at their first alternative, so a protected spelling deep in a product that
    the limit cuts off is still seen; `truncated` says the full product was not built."""
    groups = list(BRACE_RE.finditer(word))
    if not groups:
        return [word], False
    firsts = [g.group(1).split(",")[0] for g in groups]
    singles = []
    for i, g in enumerate(groups):
        for alt in g.group(1).split(","):
            parts, last = [], 0
            for j, h in enumerate(groups):
                parts.append(word[last:h.start()])
                parts.append(alt if j == i else firsts[j])
                last = h.end()
            parts.append(word[last:])
            singles.append("".join(parts))
    out, stack, truncated = [], [word], False
    while stack:
        cur = stack.pop()
        m = BRACE_RE.search(cur)
        if not m:
            out.append(cur)
            if len(out) >= limit:
                truncated = bool(stack)
                break
            continue
        for alt in reversed(m.group(1).split(",")):
            stack.append(cur[:m.start()] + alt + cur[m.end():])
        if len(stack) > 4 * limit:
            truncated = True
            break
    return list(dict.fromkeys(singles + out)), truncated


def heredoc_scripts(cmd, lexer):
    """Bodies of heredocs whose line also names a shell, `source`, `.` or `eval`."""
    lines, out, i = cmd.split("\n"), [], 0
    while i < len(lines):
        line = lines[i]
        found = list(lexer.HEREDOC_RE.finditer(line))
        i += 1
        if not found:
            continue
        for m in found:
            delim, strip = m.group(3), line.startswith("<<-", m.start())
            body = []
            while i < len(lines):
                cur = lines[i]
                i += 1
                if (cur.lstrip("\t") if strip else cur) == delim:
                    break
                body.append(cur)
            if HEREDOC_LINE_RE.search(line):
                out.append("\n".join(body))
    return out


class Walker:
    def __init__(self, lexer, base, cwd, names_memory=False):
        self.lx = lexer
        self.base = base
        # Every directory the command may be in at this point: a `cd` that can fail without
        # stopping the command, or one left by a `{ … }` group, keeps the old one too.
        self.cwds = [cwd]
        self.cur_op = ""
        self.vars = {"HOME": os.environ.get("HOME", ""), "CLAUDE_PROJECT_DIR": base,
                     "TMPDIR": os.environ.get("TMPDIR") or "/tmp"}
        self.links = []
        self.found = []
        self.names_memory = names_memory
        self.protected, self.trees = set(), set()
        for r in {base, cwd}:
            if r:
                for sub in SUBDIRS:
                    self.protected.add(os.path.realpath(os.path.join(r, ".claude/memory", sub)))
                for t in (".claude", ".claude/memory"):
                    self.trees.add(os.path.realpath(os.path.join(r, t)))

    # --- words and paths -----------------------------------------------------

    @property
    def cwd(self):
        return self.cwds[0]

    def expand(self, word):
        if len(word) > MAX_WORD or TOO_LONG in word:
            return TOO_LONG

        def sub(m):
            name = m.group(1) or m.group(2)
            if name == "PWD":
                return self.cwd
            if name in self.vars:
                return self.vars[name]
            return os.environ.get(name, m.group(0)) if name not in ("OLDPWD",) else m.group(0)
        w = VAR_RE.sub(sub, word)
        if len(w) > MAX_WORD or TOO_LONG in w:
            return TOO_LONG
        if w == "~" or w.startswith("~/"):
            w = self.vars.get("HOME", "") + w[1:]
        return w

    def absolute(self, p):
        """(raw, normalized) for p against every candidate cwd, links made earlier followed."""
        p = p.replace("\\", "/")
        out = []
        for c in ([None] if os.path.isabs(p) else self.cwds):
            raw = p if c is None else os.path.join(c, p)
            n = os.path.normpath(raw)
            for link, target in self.links:
                if n == link or n.startswith(link + "/"):
                    n = os.path.normpath(target + n[len(link):])
            out.append((raw, n))
        return out

    def safe_glob(self, n):
        """Expand a glob on the filesystem only when that is cheap and local."""
        segs = n.strip("/").split("/")
        if sum(1 for s in segs if any(c in s for c in GLOB_CHARS)) > MAX_GLOB_WILD:
            return []
        head = []
        for s in segs:
            if any(c in s for c in GLOB_CHARS):
                break
            head.append(s)
        head = os.path.realpath("/" + "/".join(head))
        roots = [os.path.realpath(r) for r in [self.base] + self.cwds if r]
        if not any(head == r or head.startswith(r + "/") for r in roots):
            return []
        return globmod.glob(n)[:256]

    def glob_may_hit(self, n, mode):
        """A glob judged lexically: could it name a protected dir (or, by mode, an ancestor)?"""
        g = n.strip("/").casefold().split("/")
        targets = [(p, 0) for p in self.protected]
        if mode == "tree":
            targets += [(t, 0) for t in self.trees]
        for p, _ in targets:
            ps = p.strip("/").casefold().split("/")
            k = min(len(g), len(ps))
            if not all(fnmatch.fnmatchcase(ps[i], g[i]) for i in range(k)):
                continue
            if len(g) >= len(ps) or mode == "removal":
                return True
        return False

    def forms(self, word):
        """Every absolute spelling the word may name, and whether that set is incomplete."""
        out, incomplete = set(), False
        alts, truncated = expand_braces(self.expand(word))
        incomplete = truncated
        for alt in alts:
            if not alt:
                continue
            for raw, n in self.absolute(alt):
                cands = {raw, n}
                if any(c in alt for c in GLOB_CHARS):
                    self.glob_hit = self.glob_hit or self.glob_may_hit(n, self.glob_mode)
                    cands.update(self.safe_glob(n))
                    head, tail = os.path.split(n)
                    cands.update(os.path.join(d, tail) for d in self.safe_glob(head))
                for c in cands:
                    m = os.path.normpath(c)
                    out.update({m, os.path.realpath(m), os.path.realpath(c)})
        return out, incomplete

    def protected_path(self, word, mode):
        expanded = self.expand(word)
        if re.search(r"[$`]", word) and LOOSE_RE.search(flatten(expanded).casefold()):
            return "literal"
        self.glob_hit, self.glob_mode = False, mode
        forms, incomplete = self.forms(word)
        if self.glob_hit:
            return "path"
        for f in forms:
            g = f.casefold()
            if PROTECTED_RE.search(f) or PROTECTED_RE.search(g):
                return "path"
            if mode == "tree" and (TREE_RE.search(g) or f in self.trees):
                return "path"
            if mode == "removal":
                for p in self.protected:
                    if p == f or p.startswith(f.rstrip("/") + "/"):
                        return "path"
        if (incomplete or re.search(r"[$`]", expanded)) and self.names_memory:
            return "unresolved"
        return None

    def report(self, entry):
        if entry not in self.found:
            self.found.append(entry)

    def hit(self, form, word, mode="write"):
        why = self.protected_path(word, mode)
        if why == "unresolved":
            self.report("M2: %s changes %s, which cannot be resolved here, in a command that "
                        "names memory" % (form, json.dumps(word, ensure_ascii=True)))
        elif why:
            self.report("M2: %s changes %s" % (form, json.dumps(word, ensure_ascii=True)))

    def cwd_protected(self, mode="write"):
        return any(self.protected_path(c, mode) == "path" for c in self.cwds)

    # --- commands ------------------------------------------------------------

    def simple_commands(self, cmd):
        """(words, write targets, here-strings, the operator after it) per simple command —
        empty ones kept, so `(` and `)` reach the walker — plus nested code."""
        toks, nested = self.lx.lex(cmd)
        out, words, targets, here, pend = [], [], [], [], None
        for kind, val, subs in toks:
            nested.extend(subs)
            if kind == "w":
                if pend == "write":
                    targets.append(val)
                elif pend == "dup":
                    if not re.fullmatch(r"[0-9]+-?|-", val):
                        targets.append(val)
                elif pend == "here":
                    here.append(val)
                elif pend is None:
                    words.append((val, subs))
                pend = None
            elif val in WRITE_REDIRECTS or val in SKIP_REDIRECTS or val in (">&", "<<<"):
                if words and words[-1][0].isdigit():
                    words.pop()
                pend = {">&": "dup", "<<<": "here"}.get(val, "write" if val in WRITE_REDIRECTS else "skip")
            elif val == "<<":
                continue
            else:
                out.append((words, targets, here, val))
                words, targets, here, pend = [], [], [], None
        out.append((words, targets, here, ""))
        return out, nested

    def walk(self, cmd, depth=0):
        cmd = decode_ansi_c(cmd)
        cmds, nested = self.simple_commands(cmd)
        nested.extend(heredoc_scripts(cmd, self.lx))
        nested.extend(self.procsub_scripts(cmd))
        producer = None
        scopes = []  # ("(" | "{", cwds before it)
        for words, targets, here, op in cmds:
            self.cur_op = op
            first = words[0][0] if words else ""
            if first == "{":
                scopes.append(("{", list(self.cwds)))
            for t in targets:
                self.hit("an output redirect", t)
            fed = producer
            producer = None
            if words and first != "}":
                self.command_words(words, here, fed, op, nested)
                if op in self.lx.PIPES and words:
                    producer = self.producer
            if first == "}":
                while scopes:
                    kind, saved = scopes.pop()
                    if kind == "{":
                        self.cwds = list(dict.fromkeys(self.cwds + saved))
                        break
            if op == "(":
                scopes.append(("(", list(self.cwds)))
            elif op == ")":
                while scopes:
                    kind, saved = scopes.pop()
                    if kind == "(":
                        self.cwds = saved
                        break
        if depth < self.lx.MAX_DEPTH:
            for script in nested:
                saved = list(self.cwds)
                self.walk(script, depth + 1)
                self.cwds = saved

    def command_words(self, words, here, fed, op, nested):
        """One simple command's words: assignments, or a resolved command to dispatch."""
        self.producer = None
        if not self.lx.ASSIGN_RE.fullmatch(words[0][0]):
            words = [(self.expand(words[0][0]), words[0][1])] + words[1:]
        plain = [w for w, _ in words]
        if all(self.lx.ASSIGN_RE.fullmatch(w) for w in plain):
            for w in plain:
                name, _, value = w.partition("=")
                self.vars[name.rstrip("+")] = self.expand(value)
            return
        r = self.lx.resolve(words)
        if r is None:
            return
        name, args, via_xargs = r
        args = [w for w, _ in args]
        if op in self.lx.PIPES and name in ("echo", "printf"):
            self.producer = " ".join(args[1:] if name == "printf" and len(args) > 1
                                     and "%" in args[0] else args)
        self.dispatch(name, args, via_xargs, nested, here, fed)

    def procsub_scripts(self, cmd):
        """`bash|sh|source|. <(…)`: the text the inner echo / printf prints, as a script."""
        out = []
        for m in re.finditer(r"(?:^|[\s;&|(])(?:bash|sh|zsh|dash|ksh|source|\.)(?:\s+[-+]\S*)*\s+<\(", cmd):
            i = m.end() - 2
            inner, _ = self.lx.sub_end(cmd, i)
            for words, _, _, _ in self.simple_commands(cmd[i + 2:inner])[0]:
                r = self.lx.resolve(words)
                if r and r[0] in ("echo", "printf"):
                    out.append(" ".join(w for w, _ in r[1]))
        return out

    def dispatch(self, name, args, via_xargs, nested, here=(), fed=None, desc=False):
        if name in SHELLS:
            script = self.lx.shell_script([(a, ()) for a in args])
            if script is not None:
                nested.append(script)
                return
            if self.memory_sh(args):
                return
            nested.extend(here)
            if fed is not None and not self.script_arg(args):
                nested.append(fed)
        elif name == "eval":
            nested.append(" ".join(args))
        elif name in ("su", "runuser", "script", "flock"):
            self.dash_c(name, args, nested, via_xargs)
        elif name == "watch":
            pos, opts = self.positionals("watch", args)
            if pos:
                nested.append(" ".join(pos))
        elif name in ("cd", "pushd"):
            dest = [a for a in args if not a.startswith("-")]
            if dest:
                d = self.expand(dest[0])
                new = [os.path.normpath(d if os.path.isabs(d) else os.path.join(c, d))
                       for c in self.cwds]
                # Only `&&` stops the command when the cd fails; after `;`, `||`, `)` or
                # a newline the old directory stays a candidate.
                old = [] if self.cur_op == "&&" else self.cwds
                self.cwds = list(dict.fromkeys(new + old))[:8]
        elif name == "export":
            for a in args:
                if self.lx.ASSIGN_RE.fullmatch(a):
                    k, _, v = a.partition("=")
                    self.vars[k] = self.expand(v)
        elif name in ("source", "."):
            if args and os.path.basename(args[0]) == "memory.sh":
                self.memory_sub(args[1:])
            nested.extend(here)
        elif name == "memory.sh":
            self.memory_sub(args)
        else:
            mutates = self.command(name, args, desc)
            if mutates and via_xargs and self.names_memory:
                self.report("M2: %s fed by xargs, in a command that names memory" % name)

    def script_arg(self, args):
        """True when a shell is given a script file (so stdin is data, not code)."""
        k = 0
        while k < len(args):
            a = args[k]
            if a in SHELL_VALUE_OPTS:
                k += 2
                continue
            if a == "-s":
                return False
            if a.startswith(("-", "+")):
                k += 1
                continue
            return True
        return False

    def dash_c(self, name, args, nested, via_xargs):
        """su / runuser / script / flock: the -c script, else the wrapped command."""
        pos, opts = self.positionals(name, args)
        for k in ("-c", "--command"):
            nested.extend(v for v in opts.get(k, []) if v)
        if name == "script":
            for p in pos[:1]:
                self.hit("script", p)
        elif name == "flock" and len(pos) > 1 and not opts.get("-c"):
            rest = pos[1:]
            self.dispatch(os.path.basename(rest[0]), rest[1:], via_xargs, nested)

    def positionals(self, name, args):
        """(positionals, {option: [values]}); short clusters such as -rt read value letters."""
        takes = VALUE_OPTS.get(name, set())
        short = {o[1] for o in takes if len(o) == 2}
        pos, opts, i, dd = [], {}, 0, False
        while i < len(args):
            a = args[i]
            nxt = args[i + 1] if i + 1 < len(args) else ""
            if dd or not a.startswith("-") or a == "-":
                pos.append(a)
            elif a == "--":
                dd = True
            elif a.startswith("--"):
                k, eq, v = a.partition("=")
                if eq:
                    opts.setdefault(k, []).append(v)
                elif a in takes:
                    opts.setdefault(a, []).append(nxt)
                    i += 1
                else:
                    opts.setdefault(a, []).append("")
            else:
                letters = a[1:]
                for j, ch in enumerate(letters):
                    if ch in short:
                        rest = letters[j + 1:]
                        if rest:
                            opts.setdefault("-" + ch, []).append(rest)
                        else:
                            opts.setdefault("-" + ch, []).append(nxt)
                            i += 1
                        break
                    opts.setdefault("-" + ch, []).append("")
            i += 1
        return pos, opts

    def memory_sh(self, args):
        """`bash|sh memory.sh <sub>`: the script path, then its subcommand. True when matched."""
        k = 0
        while k < len(args):
            a = args[k]
            if a in SHELL_VALUE_OPTS:
                k += 2
                continue
            if a.startswith(("-", "+")):
                k += 1
                continue
            if os.path.basename(a) == "memory.sh":
                self.memory_sub(args[k + 1:])
                return True
            return False
        return False

    def memory_sub(self, rest):
        sub = rest[0] if rest else ""
        if sub not in MEMORY_READ_ONLY:
            self.report("M2: memory.sh %s changes the memory store"
                        % (json.dumps(sub) if sub else "(no subcommand)"))

    def command(self, name, args, desc=False):
        """Judge one resolved command; True when it is a mutator (for the xargs rule)."""
        pos, opts = self.positionals(name, args)
        target_dir = opts.get("-t", []) + opts.get("--target-directory", [])
        recursive = any(o in opts for o in ("-r", "-R", "-a", "--recursive", "--archive"))
        mode = "tree" if desc else "write"
        if name in ("tee", "sponge"):
            for p in pos:
                self.hit(name, p, mode)
        elif name in ("cp", "install", "ln"):
            m = "tree" if (recursive or desc) else "write"
            for t in target_dir:
                self.hit(name, t, m)
            if not target_dir:
                if name == "install" and ("-d" in opts or "--directory" in opts):
                    for p in pos:
                        self.hit(name, p, m)
                elif name == "ln" and len(pos) == 1:
                    self.hit(name, os.path.basename(pos[0]), m)
                elif len(pos) >= 2:
                    self.hit(name, pos[-1], m)
            if name == "ln" and ("-s" in opts or "--symbolic" in opts) and len(pos) >= 2:
                link = self.absolute(self.expand(pos[-1]))[0][1]
                tgt = self.expand(pos[0])
                tgt = tgt if os.path.isabs(tgt) else os.path.join(os.path.dirname(link), tgt)
                self.links.append((link, os.path.realpath(os.path.normpath(tgt))))
        elif name == "mv":
            for p in pos + target_dir:
                self.hit("mv", p, "tree" if desc else "removal")
        elif name == "rsync":
            delete = any(o.startswith("--delete") or o == "--remove-source-files" for o in opts)
            if pos:
                self.hit("rsync", pos[-1], "tree" if (delete or desc) else "write")
            for k in ("--backup-dir", "--temp-dir", "-T", "--log-file", "--partial-dir"):
                for v in opts.get(k, []):
                    self.hit("rsync " + k, v)
            if "--remove-source-files" in opts:
                for p in pos[:-1]:
                    self.hit("rsync --remove-source-files", p, "removal")
        elif name in REMOVERS:
            for p in pos:
                self.hit(name, p, "tree" if desc else "removal")
        elif name in TOUCHERS:
            for p in pos:
                self.hit(name, p, "tree" if (recursive or desc) else mode)
        elif name == "sed":
            if not self.sed(args, pos, opts, mode):
                return False
        elif name == "perl":
            if not self.perl_inplace(args):
                return False
            for p in [a for a in args if not a.startswith("-")]:
                self.hit("perl -i", p, mode)
        elif name in AWKS:
            self.awk(name, pos, opts, mode)
        elif name == "dd":
            for a in args:
                if a.startswith("of="):
                    self.hit("dd of=", a[3:], mode)
        elif name == "tar":
            self.tar(args, desc)
        elif name == "unzip":
            dirs = opts.get("-d", [])
            for d in dirs:
                self.hit("unzip -d", d, "tree")
            if not dirs and self.cwd_protected():
                self.hit("unzip (into the cwd)", self.cwd)
        elif name == "curl":
            for k in CURL_WRITE:
                for v in opts.get(k, []):
                    self.hit("curl " + k, v, mode)
            for v in opts.get("--output-dir", []):
                self.hit("curl --output-dir", v, "tree")
            if ("-O" in opts or "--remote-name" in opts or "--remote-name-all" in opts) \
                    and not opts.get("--output-dir") and self.cwd_protected():
                self.hit("curl -O (into the cwd)", self.cwd)
        elif name == "wget":
            hits = [(k, v) for k in WGET_WRITE for v in opts.get(k, [])]
            for k, v in hits:
                self.hit("wget " + k, v, "tree" if k in ("-P", "--directory-prefix") else mode)
            if not any(k in ("-O", "--output-document", "-P", "--directory-prefix")
                       for k, _ in hits) and self.cwd_protected():
                self.hit("wget (into the cwd)", self.cwd)
        elif name == "find":
            self.find(args)
        elif name == "git":
            gpos = [a for a in args if not a.startswith("-")]
            if gpos[:1] in (["rm"], ["mv"]):
                for p in gpos[1:]:
                    self.hit("git " + gpos[0], p, "removal")
            else:
                return False
        else:
            return False
        return True

    def sed(self, args, pos, opts, mode):
        inplace = any(o.startswith("--in-place") for o in opts)
        scripts = opts.get("-e", []) + opts.get("--expression", [])
        for a in args:
            if a.startswith("-") and not a.startswith("--"):
                for ch in a[1:]:
                    if ch == "i":
                        inplace = True
                        break
                    if ch in "efl":
                        break
        files = pos
        if not scripts and not opts.get("-f") and not opts.get("--file") and pos:
            scripts, files = [pos[0]], pos[1:]
        for s in scripts:
            for m in SED_W_RE.finditer(s):
                self.hit("sed w", m.group(1), mode)
        if inplace:
            for p in files:
                self.hit("sed -i", p, mode)
        return True

    def perl_inplace(self, args):
        for a in args:
            if a.startswith("-") and not a.startswith("--"):
                for ch in a[1:]:
                    if ch == "i":
                        return True
                    if ch in "eEMmIxlC0dD":
                        break
        return False

    def awk(self, name, pos, opts, mode):
        prog_given = bool(opts.get("-f"))
        prog = "" if prog_given or not pos else pos[0]
        files = pos if prog_given else pos[1:]
        for m in AWK_OUT_RE.finditer(prog):
            if m.group(1) == "|":
                self.walk(m.group(2).replace('\\"', '"'), 1)
            else:
                self.hit(name + " print >", m.group(2), mode)
        for m in AWK_SYSTEM_RE.finditer(prog):
            self.walk(m.group(1).replace('\\"', '"'), 1)
        if "inplace" in (opts.get("-i", []) + opts.get("--include", [])):
            for p in files:
                self.hit(name + " -i inplace", p, mode)

    def find(self, args):
        starts = []
        for a in args:
            if a.startswith(("-", "(", "!")):
                break
            starts.append(a)
        starts = starts or ["."]
        desc_hit = self.names_memory
        if "-delete" in args:
            for s in starts:
                self.hit("find -delete", s, "tree")
            if desc_hit:
                self.report("M2: find -delete, in a command that names memory")
        for k in ("-fprint", "-fprint0", "-fprintf", "-fls"):
            for i, a in enumerate(args):
                if a == k and i + 1 < len(args):
                    self.hit("find " + k, args[i + 1])
        i = 0
        while i < len(args):
            if args[i] in ("-exec", "-execdir", "-ok", "-okdir"):
                j = i + 1
                while j < len(args) and args[j] not in (";", "+"):
                    j += 1
                sub = args[i + 1:j]
                i = j
                if not sub:
                    continue
                for s in starts:
                    argv = [s if w == "{}" else w for w in sub]
                    r = self.lx.resolve([(w, ()) for w in argv])
                    if r is None:
                        continue
                    nm, a2, _ = r
                    before = len(self.found)
                    mutates = self.command(nm, [w for w, _ in a2], desc=True)
                    if mutates and desc_hit and len(self.found) == before:
                        self.report("M2: find -exec %s, in a command that names memory" % nm)
            i += 1

    def tar(self, args, desc=False):
        """tar writes its -f archive on create/append/update and into -C (or the cwd) on extract."""
        long_mode = {"--create": "c", "--append": "r", "--update": "u",
                     "--extract": "x", "--get": "x"}
        mode, files, dirs, i = set(), [], [], 0
        while i < len(args):
            a = args[i]
            nxt = args[i + 1] if i + 1 < len(args) else ""
            if a.startswith("--"):
                k, eq, v = a.partition("=")
                mode.add(long_mode.get(k, ""))
                if k in ("--file", "--directory"):
                    (files if k == "--file" else dirs).append(v if eq else nxt)
                    i += 0 if eq else 1
            elif a.startswith("-") or (i == 0 and re.fullmatch(r"[A-Za-z]+", a)):
                letters = a.lstrip("-")
                mode.update(letters)
                for letter, bucket in (("f", files), ("C", dirs)):
                    if letter in letters:
                        bucket.append(args[i + 1] if i + 1 < len(args) else "")
                        i += 1
            i += 1
        if mode & set("cruA"):
            for f in files:
                self.hit("tar -f", f)
        if "x" in mode:
            for d in dirs:
                self.hit("tar -C", d, "tree")
            if not dirs and self.cwd_protected():
                self.hit("tar -x (into the cwd)", self.cwd)


def main():
    try:
        d = json.loads(sys.stdin.buffer.read().decode("utf-8", "replace"))
    except Exception:
        return 0
    if not isinstance(d, dict) or d.get("tool_name") != "Bash":
        return 0
    ti = d.get("tool_input")
    cmd = ti.get("command") if isinstance(ti, dict) else None
    if not isinstance(cmd, str) or not cmd:
        return 0
    cmd = cmd.encode("utf-8", "replace").decode("utf-8")
    base = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
    cwd = d.get("cwd") if isinstance(d.get("cwd"), str) and d.get("cwd") else base
    names = "memory" in flatten(decode_ansi_c(cmd)).casefold()
    try:
        w = Walker(load_lexer(), base, cwd, names)
        w.walk(cmd)
    except Exception:
        if re.search(r"mem", cmd, re.I):
            sys.stdout.write("M2: the command names memory and could not be read; split it\n")
            return 1
        return 0
    if not w.found:
        return 0
    sys.stdout.buffer.write(("\n".join(w.found) + "\n").encode("utf-8", "replace"))
    return 1


if __name__ == "__main__":
    for _stream in (sys.stdin, sys.stdout, sys.stderr):  # the locale's code page on Windows
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8")
    sys.exit(main())
