#!/usr/bin/env bash
set -euo pipefail

# Regression cases: python3 packs/core/hooks/tests/guard-secret-output.cases.py (from the repo root).
# PreToolUse(Bash) — secret-file guards for the main context AND every sub-agent
# (hooks are the only cross-agent gate). Both rules block with exit 2; set
# HOOK_MODE=advisory to downgrade to a non-blocking warning.
#
# Worktree rule: blocks a write under `.claude/worktrees/` whose destination
# basename is a secret name (`.env`-family or private key, templates excluded) or
# whose source is a `.env`-family file. Write sites: cp/mv/ln/rsync/install
# (operands, -t, xargs, find/fd exec, bash -c, eval), tee arguments, and output
# redirect targets. Destinations resolve against the input `cwd` and any
# preceding `cd`. Runs only when python is available.
#
# Dump rule: blocks when a whole-file dump tool (cat/tail/head/less/more/nl/xxd/
# od/strings/bat/batcat) is used as a command word AND the command references a
# secret file: a `.env`-family file (excluding *.example/*.sample/*.template/
# *.dist) or a private key (id_rsa/id_ed25519/id_ecdsa/*.pem/*.p12/*.pfx).
# Filtered reads (grep/rg/awk/sed selecting fields) are NOT flagged.
#
# This is a mechanical backstop for the clearest leak class only. It cannot
# catch a wrong redaction field-index or a secret hiding in a .log — those are
# the discipline in .claude/rules/salvia/core/secret-handling.md (no hand-rolled
# redaction; filter a file that might hold a secret).
#
# Heredoc bodies are dropped before both rules. The dump rule also blanks
# quoted-string contents; the worktree rule reads quoted words as arguments but
# never treats a word containing whitespace as a file path.

HOOK_MODE="${HOOK_MODE:-blocking}"

# shellcheck source=./_lib.sh
. "$(dirname "$0")/_lib.sh"

hook_parse || exit 0
hook_fail_closed_on_parse "Secret-handling guard" "$HOOK_MODE"
[ "$HOOK_TOOL_NAME" = "Bash" ] || exit 0

# Secret .env suffixes are listed positively so example/sample/template/dist/md
# never match.
ENV_SECRET='\.env([^A-Za-z0-9.]|$)|\.env\.(local|development|dev|production|prod|staging|stage|test|ci|secret|secrets|vault|key|keys|backfill|tagger)'
KEY_SECRET='(^|[^A-Za-z0-9._-])(id_rsa|id_ed25519|id_ecdsa)([^A-Za-z0-9]|$)|\.pem([^A-Za-z]|$)|\.p12([^A-Za-z]|$)|\.pfx([^A-Za-z]|$)'

emit() {  # $1 = message
  if [ "$HOOK_MODE" = "blocking" ]; then
    printf '%s\n' "$1" >&2
    exit 2
  fi
  printf '(advisory) %s\n' "$1" >&2
  exit 0
}

WORKTREE_MSG="Secret-handling guard: this command copies, moves, links or writes a .env-family (or private-key) file into .claude/worktrees/.
A production-pointing .env.local inside a worktree makes that worktree's local build, start and smoke run against production.
Instead:
  - build and smoke the worktree against the local stack: pnpm build:local / pnpm smoke:local
  - pass any other variable through the shell environment of that one command (VAR=value pnpm ...); never place a .env-family file in a worktree
Templates (.env.example/.sample/.template/.dist) are not blocked. Set HOOK_MODE=advisory to downgrade to a warning."

# The python scan exits 3 when the worktree rule matches. Otherwise it prints the
# command with heredoc bodies dropped and quoted-string contents blanked (same
# approach as enforce-modern-cli.sh) for the dump rule.
CMD=""
if [ -n "${HOOK_PY:-}" ]; then
  scan_rc=0
  CMD="$(printf '%s' "$HOOK_INPUT_RAW" | ENV_SECRET="$ENV_SECRET" KEY_SECRET="$KEY_SECRET" "$HOOK_PY" -c '
import json, os, re, sys
try:
    data = json.load(sys.stdin)
    cmd = (data.get("tool_input") or {}).get("command") or ""
except Exception:
    sys.exit(0)
NL, TAB, SQ, DQ, BS = chr(10), chr(9), chr(39), chr(34), chr(92)
op = re.compile(r"<<-?\s*\\?[" + DQ + SQ + r"]?([A-Za-z_][A-Za-z0-9_]*)")
lines, inh, delim, dash = [], False, "", False
for ln in cmd.split(NL):
    if inh:
        if (ln.lstrip(TAB) if dash else ln) == delim:
            inh = False
        continue
    m = op.search(ln)
    if m:
        dash = ln[m.start():m.start() + 3] == "<<-"
        delim, inh = m.group(1), True
    lines.append(ln)
cmd = NL.join(lines)

