#!/usr/bin/env bash
set -euo pipefail

# PreToolUse(Bash) — enforce modern CLI tools over their legacy equivalents.
#   grep -> rg (ripgrep)    find -> fd    cat -> bat    ls -> eza
#
# `cd` is intentionally NOT enforced: zoxide's `z` is an interactive
# frecency-based jumper, unsuitable as a scripted `cd <path>` replacement.
#
# Blocks (exit 2) when a legacy tool is used as a command word AND its
# modern replacement is installed on this machine. If the replacement is
# missing the legacy tool is allowed, so this hook is safe to commit for
# teammates who have not installed the modern tools.
#
# Set HOOK_MODE=advisory to downgrade blocking to a non-blocking warning.
#
# Heredoc bodies and quoted-string contents are blanked before scanning
# (Python path) so tool names inside heredoc/quoted text are not flagged.
# The jq-only fallback skips this and may false-positive on such text.

HOOK_MODE="${HOOK_MODE:-blocking}"

# shellcheck source=./_lib.sh
. "$(dirname "$0")/_lib.sh"

hook_parse || exit 0
hook_fail_closed_on_parse "Modern CLI enforcement" "$HOOK_MODE"
[ "$HOOK_TOOL_NAME" = "Bash" ] || exit 0

# Extract the Bash command, then blank heredoc bodies and quoted-string
# contents before scanning, so a legacy tool name appearing inside heredoc
# or quoted text is not mistaken for a real invocation. The line-based
# HOOK_* fields in _lib.sh cannot carry multi-line commands, so parse
# tool_input.command directly from the raw stdin JSON.
CMD=""
if [ -n "${HOOK_PY:-}" ]; then
  CMD="$(printf '%s' "$HOOK_INPUT_RAW" | "$HOOK_PY" -c '
import json, sys, re
try:
    cmd = json.load(sys.stdin).get("tool_input", {}).get("command", "")
except Exception:
    sys.exit(0)
NL, TAB, SQ, DQ = chr(10), chr(9), chr(39), chr(34)
# 1. drop heredoc body lines (keep the operator line so cat can be exempted)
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
# 2. blank quoted-string contents (keep quote chars and newlines)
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
' 2>/dev/null)"
elif command -v jq >/dev/null 2>&1; then
  # jq fallback: no heredoc/quote blanking — a tool name inside heredoc or
  # quoted text may yield a false positive in this path.
  CMD="$(printf '%s' "$HOOK_INPUT_RAW" | jq -r '.tool_input.command // ""' 2>/dev/null || true)"
fi
[ -n "$CMD" ] || exit 0

# A legacy tool counts as "direct use" only at command-word position:
# start of a line, or right after a shell separator ; | & ( { `
boundary='(^|[;&|({`])[[:space:]]*'
matches_cmd() {  # $1 = command word
  printf '%s' "$CMD" | grep -Eq "${boundary}$1([[:space:]]|[;&|)<>]|\$)"
}
has() {  # $1 = extended-regex pattern present anywhere in CMD
  printf '%s' "$CMD" | grep -Eq "$1"
}
have() { command -v "$1" >/dev/null 2>&1; }  # tool installed?

VIOLATIONS=""
add() { VIOLATIONS="${VIOLATIONS}  $1"$'\n'; }

# grep -> rg  (fallback: the Claude built-in Grep tool, always available)
if have rg && matches_cmd grep; then
  add 'grep  ->  rg    (ripgrep; fallback: the Claude Grep tool)'
fi

# find -> fd  (replacement may be aliased: fd -> fdfind)
if { have fd || have fdfind; } && matches_cmd find; then
  add 'find  ->  fd    (binary may be `fdfind`)'
fi

# ls -> eza
if have eza && matches_cmd ls; then
  add 'ls    ->  eza'
fi

# cat -> bat  (replacement may be aliased: bat -> batcat)
# Exempt heredocs and cat-driven redirects — bat cannot stand in for those.
if { have bat || have batcat; } && matches_cmd cat \
   && ! has '<<' && ! has 'cat[[:space:]]*[<>]'; then
  add 'cat   ->  bat   (binary may be `batcat`)'
fi

[ -n "$VIOLATIONS" ] || exit 0

MSG="Modern CLI enforcement: this Bash command invokes a legacy tool directly.
Re-run using the modern replacement:
$(printf '%s' "$VIOLATIONS")
See .claude/rules/salvia/core/cli-tools.md. Set HOOK_MODE=advisory to downgrade to a warning."

if [ "$HOOK_MODE" = "blocking" ]; then
  printf '%s\n' "$MSG" >&2
  exit 2
else
  printf '(advisory) %s\n' "$MSG" >&2
  exit 0
fi
