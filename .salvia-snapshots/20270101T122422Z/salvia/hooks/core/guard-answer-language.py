"""Answer-language rule for guard-answer-language.sh. Reads the Stop hook JSON on stdin.

usage: guard-answer-language.py
Exit 1 with one line on stdout: the final answer holds none of the script the user's last message
is written in. Exit 0 otherwise, and whenever the transcript cannot be read or the stop already
follows a block (stop_hook_active).

The user's last message is the last transcript entry of type "user" a person typed: tool results,
meta and compact-summary entries, and text the harness adds (tagged blocks such as
<system-reminder>, hook feedback, continuation summaries, messages from other sessions) are
skipped. The final answer is the text of the last assistant message after it. Code fences, inline
code, URLs and identifier-like tokens (paths, file names, ids) are dropped from both before letters
are counted. No language is named: a script is
compared with a script, so the rule holds for whatever language the user writes in.
"""
import json
import re
import sys

MIN_USER_LETTERS = 2  # letters of the user's script in their message
MIN_ANSWER_LETTERS = 40  # Latin letters an answer needs before it counts as written in Latin

SCRIPTS = (
    ("Hangul", ((0xAC00, 0xD7A3), (0x1100, 0x11FF), (0x3130, 0x318F))),
    ("Kana", ((0x3040, 0x30FF), (0x31F0, 0x31FF))),
    ("Han", ((0x4E00, 0x9FFF), (0x3400, 0x4DBF))),
    ("Cyrillic", ((0x0400, 0x04FF),)),
    ("Greek", ((0x0370, 0x03FF),)),
    ("Arabic", ((0x0600, 0x06FF),)),
    ("Hebrew", ((0x0590, 0x05FF),)),
    ("Thai", ((0x0E00, 0x0E7F),)),
    ("Devanagari", ((0x0900, 0x097F),)),
)
HARNESS_PREFIXES = (
    "Stop hook feedback",
    "This session is being continued",
    "Another Claude session sent a message",
    "[Request interrupted",
    "Caveat:",
    "[SYSTEM NOTIFICATION",
)
TAGGED = re.compile(r"<([A-Za-z][\w-]*)(?:\s[^>]*)?>.*?</\1>", re.S)
CODE = re.compile(r"```.*?(```|$)|`[^`\n]*`", re.S)
URL = re.compile(r"https?://\S+")
IDENT = re.compile(r"\S*(\w[/\\._]\w|[0-9])\S*")  # paths, file names, ids (v2, x86_64); not a word before a period


def script_of(ch):
    o = ord(ch)
    for name, ranges in SCRIPTS:
        if any(lo <= o <= hi for lo, hi in ranges):
            return name
    if ch.isalpha() and (ch.isascii() or 0x00C0 <= o <= 0x024F):
        return "Latin"
    return None


def counts(text):
    text = IDENT.sub(" ", URL.sub(" ", CODE.sub(" ", text)))
    out = {}
    for ch in text:
        s = script_of(ch)
        if s:
            out[s] = out.get(s, 0) + 1
    return out


def texts(content, kind):
    """The text blocks of a message's content; None when it holds a tool result."""
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    parts = []
    for b in content:
        if not isinstance(b, dict):
            continue
        if b.get("type") == "tool_result" and kind == "user":
            return None
        if b.get("type") == "text" and isinstance(b.get("text"), str):
            parts.append(b["text"])
    return "\n".join(parts)


def typed_by_person(entry):
    if entry.get("isMeta") or entry.get("isCompactSummary") or entry.get("isSidechain"):
        return None
    text = texts((entry.get("message") or {}).get("content"), "user")
    if not text:
        return None
    text = TAGGED.sub(" ", text).strip()
    if not text or text.startswith(HARNESS_PREFIXES):
        return None
    return text


def last_exchange(lines):
    """(the user's last message, the final answer) from transcript lines; either may be None."""
    user, answer, answer_id = None, [], None
    for line in lines:
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if not isinstance(e, dict) or e.get("isSidechain"):
            continue
        if e.get("type") == "user":
            t = typed_by_person(e)
            if t is not None:
                user, answer, answer_id = t, [], None
        elif e.get("type") == "assistant" and user is not None:
            msg = e.get("message") or {}
            t = texts(msg.get("content"), "assistant")
            if not t or not t.strip():
                continue
            mid = msg.get("id")
            if mid is None or mid != answer_id:  # a new message: only the last one is the answer
                answer, answer_id = [], mid
            answer.append(t)
    return user, ("\n".join(answer) if answer else None)


def verdict(user, answer):
    if not user or not answer:
        return None
    u = counts(user)
    theirs = max((s for s in u if s != "Latin"), key=lambda s: u[s], default=None)
    # identifiers and paths in a message are Latin: the user's script needs a quarter of its letters
    if theirs is None or u[theirs] < MIN_USER_LETTERS or u[theirs] * 3 < u.get("Latin", 0):
        return None
    a = counts(answer)
    if a.get(theirs, 0) or a.get("Latin", 0) < MIN_ANSWER_LETTERS:
        return None
    return theirs


def main():
    try:
        event = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        return 0
    if not isinstance(event, dict) or event.get("stop_hook_active"):
        return 0
    path = event.get("transcript_path")
    if not isinstance(path, str) or not path:
        return 0
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            user, answer = last_exchange(f)
    except OSError:
        return 0
    theirs = verdict(user, answer)
    if not theirs:
        return 0
    print(f"The final answer holds no {theirs} text, but the user's last message is written in {theirs} "
          "(.claude/rules/salvia/core/working-preferences.md §Language). Write the answer again in the user's "
          "language; code, commands, paths and identifiers stay as they are. If the user asked for another "
          "language, end the turn again without changing it.")
    return 1


if __name__ == "__main__":
    for _stream in (sys.stdin, sys.stdout, sys.stderr):
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8")
    sys.exit(main())
