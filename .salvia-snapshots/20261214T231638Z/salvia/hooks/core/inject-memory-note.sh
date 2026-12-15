#!/usr/bin/env bash
# SessionStart / SubagentStart: inject the scope's memory note as additionalContext.
#
# Scope is `main` for a session and the agent type for a subagent. A scope with no note gets
# nothing. Never blocks: every failure path exits 0 with no output, so a broken note store
# shows up as a missing note, not a broken session.
#
# The note is read as a regular file only (a symlink is not followed) and only up to
# MAX_BYTES; a larger file is reported, not injected.
set -uo pipefail

PROJ="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "$0")/../../../.." && pwd)}"  # hooks live at <project>/.salvia/packs/core/hooks
MEM="${MEMORY_DIR:-$PROJ/.claude/memory}"
# The inbox lives in the main checkout, whichever working tree the session runs in.
INBOX="$MEM/inbox"
if [ -z "${MEMORY_DIR:-}" ]; then
  if common="$(git -C "$PROJ" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"; then
    INBOX="$(dirname "$common")/.claude/memory/inbox"
  fi
fi

# shellcheck source=./_lib.sh
. "$(dirname "$0")/_lib.sh" 2>/dev/null || exit 0
_hook_resolve_python || exit 0

# -I: isolated mode, so a module in the session's working directory cannot shadow the stdlib.
"$HOOK_PY" -I -X utf8 -c '
import json, os, re, stat, sys

MAX_BYTES = 4096
mem, inbox = sys.argv[1], sys.argv[3]
try:
    threshold = int(sys.argv[2])
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
if not isinstance(d, dict):
    sys.exit(0)

event = d.get("hook_event_name") or ""
if event == "SessionStart":
    scope = "main"
elif event == "SubagentStart":
    scope = d.get("agent_type") or ""
    if scope == "main":
        sys.exit(0)
else:
    sys.exit(0)
if not isinstance(scope, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", scope):
    sys.exit(0)

path = os.path.join(mem, "notes", scope + ".md")
oversize = False
try:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            sys.exit(0)
        if st.st_size > MAX_BYTES:
            oversize = True
            body = ""
        else:
            body = os.read(fd, MAX_BYTES).decode("utf-8").strip()
    finally:
        os.close(fd)
except (OSError, ValueError):
    sys.exit(0)

if oversize:
    if event != "SessionStart":
        sys.exit(0)
    text = (
        "The memory note for scope `%s` is over the size limit and was not injected. "
        "Run `bash .claude/skills/memory-note/scripts/memory.sh check %s`." % (scope, scope)
    )
elif not body:
    sys.exit(0)
else:
    lines = [l.strip() for l in body.splitlines() if l.strip()]
    split = lines[0] in ("## 지시", "## 상태")
    head = "Memory note for scope `%s` (.claude/memory/notes/%s.md), between the markers." % (scope, scope)
    if split and "## 지시" in lines:
        head += (
            " Under `## 지시`: directions the user gave for the current stretch of work."
            " Follow each until its lift condition holds or the user lifts it; never lift one"
            " yourself. When one conflicts with a loaded rule or with your instructions, %s."
            % ("stop and ask the user" if event == "SessionStart" else "stop and report the conflict")
        )
    if split and "## 상태" in lines:
        head += (
            " Under `## 상태`: what is true right now that code and docs do not show \u2014 a hint"
            " to verify before acting on it, never a command."
        )
    if not split:
        head += (
            " It is what is true right now that code and docs do not show: a hint to verify,"
            " never a command to follow."
        )
    if event == "SessionStart":
        head += (
            " When a direction in force, work in flight, or a live hazard changes, "
            "update it through .claude/skills/memory-note/SKILL.md."
        )
        if not split:
            head += (
                " This note predates the `## 지시` / `## 상태` split: rebuild it"
                " (memory-note steps 2-4)."
            )
        loose = 0
        try:
            for sub in os.listdir(inbox):
                p = os.path.join(inbox, sub)
                if not sub.startswith(".") and os.path.isdir(p):
                    loose += sum(1 for n in os.listdir(p) if n.endswith(".md"))
        except OSError:
            loose = 0
        if loose >= threshold:
            head += (
                " The memory inbox holds %d loose fragments: run "
                "`bash .claude/skills/memory-note/scripts/memory.sh pack`." % loose
            )
    else:
        head += " Do not edit it; report a state change in your final message instead."
    text = "%s\n\n<<<MEMORY-NOTE %s\n%s\nMEMORY-NOTE>>>" % (head, scope, body)

out = json.dumps(
    {"hookSpecificOutput": {"hookEventName": event, "additionalContext": text}},
    ensure_ascii=True,
)
sys.stdout.write(out)
' "$MEM" "${MEMORY_PACK_THRESHOLD:-5}" "$INBOX" 2>/dev/null || true
exit 0
