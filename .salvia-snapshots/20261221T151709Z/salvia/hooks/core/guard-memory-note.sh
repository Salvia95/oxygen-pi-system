#!/usr/bin/env bash
# PreToolUse (Write|Edit|MultiEdit|NotebookEdit, Bash): a subagent never writes a memory
# note, a bundle, or an inbox fragment. Notes are injected into every later session and
# matching subagent, so only the main context rewrites them, and fragments enter the inbox
# only through memory.sh in the main context (.claude/skills/memory-note/SKILL.md).
#   M1  a file tool whose path is made absolute, normalized and symlink-resolved before
#       matching, so `./`, `//`, `x/..` and a symlinked parent do not slip past.
#   M2  a Bash command that writes there (redirect, tee, cp/mv/install/rsync/ln, rm,
#       sed -i, truncate, tar, curl/wget, find -exec, ...) wherever the code runs (bash -c,
#       eval, stdin scripts, wrappers), or runs memory.sh with a mutating subcommand; rules
#       in guard-memory-note.py. Reading (rg, bat, memory.sh check|count|active) passes.
#   Input that cannot be parsed blocks: it cannot show it comes from the main context.
# Always blocks; HOOK_MODE is ignored.
set -euo pipefail

# shellcheck source=./_lib.sh
. "$(dirname "$0")/_lib.sh"

hook_parse || exit 0

# Input that could not be parsed cannot prove it comes from the main context: block.
if [ -n "$HOOK_PARSE_FAILED" ]; then
  printf 'M1: the hook input could not be parsed, so this call cannot be shown to come from the main context; a subagent does not write .claude/memory/{notes,archive,inbox}.\n' >&2
  exit 2
fi

# Main context: allowed.
[ -n "$HOOK_AGENT_ID" ] || [ -n "$HOOK_AGENT_TYPE" ] || exit 0

BASE="${CLAUDE_PROJECT_DIR:-$(pwd)}"

# The M1 and M2 rules each run under a 7 s cap (8 s worst case with the kill), inside the
# hook's 10 s timeout, so a slow rule cannot outlast the hook and pass by timing out;
# `-k 1` sends SIGKILL 1 s after SIGTERM, so a python that ignores SIGTERM cannot outlive
# the hook either. One call runs at most one of them (M2 for Bash, M1 for the file tools),
# so the cap is not shared.
TMO=()
command -v timeout >/dev/null 2>&1 && TMO=(timeout -k 1 7)

if [ "$HOOK_TOOL_NAME" = Bash ]; then
  # Every subagent Bash call is lexed: a keyword gate cannot see a symlinked path
  # (`echo x > lnk/notes/a.md`) or a target built at run time.
  # No python: the Bash rule cannot lex the command and passes, like the other Bash guards.
  [ -n "${HOOK_PY:-}" ] || exit 0
  rc=0
  MSG="$(printf '%s' "$HOOK_INPUT_RAW" | "${TMO[@]}" "$HOOK_PY" -I -X utf8 "$(dirname "$0")/guard-memory-note.py" "$BASE" 2>/dev/null)" || rc=$?
  if [ "$rc" -ne 0 ] && [ "$rc" -ne 1 ]; then
    # The rule timed out (124), was killed after ignoring SIGTERM (137), or failed to run:
    # a subagent call blocks.
    MSG="M2: the memory rule could not finish on this command (exit $rc); split it into plain commands"
  elif [ "$rc" -ne 1 ] || [ -z "$MSG" ]; then
    exit 0
  fi
  printf '%s\nA subagent does not change .claude/memory/{notes,archive,inbox}. Read with rg/bat or memory.sh check|count|active; report the state change in your final message, and the main context records it through .claude/skills/memory-note/SKILL.md.\n' "$MSG" >&2
  exit 2
fi

case "$HOOK_TOOL_NAME" in
  Write|Edit|MultiEdit|NotebookEdit) ;;
  *) exit 0 ;;
esac
SHOWN="the target path"

block() {
  printf 'M1: a subagent does not write %s. Report the state change in your final message; the main context records it through .claude/skills/memory-note/SKILL.md.\n' "$SHOWN" >&2
  exit 2
}

# The path is re-read from the raw input as one string, so file_path and notebook_path are
# judged by the same parse. Any control character in it blocks.
if [ -n "${HOOK_PY:-}" ]; then
  # Every spelling the write could land on: lexical normalization (what the file tools do
  # with the path), that form with symlinks resolved, and the raw form resolved by the
  # kernel's rules (a symlink before `..`). Any one inside the protected dirs, compared
  # case-folded as well, blocks. A timeout or kill (realpath on a hung filesystem) blocks.
  verdict="$(printf '%s' "$HOOK_INPUT_RAW" | "${TMO[@]}" "$HOOK_PY" -c '
import json, os, re, sys
ti = json.loads(sys.stdin.read()).get("tool_input") or {}
p = ti.get("file_path") or ti.get("notebook_path") or ""
if not isinstance(p, str):
    print("block " + json.dumps(p)); sys.exit(0)
if not p:
    print("pass"); sys.exit(0)
shown = json.dumps(p, ensure_ascii=True)
if re.search(r"[\x00-\x1f\x7f]", p):
    print("block " + shown); sys.exit(0)
p = p.replace("\\", "/")
if not os.path.isabs(p):
    p = os.path.join(sys.argv[1], p)
forms = {os.path.normpath(p), os.path.realpath(os.path.normpath(p)), os.path.realpath(p)}
pat = re.compile(r"(^|/)\.claude/memory/(notes|archive|inbox)(/|$)")
hit = any(pat.search(f) or pat.search(f.casefold()) for f in forms)
print(("block " if hit else "pass ") + shown)
' "$BASE" 2>/dev/null)" || verdict="block"
  [ "${verdict#* }" != "$verdict" ] && SHOWN="${verdict#* }"
  [ "${verdict%% *}" = "pass" ] || block
  exit 0
fi

# No python (jq parsed the input): read the path as one JSON-escaped string, block on any
# escaped control character, then a lexical check. Collapse `//` and `/./`; a path that
# still holds `..` and names .claude cannot be judged here, so it blocks.
raw="$(printf '%s' "$HOOK_INPUT_RAW" | jq -r '(.tool_input.file_path // .tool_input.notebook_path // "") | tostring | @json' 2>/dev/null)" || block
SHOWN="$raw"
s="${raw#\"}"
s="${s%\"}"
[ -n "$s" ] || exit 0
case "${s//\\\\/}" in
  *\\[nrtbfu]*) block ;;
esac
REL="${s//\\//}"
n="/${REL,,}/"
while :; do
  m="${n//\/\//\/}"
  m="${m//\/.\//\/}"
  [ "$m" = "$n" ] && break
  n="$m"
done
case "$n" in
  */.claude/memory/notes/*|*/.claude/memory/archive/*|*/.claude/memory/inbox/*) block ;;
  */../*) case "$n" in */.claude/*) block ;; esac ;;
esac
exit 0
