"""Rules for guard-operator-sql.sh. Reads the PreToolUse JSON on stdin.

Exit 0: nothing to report. Exit 1: the violation line, then the remedy, on stdout.
Fails closed: a payload or command that mentions psql but cannot be parsed exits 1.

Inline SQL is what a psql invocation receives from the command text itself:
  -c / --command values (also inside a short-option cluster such as -qtAc),
  heredoc bodies and here-strings in the psql pipeline, and the words of every
  pipeline stage before psql (echo/printf text) other than file-path words.
A word holding whitespace and the word psql (bash -c '...', ssh host '...') is parsed
again as a command, up to MAX_DEPTH.
`psql -f <file>` and a migration tool's own apply command are never inspected.
"""
import json
import re
import shlex
import sys

MAX_DEPTH = 3
PSQL_OPTS_WITH_ARG = set("cdfhpUvoLPRFT")
HEREDOC_RE = re.compile(r"(?<!<)<<(?!<)(-?)[ \t]*(\\?)(['\"]?)([A-Za-z0-9_.-]+)\3")
PSQL_WORD_RE = re.compile(r"(?:^|[\s/;&|(`'\"])psql(?=[\s;&|)`'\"]|$)")
FILE_WORD_RE = re.compile(r"^[^\s]*(?:/[^\s]*|\.(?:sql|psql|gz|txt))$")
# Mutating anywhere outside comments, strings and quoted identifiers.
ANYWHERE = re.compile(
    r"\b(INSERT|UPDATE|DELETE|MERGE|ALTER|CREATE|DROP|TRUNCATE|GRANT|REVOKE)\b", re.I)
# Mutating or maintenance statements recognized only at statement start.
LEADING = re.compile(
    r"^\s*(DO|CALL|REFRESH|REINDEX|CLUSTER|VACUUM|COMMENT|LOCK|REASSIGN|IMPORT|SECURITY\s+LABEL)\b",
    re.I)
GEXEC = re.compile(r"\\gexec\b", re.I)
REMEDY = ("The operator runs only read-only SQL inline. Put the statement in a SQL file "
          "inside a runbook from the database domain's dba, then run that runbook step as "
          "written (`psql -v ON_ERROR_STOP=1 -f <file>` or the store tool's apply command).")


class Unparsable(Exception):
    pass


def strip_sql(sql):
    """Blank comments, '...' / E'...' strings and "..." identifiers; keep dollar bodies."""
    out, i, n = [], 0, len(sql)
    while i < n:
        two = sql[i:i + 2]
        if two == "--":
            j = sql.find("\n", i)
            i = n if j < 0 else j
            out.append(" ")
        elif two == "/*":
            depth, i = 1, i + 2
            while i < n and depth:
                if sql.startswith("/*", i):
                    depth, i = depth + 1, i + 2
                elif sql.startswith("*/", i):
                    depth, i = depth - 1, i + 2
                else:
                    i += 1
            out.append(" ")
        elif sql[i] in "'\"":
            q = sql[i]
            esc = q == "'" and i > 0 and sql[i - 1] in "eE" and (i < 2 or not sql[i - 2].isalnum())
            i += 1
            while i < n:
                if esc and sql[i] == "\\":
                    i += 2
                    continue
                if sql[i] == q:
                    if sql[i + 1:i + 2] == q:
                        i += 2
                        continue
                    break
                i += 1
            i += 1
            out.append(" x ")
        else:
            out.append(sql[i])
            i += 1
    return "".join(out)


def drop_parens(text):
    prev = None
    while prev != text:
        prev, text = text, re.sub(r"\([^()]*\)", " ", text)
    return text


def mutating(sql):
    """Return the first mutating construct in the SQL text, or None."""
    s = strip_sql(sql)
    if GEXEC.search(s):
        return "\\gexec"
    m = ANYWHERE.search(s)
    if m:
        return m.group(1).upper()
    for stmt in re.split(r";|\n(?=[ \t]*\\)", s):
        m = LEADING.match(stmt)
        if m:
            return re.sub(r"\s+", " ", m.group(1).upper())
        if re.match(r"\s*\\?copy\b", stmt, re.I) and re.search(r"\bfrom\b", drop_parens(stmt), re.I):
            return "COPY ... FROM"
    return None


def tokenize(line):
    lex = shlex.shlex(line, posix=True, punctuation_chars=";&|()<>")
    lex.whitespace_split = True
    try:
        return list(lex)
    except ValueError as e:
        raise Unparsable(str(e))


