#!/usr/bin/env bash
# Shared helpers for Claude Code hooks. Source this file only; do not execute.
#
# Provides:
#   hook_parse — reads stdin JSON and populates HOOK_* variables.
#
# Parser resolution order: python → python3 → py → jq (see _hook_resolve_python).
# If none are available the function returns 1 and variables are empty,
# so each caller can short-circuit to a graceful "exit 0".

_hook_resolve_python() {
  [ -n "${HOOK_PY:-}" ] && return 0
  # "python" first so we skip the Microsoft Store "python3" stub on Windows
  # (which only prints a version prompt and swallows stdin).
  for candidate in python python3 py; do
    command -v "$candidate" >/dev/null 2>&1 || continue
    # Smoke-test: real interpreter must echo "ok" and exit 0.
    if [ "$("$candidate" -c 'import sys; sys.stdout.write("ok")' 2>/dev/null)" = "ok" ]; then
      HOOK_PY="$candidate"
      return 0
    fi
  done
  return 1
}

# Populate the HOOK_* variables from JSON on stdin.
# Fields emitted (empty string if missing):
#   HOOK_AGENT_ID          — subagent run id, absent in main context
#   HOOK_AGENT_TYPE        — subagent type (e.g. domain-planner)
#   HOOK_TOOL_NAME         — tool about to be invoked
#   HOOK_TOOL_PATH         — tool_input.path (Grep/Glob)
#   HOOK_TOOL_PATTERN      — tool_input.pattern (Grep/Glob)
#   HOOK_TOOL_GLOB         — tool_input.glob (Grep)
#   HOOK_TOOL_FILE_PATH    — tool_input.file_path (Write/Edit)
#   HOOK_INPUT_RAW         — the stdin JSON, for any field not listed here (python: re-encoded
#                            with every string made encodable, see below)
#   HOOK_PARSE_FAILED      — 1 when stdin held something but it could not be parsed; a guard
#                            that acts only on subagents must treat that as a subagent call
#                            (fail closed), never as the main context
#
# Each field holds its whole value, newlines and CRs included: the parser hands the fields
# over NUL-terminated, never one per line, so a newline cannot cut a value short or shift
# the fields after it. A NUL inside a value (JSON "\u0000"; a shell variable cannot hold
# one) arrives as \x01, so it still reads as a control character. A hook that decides
# anything from a path field rejects control characters with hook_has_ctrl.
# A lone surrogate (JSON "\ud800") cannot be encoded as UTF-8: every string is encoded with
# "replace" (the surrogate becomes "?") and written as bytes, and HOOK_INPUT_RAW is replaced
# by that re-encoded JSON, so a hook that re-reads it never crashes on the value.
hook_parse() {
  HOOK_INPUT_RAW="$(cat)"
  HOOK_AGENT_ID=""
  HOOK_AGENT_TYPE=""
  HOOK_TOOL_NAME=""
  HOOK_TOOL_PATH=""
  HOOK_TOOL_PATTERN=""
  HOOK_TOOL_GLOB=""
  HOOK_TOOL_FILE_PATH=""
  HOOK_PARSE_FAILED=""
  _HOOK_STATUS=""
  _HOOK_CLEAN=""

  if _hook_resolve_python; then
    _hook_read_fields < <(printf '%s' "$HOOK_INPUT_RAW" | "$HOOK_PY" -c '
import json, sys
def clean(v):
    if isinstance(v, str):
        return v.encode("utf-8", "replace").decode("utf-8")
    if isinstance(v, list):
        return [clean(x) for x in v]
    if isinstance(v, dict):
        return {clean(k): clean(x) for k, x in v.items()}
    return v
try:
    d = clean(json.loads(sys.stdin.buffer.read().decode("utf-8", "replace")))
    ti = d.get("tool_input")
    ti = ti if isinstance(ti, dict) else {}
    vals = ["ok"] + [d.get(k) for k in ("agent_id", "agent_type", "tool_name")]
    vals += [ti.get(k) for k in ("path", "pattern", "glob", "file_path")]
    vals.append(json.dumps(d, ensure_ascii=False))
except Exception:
    vals = ["bad"] + [None] * 8
out = "".join(str(v or "").replace("\0", "\x01") + "\0" for v in vals)
sys.stdout.buffer.write(out.encode("utf-8", "replace"))
' 2>/dev/null)
    [ "$_HOOK_STATUS" = ok ] && HOOK_INPUT_RAW="$_HOOK_CLEAN"
    _hook_parse_status
    return 0
  fi

  if command -v jq >/dev/null 2>&1; then
    # jq rejects a lone surrogate escape outright, so every surrogate escape becomes
    # U+FFFD in the raw text first (a valid pair turns into two; no guard needs it).
    HOOK_INPUT_RAW="$(printf '%s' "$HOOK_INPUT_RAW" \
      | sed -E 's/\\u[dD][89abAB][0-9a-fA-F]{2}/\\ufffd/g; s/\\u[dD][c-fC-F][0-9a-fA-F]{2}/\\ufffd/g')"
    _hook_read_fields < <(printf '%s' "$HOOK_INPUT_RAW" | jq -j '
      ["ok", .agent_id, .agent_type, .tool_name,
       (.tool_input | if type == "object" then (.path, .pattern, .glob, .file_path) else empty end)]
      | map((. // "") | tostring | gsub("\u0000"; "\u0001") + "\u0000") | add // ""' 2>/dev/null)
    _hook_parse_status
    return 0
  fi

  printf 'hook: no JSON parser found (tried python, python3, py, jq); skipping enforcement\n' >&2
  return 1
}

_hook_parse_status() {
  if [ "$_HOOK_STATUS" != ok ] && [[ $HOOK_INPUT_RAW == *[![:space:]]* ]]; then
    HOOK_PARSE_FAILED=1
  fi
  return 0
}

# hook_fail_closed_on_parse <guard name> [mode] — for a guard bound only to the Bash matcher:
# input that held something but could not be parsed may be any command, so block (exit 2).
# A mode other than `blocking` (the guard's HOOK_MODE) only warns.
hook_fail_closed_on_parse() {
  [ -n "${HOOK_PARSE_FAILED:-}" ] || return 0
  local msg="$1: the hook input could not be parsed, so the command cannot be checked; it is blocked."
  if [ "${2:-blocking}" = blocking ]; then
    printf '%s\n' "$msg" >&2
    exit 2
  fi
  printf '(advisory) %s\n' "$msg" >&2
  return 0
}

# Read the NUL-terminated fields hook_parse's parser writes: a status word, the seven
# fields, and (python) the re-encoded JSON. A short or failed parse leaves the rest empty.
_hook_read_fields() {
  IFS= read -r -d '' _HOOK_STATUS || return 0
  IFS= read -r -d '' HOOK_AGENT_ID || return 0
  IFS= read -r -d '' HOOK_AGENT_TYPE || return 0
  IFS= read -r -d '' HOOK_TOOL_NAME || return 0
  IFS= read -r -d '' HOOK_TOOL_PATH || return 0
  IFS= read -r -d '' HOOK_TOOL_PATTERN || return 0
  IFS= read -r -d '' HOOK_TOOL_GLOB || return 0
  IFS= read -r -d '' HOOK_TOOL_FILE_PATH || return 0
  IFS= read -r -d '' _HOOK_CLEAN || return 0
  return 0
}

# hook_has_ctrl <value> — exit 0 when the value holds a C0 control character (newline, CR,
# tab, a NUL delivered as \x01, ...) or DEL. No real path needs one, and a guard that
# matches a path lexically must not judge one: a directory named with a newline, followed
# by `..`, lands anywhere.
hook_has_ctrl() {
  local LC_ALL=C
  [[ $1 == *[$'\x01'-$'\x1f'$'\x7f']* ]]
}

# hook_policy <key> — the project's `.claude/salvia.json` `policy.<key>` value, or nothing when unset or
# unreadable (the caller treats nothing as the default). Python when available, else a jq read.
hook_policy() {
  local cfg
  cfg="$(hook_project_root)/.claude/salvia.json"
  [ -f "$cfg" ] || return 0
  if _hook_resolve_python; then
    "$HOOK_PY" -I -X utf8 -c 'import json,sys
try:
    v = (json.load(open(sys.argv[1])).get("policy") or {}).get(sys.argv[2])
except Exception:
    v = None
sys.stdout.write(v if isinstance(v, str) else "")' "$cfg" "$1" 2>/dev/null
  elif command -v jq >/dev/null 2>&1; then
    jq -r --arg k "$1" '(.policy // {})[$k] // empty' "$cfg" 2>/dev/null
  fi
}

# hook_project_root — the project the hook guards: $CLAUDE_PROJECT_DIR, else the superproject
# that holds the salvia submodule, else the work tree holding the hook. Prints nothing when
# none resolves.
hook_project_root() {
  if [ -n "${CLAUDE_PROJECT_DIR:-}" ]; then
    printf '%s' "$CLAUDE_PROJECT_DIR"
    return 0
  fi
  local here sup
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd -P)" || return 0
  sup="$(git -C "$here" rev-parse --show-superproject-working-tree 2>/dev/null)"
  [ -n "$sup" ] || sup="$(git -C "$here" rev-parse --show-toplevel 2>/dev/null)"
  printf '%s' "$sup"
}

# hook_workspace_paths <project-root> — print each workspace path from
# <project-root>/.claude/salvia.json (`workspaces.<name>.path`), one per line, with no
# leading `./` and no trailing `/`. A path of `.` prints `.` (the whole repo is one
# workspace). A missing file, a parse error or no parser prints nothing.
hook_workspace_paths() {
  local cfg="$1/.claude/salvia.json"
  [ -f "$cfg" ] || return 0
  if _hook_resolve_python; then
    "$HOOK_PY" -I -X utf8 -c '
import json, sys
try:
    ws = json.load(open(sys.argv[1], encoding="utf-8")).get("workspaces") or {}
except Exception:
    sys.exit(0)
for w in ws.values():
    p = (w or {}).get("path") if isinstance(w, dict) else None
    if not isinstance(p, str) or not p or any(ord(c) < 32 for c in p):
        continue
    p = p.strip("/")
    while p.startswith("./"):
        p = p[2:]
    print(p or ".")
' "$cfg" 2>/dev/null
  elif command -v jq >/dev/null 2>&1; then
    jq -r '(.workspaces // {}) | .[] | .path // empty' "$cfg" 2>/dev/null \
      | sed -e 's#^\./##' -e 's#/*$##' -e 's#^$#.#'
  fi
}

# hook_docs_root <project-root> — the documentation root (`docs.root` in
# <project-root>/.claude/salvia.json), with no leading `./` and no trailing `/`; `docs` when
# the key is absent, empty, unreadable, or holds a `..` segment or a control character.
hook_docs_root() {
  local cfg="$1/.claude/salvia.json" root=""
  if [ -f "$cfg" ]; then
    if _hook_resolve_python; then
      root="$("$HOOK_PY" -I -X utf8 -c '
import json, sys
try:
    d = json.load(open(sys.argv[1], encoding="utf-8")).get("docs")
except Exception:
    sys.exit(0)
p = d.get("root") if isinstance(d, dict) else None
if isinstance(p, str) and not any(ord(c) < 32 for c in p):
    p = p.strip("/")
    while p.startswith("./"):
        p = p[2:]
    if p and p != "." and ".." not in p.split("/"):
        sys.stdout.write(p)
' "$cfg" 2>/dev/null)" || root=""
    elif command -v jq >/dev/null 2>&1; then
      root="$(jq -r '(.docs // {}) | if type == "object" then (.root // "") else "" end | if type == "string" then . else "" end' "$cfg" 2>/dev/null \
        | sed -e 's#^\(\./\)*##' -e 's#/*$##')" || root=""
      case "/$root/" in */../*|/./) root="" ;; esac
      case "$root" in *$'\n'*) root="" ;; esac
    fi
  fi
  printf '%s' "${root:-docs}"
}

# hook_workspace_regex <project-root> — an ERE that matches a repo-relative path inside any
# configured workspace, anchored at the start. Prints nothing when no workspace is set; a
# workspace of `.` prints `^` (every path is workspace source).
hook_workspace_regex() {
  local p alt=""
  while IFS= read -r p; do
    [ -n "$p" ] || continue
    if [ "$p" = "." ]; then printf '^'; return 0; fi
    p="$(printf '%s' "$p" | sed -e 's/[][\.*^$+?(){}|]/\\&/g')"
    alt="${alt:+$alt|}$p"
  done < <(hook_workspace_paths "$1")
  [ -n "$alt" ] && printf '^(%s)(/|$)' "$alt"
  return 0
}