ENV = re.compile(os.environ.get("ENV_SECRET") or "(?!)")
KEY = re.compile(os.environ.get("KEY_SECRET") or "(?!)")
WT = re.compile(r"/\.claude/worktrees(/|$)")
OPS = re.compile(r"&>>|&>|&&|\|\||\|&|>>|>\||>&|<<<|<<-|<<|<>|<&|;;|[<>;&|()`]|" + NL)
OUT = (">", ">>", ">|", "&>", "&>>", "<>")
WRAP = ("sudo", "doas", "env", "command", "nohup", "time", "exec", "nice", "timeout", "stdbuf", "{", "!")
EXEC = ("-exec", "-execdir", "-ok", "-okdir", "-x", "--exec", "-X", "--exec-batch")
COPY = {"cp": "tS", "mv": "tS", "ln": "tS", "install": "tSmog", "rsync": "efBTM"}
LONG = ("target-directory", "suffix", "mode", "owner", "group", "exclude", "include", "filter",
        "exclude-from", "include-from", "files-from", "rsh", "link-dest", "compare-dest",
        "copy-dest", "backup-dir", "temp-dir", "partial-dir")

def is_env(w):
    return bool(ENV.search(w)) and not re.search(r"\s", w)

def base(w):
    return w.lstrip(BS).rsplit("/", 1)[-1]

def resolve(p, cwd):
    return os.path.normpath(os.path.join(cwd, os.path.expandvars(os.path.expanduser(p))))

def into_wt(p, cwd):
    return bool(WT.search(resolve(p, cwd)))

def secret_dest(p, cwd):
    name = os.path.basename(resolve(p, cwd))
    return into_wt(p, cwd) and bool(ENV.search(name) or KEY.search(name))

def lex(s):
    toks, cur, i, n = [], None, 0, len(s)
    while i < n:
        c = s[i]
        if c == SQ:
            j = s.find(SQ, i + 1)
            j = n if j < 0 else j
            cur, i = (cur or []) + [s[i + 1:j]], j + 1
        elif c == DQ:
            j, part = i + 1, []
            while j < n and s[j] != DQ:
                esc = s[j] == BS and s[j + 1:j + 2] in (DQ, BS, "$", "`", NL)
                part.append(s[j + 1] if esc else s[j])
                j += 2 if esc else 1
            cur, i = (cur or []) + part, j + 1
        elif c == BS:
            if s[i + 1:i + 2] not in ("", NL):
                cur = (cur or []) + [s[i + 1]]
            i += 2
        elif c == "$" and s[i + 1:i + 2] == "(":
            j, depth = i + 1, 0
            while j < n:
                depth += (s[j] == "(") - (s[j] == ")")
                j += 1
                if depth == 0:
                    break
            cur, i = (cur or []) + [s[i:j]], j
        elif c in (" ", TAB):
            if cur is not None:
                toks.append(("w", "".join(cur)))
            cur, i = None, i + 1
        elif c == "#" and cur is None:
            j = s.find(NL, i)
            i = n if j < 0 else j
        else:
            m = OPS.match(s, i)
            if not m:
                cur, i = (cur or []) + [c], i + 1
                continue
            o = m.group(0)
            redir = o[0] in "<>" or o[:2] == "&>"
            if cur is not None and not (redir and "".join(cur).isdigit()):
                toks.append(("w", "".join(cur)))
            toks.append(("r" if redir else "op", o))
            cur, i = None, m.end()
    if cur is not None:
        toks.append(("w", "".join(cur)))
    return toks

def unwrap(ws):
    k, wrapped = 0, False
    while k < len(ws):
        w = ws[k]
        if base(w) in WRAP:
            wrapped = True
        elif not (re.match(r"[A-Za-z_][A-Za-z0-9_]*=", w) or (wrapped and w[:1] in "-0123456789")):
            break
        k += 1
    return ws[k:]

def calls(ws, indirect=False):
    ws = unwrap(ws)
    v = base(ws[0]) if ws else ""
    if v == "xargs":
        k = 1
        while k < len(ws) and ws[k].startswith("-"):
            k += 2 if ws[k] in ("-I", "-n", "-L", "-P", "-s", "-d", "-E", "-a") else 1
        return calls(ws[k:], True)
    if v in ("find", "fd", "fdfind"):
        out = []
        for k, w in enumerate(ws):
            if w in EXEC:
                end = next((j for j in range(k + 1, len(ws)) if ws[j] in (";", "+")), len(ws))
                out += calls(ws[k + 1:end], True)
        return out
    return [(v, ws[1:], indirect)] if v in COPY else []

def target(v, args):
    ops, dest, i, eoo = [], None, 0, False
    while i < len(args):
        a = args[i]
        i += 1
        if eoo or a == "-" or not a.startswith("-"):
            ops.append(a)
        elif a == "--":
            eoo = True
        elif a.startswith("--"):
            name, eq, val = a[2:].partition("=")
            if name in LONG and not eq and i < len(args):
                val, i = args[i], i + 1
            if name == "directory" and v == "install":
                return None
            if name == "target-directory":
                dest = val
        else:
            for j, ch in enumerate(a[1:], 1):
                if ch == "d" and v == "install":
                    return None
                if ch in COPY[v]:
                    val = a[j + 1:]
                    if not val and i < len(args):
                        val, i = args[i], i + 1
                    if ch == "t":
                        dest = val
                    break
    if dest is not None:
        return dest, ops
    if v == "ln" and len(ops) == 1:
        return ".", ops
    return (ops[-1], ops[:-1]) if len(ops) > 1 else None