def is_psql(word):
    return word.rsplit("/", 1)[-1] == "psql"


def psql_commands(tokens):
    """-c / --command values among the words after a psql word."""
    found, k = [], 0
    while k < len(tokens):
        t = tokens[k]
        if t in ("-c", "--command"):
            if k + 1 < len(tokens):
                found.append(tokens[k + 1])
            k += 2
            continue
        if t.startswith("--command="):
            found.append(t[len("--command="):])
        elif re.match(r"^-[A-Za-z]+", t) and not t.startswith("--"):
            for pos, ch in enumerate(t[1:], start=1):
                if ch in PSQL_OPTS_WITH_ARG:
                    rest = t[pos + 1:]
                    arg = rest if rest else (tokens[k + 1] if k + 1 < len(tokens) else "")
                    if ch == "c":
                        found.append(arg)
                    if not rest:
                        k += 1
                    break
        k += 1
    return found


def balanced(line):
    try:
        tokenize(line)
        return True
    except Unparsable:
        return False


def split_lines(command):
    """Logical lines with their heredoc bodies: [(line, [bodies in order])]."""
    raw = command.replace("\\\n", " ").split("\n")
    out, i = [], 0
    while i < len(raw):
        line = raw[i]
        i += 1
        while i < len(raw) and not balanced(line):
            line += "\n" + raw[i]
            i += 1
        bodies = []
        for dash, _, _, delim in HEREDOC_RE.findall(line):
            body = []
            while i < len(raw):
                cur = raw[i]
                i += 1
                if (cur.lstrip("\t") if dash else cur) == delim:
                    break
                body.append(cur)
            bodies.append("\n".join(body))
        out.append((line, bodies))
    return out


def check(command, depth=0):
    if depth > MAX_DEPTH:
        raise Unparsable("nested too deep")
    for line, bodies in split_lines(command):
        tokens = tokenize(line)
        heredoc_ix = 0
        pipeline, pipelines = [[]], []
        seg_bodies = {}
        for t in tokens:
            if t in ("|", "|&"):
                pipeline.append([])
            elif t in (";", "&&", "||", "&", "(", ")", ";;"):
                pipelines.append(pipeline)
                pipeline = [[]]
            else:
                if t in ("<<", "<<-") and heredoc_ix < len(bodies):
                    seg_bodies.setdefault(id(pipeline[-1]), []).append(bodies[heredoc_ix])
                    heredoc_ix += 1
                pipeline[-1].append(t)
        pipelines.append(pipeline)
        for pl in pipelines:
            for seg in pl:
                for t in seg:
                    if re.search(r"\s", t) and PSQL_WORD_RE.search(t):
                        hit = check(t, depth + 1)
                        if hit:
                            return hit
            psql_at = [k for k, seg in enumerate(pl) if any(is_psql(t) for t in seg)]
            if not psql_at:
                continue
            last = psql_at[-1]
            sources = []
            for k, seg in enumerate(pl[:last + 1]):
                sources += seg_bodies.get(id(seg), [])
                for j, t in enumerate(seg):
                    if t == "<<<" and j + 1 < len(seg):
                        sources.append(seg[j + 1])
                if k in psql_at:
                    start = next(j for j, t in enumerate(seg) if is_psql(t))
                    sources += psql_commands(seg[start + 1:])
                else:
                    words = [t for t in seg[1:] if t not in ("<<", "<<-", "<<<")
                             and not FILE_WORD_RE.match(t)]
                    sources.append(" ".join(words))
            for src in sources:
                hit = mutating(src)
                if hit:
                    return hit
    return None


def main():
    raw = sys.stdin.read()
    try:
        data = json.loads(raw)
    except ValueError:
        if "psql" in raw:
            print("guard-operator-sql: the tool input could not be parsed; a psql call "
                  "is not run unchecked.")
            print(REMEDY)
            return 1
        return 0
    if not isinstance(data, dict) or data.get("tool_name") != "Bash":
        return 0
    command = (data.get("tool_input") or {}).get("command") or ""
    if not isinstance(command, str) or "psql" not in command:
        return 0
    try:
        hit = check(command)
    except Unparsable as e:
        print("guard-operator-sql: the psql command could not be parsed (%s); it is not "
              "run unchecked." % e)
        print(REMEDY)
        return 1
    if hit:
        print("guard-operator-sql: inline SQL passed to psql contains %s, which changes the "
              "store or its objects." % hit)
        print(REMEDY)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