def scan(cmd, cwd):
    pipes, words, redirs, pend = [[]], [], [], None
    for kind, val in lex(cmd) + [("op", ";")]:
        if kind == "w" and pend:
            redirs.append((pend, val))
            pend = None
        elif kind == "w":
            words.append(val)
        elif kind == "r":
            pend = val
        else:
            pipes[-1].append((words, redirs))
            words, redirs, pend = [], [], None
            if val not in ("|", "|&"):
                pipes.append([])
    for members in pipes:
        outs, data_refs, name_refs = [], False, False
        for words, redirs in members:
            ws = unwrap(words)
            v = base(ws[0]) if ws else ""
            outs += [t for o, t in redirs if o in OUT or (o == ">&" and not (t.isdigit() or t == "-"))]
            if v == "tee":
                outs += [w for w in ws[1:] if not w.startswith("-")]
                continue
            env = any(is_env(w) for w in ws)
            name_refs = name_refs or env
            data_refs = data_refs or (env and v not in ("echo", "printf")) or any(
                o == "<" and is_env(t) for o, t in redirs)
            if v in ("bash", "sh", "zsh"):
                k = next((k for k, w in enumerate(ws[1:], 1) if re.fullmatch(r"-[A-Za-z]*c[A-Za-z]*", w)), 0)
                if k and k + 1 < len(ws) and scan(ws[k + 1], cwd):
                    return True
            if v == "eval" and scan(" ".join(ws[1:]), cwd):
                return True
        if any(secret_dest(t, cwd) or (data_refs and into_wt(t, cwd)) for t in outs):
            return True
        for words, _ in members:
            for v, args, indirect in calls(words):
                hit = target(v, args)
                if hit and into_wt(hit[0], cwd) and (secret_dest(hit[0], cwd) or any(
                        is_env(s) for s in hit[1]) or (indirect and name_refs)):
                    return True
        for words, _ in members:
            if words[:1] in (["cd"], ["pushd"]) and words[1:2] != ["-"]:
                cwd = resolve(next((w for w in words[1:] if not w.startswith("-")), "~"), cwd)
    return False

try:
    if scan(cmd, data.get("cwd") or os.getcwd()):
        sys.exit(3)
except Exception:
    pass

res, st, i, n = [], 0, 0, len(cmd)
while i < n:
    c = cmd[i]
    if st == 0:
        res.append(c)
        st = 1 if c == SQ else 2 if c == DQ else 0
    elif st == 1:
        st = 0 if c == SQ else 1
        res.append(c if c in (SQ, NL) else " ")
    else:
        if c == DQ:
            st = 0; res.append(c)
        elif c == "\\" and i + 1 < n:
            res.append(" "); res.append(NL if cmd[i + 1] == NL else " "); i += 1
        else:
            res.append(c if c == NL else " ")
    i += 1
sys.stdout.buffer.write("".join(res).encode("utf-8", "replace"))
' 2>/dev/null)" || scan_rc=$?
  [ "$scan_rc" -ne 3 ] || emit "$WORKTREE_MSG"
elif command -v jq >/dev/null 2>&1; then
  CMD="$(printf '%s' "$HOOK_INPUT_RAW" | jq -r '.tool_input.command // ""' 2>/dev/null || true)"
fi
[ -n "$CMD" ] || exit 0

# A dump tool counts only at command-word position: line start or right after a
# shell separator ; | & ( { ` (so it is the actual reader, not e.g. a filename).
boundary='(^|[;&|({`])[[:space:]]*'
matches_cmd() {  # $1 = command word (may be alternation)
  printf '%s' "$CMD" | grep -Eq "${boundary}($1)([[:space:]]|[;&|)<>]|\$)"
}
has() { printf '%s' "$CMD" | grep -Eq "$1"; }

# Any whole-file dump tool used as a command word?
matches_cmd 'cat|bat|batcat|tail|head|less|more|nl|xxd|od|strings' || exit 0

REASON=""
if has "$ENV_SECRET"; then
  REASON="a .env-family secret file"
elif has "$KEY_SECRET"; then
  REASON="a private-key file"
fi
[ -n "$REASON" ] || exit 0

MSG="Secret-handling guard: this command dumps $REASON to stdout, which persists in the session transcript.
Read it through a filter instead so the secret never reaches output:
  - extract only the field you need: grep -v <token> / awk -F= '/^KEY=/{...}' (then pipe into the consumer with output redirected)
  - or verify by PROPERTY, not value: HTTP status, file mode, length, a JWT role claim.
Never cat/tail/echo a secret file, and never hand-roll a 'print the redacted value'.
See .claude/rules/salvia/core/secret-handling.md. Set HOOK_MODE=advisory to downgrade to a warning."

emit "$MSG"
