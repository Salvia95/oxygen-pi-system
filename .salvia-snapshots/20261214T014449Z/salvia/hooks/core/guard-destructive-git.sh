#!/usr/bin/env bash
set -euo pipefail

# PreToolUse(Bash) — block git commands that destroy uncommitted work, and block
# rewrites of the repo's author identity.
#
# Every entry below corresponds to an incident or a reproduced bypass in this
# repo, not a hypothetical:
#
#   git restore <path>       2026-07-04 — an agent read "exclude these files from
#                            the commit" as "discard them", deleting another
#                            agent's uncommitted memory updates.
#   git clean                2026-07-04 — deleted three untracked new artifacts.
#                            Untracked files have no history; unrecoverable.
#   git stash                2026-08-28 — three subagents, two of them dispatched
#                            read-only, ran it to diff against the pre-change
#                            state. `git stash push` hard-resets the tree, and
#                            they ran while OTHER agents were editing different
#                            files, so it swept up in-flight work too.
#   git reset --hard         2026-08-28 — run during the very commit that added
#                            this hook, despite an explicit ban in the dispatch.
#                            Nothing was lost, but only because the tree happened
#                            to be clean.
#   git config user.email    2026-07-12 — an agent "fixed" the identity by
#                            writing a typo'd address (llls -> llms), landing
#                            commit 2aa1ec1 under the wrong author, then reported
#                            that value as correct.
#   git -C <dir> <cmd>       2026-11-12 — reproduced: every rule matched only
#                            `git <subcommand>`, so a global option in between
#                            (`git -C <dir> checkout <ref> -- <path>`) passed.
#   git show <rev>:<p> > <p> 2026-11-12 — reproduced: restoring a file from an
#                            old revision by redirect (or `| tee <p>`) overwrites
#                            it wholesale, destroying its other uncommitted edits.
#   sudo|env|bash -c|eval git, git after then/do/else, `git \<newline>stash`,
#   `git checkout .`, `git checkout <ref> <path>`
#                            2026-11-12 — reproduced: each passed, because git was
#                            only judged right after a separator, on one line, and
#                            a checkout pathspec only counted after `--`.
#   find -exec git, `case …) git`, bash <<< / $'…' / su|script|flock -c / watch,
#   `xargs git checkout --`, `git checkout README.md`
#                            2026-11-12 — reproduced in review: each passed, and
#                            `git checkout main # comment` was blocked.
#   cd x && git checkout <file>, git -C "$PWD" checkout <file>, unparsable input
#                            2026-11-12 — reproduced in a second review: a lone
#                            file name passed outside the call's cwd, and input
#                            jq could not parse passed with python absent.
#
# The lesson from the 2026-07-04 pair is that enumerating commands is not enough
# — each time, the next agent reached for a command that was not on the list. So
# this hook covers the whole working-tree-destruction family, including the
# lesser-known spellings (`git checkout -- <path>`, `git switch --discard-changes`,
# `git checkout -f`), not just the ones that have already caused damage.
#
# How a command is read:
#   - Every `git` at command-word position is judged on its own, including one
#     nested in `$(...)`, backticks, `(...)` or `{ ...; }` inside another
#     command, and one after an allowed `git stash list` / `git clean -n`.
#   - It also counts behind a wrapper (`sudo`, `env`, `command`, `exec`,
#     `timeout`, `xargs`, ...), an assignment, or a reserved word (`then`, `do`,
#     `else`, `!`, ...), as `/usr/bin/git`, and inside the script of
#     `bash|sh|zsh|dash|ksh -c` or `eval`. A backslash-newline joins lines, and
#     quotes or a backslash that only respell a word (`'git' "stash"`) are dropped.
#   - Global options before the subcommand (-C, -c, --git-dir, --work-tree, ...)
#     are skipped, with quoted, backslash-escaped and `$(...)` values kept whole.
#   - A redirect glued to a word (`git stash>log`) still ends that word.
#   - `git show` / `git cat-file` of a `<rev>:<path>` blocks when its output
#     reaches a file through `>`, `>|`, `&>`, `>&`, `2>&1 >`, `|&`, or a pipe
#     into tee / sponge / dd of= / cp|install /dev/stdin. A target passes only
#     when it resolves (realpath, symlinks followed) under /tmp or $TMPDIR, or is
#     /dev/null — every other target counts as the working tree.
#
# Non-destructive forms stay allowed on purpose, so the hook does not push anyone
# toward a workaround: `git reset` / `--soft` / `--mixed` (unstaging),
# `git restore --staged` (unstaging), `git clean -n` (dry run),
# `git stash list|show`, `git checkout <branch>` (also -b/-B/--orphan/--track
# with a start point), every `git config` read, and
# `git show <rev>:<path>` to stdout, into a reader, or into /tmp. Every block
# message names the non-destructive alternative.
#
# Set HOOK_MODE=advisory to downgrade blocking to a non-blocking warning.

HOOK_MODE="${HOOK_MODE:-blocking}"

# shellcheck source=./_lib.sh
. "$(dirname "$0")/_lib.sh"

hook_parse || exit 0
hook_fail_closed_on_parse "Destructive git guard" "$HOOK_MODE"
[ "$HOOK_TOOL_NAME" = "Bash" ] || exit 0

# The HOOK_* fields in _lib.sh are line-based and cannot carry a multi-line
# command, so read tool_input.command straight from the raw stdin JSON.
json_field() {
  if [ -n "${HOOK_PY:-}" ]; then
    printf '%s' "$HOOK_INPUT_RAW" | "$HOOK_PY" -c '
import json, sys
try:
    d = json.load(sys.stdin)
    v = d.get("tool_input", {}).get("command", "") if sys.argv[1] == "command" else d.get(sys.argv[1], "")
    sys.stdout.buffer.write((v if isinstance(v, str) else "").encode("utf-8", "replace"))
except Exception:
    sys.exit(0)
' "$1" 2>/dev/null || true
  elif command -v jq >/dev/null 2>&1; then
    if [ "$1" = "command" ]; then
      printf '%s' "$HOOK_INPUT_RAW" | jq -r '.tool_input.command // ""' 2>/dev/null || true
    else
      printf '%s' "$HOOK_INPUT_RAW" | jq -r --arg k "$1" '.[$k] // ""' 2>/dev/null || true
    fi
  fi
}
CMD="$(json_field command)"
[ -n "$CMD" ] || exit 0
CALL_CWD="$(json_field cwd)"
[ -d "$CALL_CWD" ] || CALL_CWD="$PWD"

# Byte semantics, so grep -b offsets and bash substrings agree on any text.
export LC_ALL=C

# --- regex building blocks (bash [[ =~ ]], POSIX ERE) ----------------------

Q="'"
BT='`'
DQ='"[^"]*"'
SQ="'[^']*'"
ESC='\\.'
CS='\$\([^()]*\)'
BQ='`[^`]*`'
UNIT="${DQ}|${SQ}|${ESC}|${CS}|${BQ}"
# Text of one simple command: quoted runs and substitutions are opaque, and it
# ends at the first unquoted `;`, `&` or `|`.
SEGCHARS="(${UNIT}|[^;&|\"${Q}${BT}\\\\])*"
# One shell word, and one that does not start with a dash (an option's value).
TC="(${UNIT}|[^[:space:];&|<>()\"${Q}${BT}\\\\])"
TOKEN="${TC}+"
VAL="(${UNIT}|[^-[:space:];&|<>()\"${Q}${BT}\\\\])${TC}*"
# Global options between `git` and the subcommand, each optionally taking a
# separate value: -C <dir>, -c k=v, --git-dir <d>, --work-tree=<d>, --no-pager.
GOPTS="([[:space:]]+-${TOKEN}([[:space:]]+${VAL})?)*"
# The start of one invocation, through the subcommand slot.
S="^[;&|({${BT}]?[[:space:]]*git${GOPTS}[[:space:]]+"
END='([^[:alnum:]_-]|$)'
SEG_RE="^(${SEGCHARS})"
WORD_RE="^[[:space:]]*([0-9]*(>>|>|<<<|<<|<)|${TOKEN})"

VIOLATIONS=""
# add <form + reason> <alternative>; a rule hit twice is reported once.
add() {
  local entry="  $1\n      instead: $2\n"
  case "$VIOLATIONS" in *"$entry"*) return 0 ;; esac
  VIOLATIONS="${VIOLATIONS}${entry}"
}

# --- per-invocation rules -------------------------------------------------

# checkout_paths <segment> — exit 0 when `git checkout` is given a pathspec
# without `--` (that form is the CO_PATH rule): two or more positionals (a ref
# and a path), one positional that can only be a path (`.`, `./x`, `../x`, `/x`,
# `:/x`, a glob), any positional with --ours / --theirs, or
# --pathspec-from-file. The values of -b / -B / --orphan are branch names, not
# positionals, and with -b / -B / --orphan / -t / --track / --detach the lone
# positional is a start point. Otherwise a lone positional passes only when it
# is proven to be a ref (`git rev-parse --verify "<name>^{commit}"`, or a
# remote-tracking `refs/remotes/*/<name>` that git would check out by DWIM)
# from the effective directory — the call's cwd, moved by a literal -C. A `-C`
# that cannot be resolved (`$(…)`, `$PWD`, a missing dir) or an earlier `cd`
# leaves the call's cwd as the place to look; a name built at run time is
# never proven.
checkout_paths() {
  local i=1 n w pos=0 first="" ours="" refmode="" dir="${CALL_CWD:-$PWD}"
  split_stage "$1"
  n=${#ARGV[@]}
  # Global options; these take a separate value unless written with `=`.
  while [ "$i" -lt "$n" ]; do
    w="${ARGV[$i]}"
    case "$w" in
      -C)
        unquote "${ARGV[$((i + 1))]:-}"
        case "$UNQ" in
          *'$'* | *'`'*) ;;
          /*) [ -d "$UNQ" ] && dir="$UNQ" ;;
          *) [ -d "$dir/$UNQ" ] && dir="$dir/$UNQ" ;;
        esac
        i=$((i + 2)) ;;
      -c | --git-dir | --work-tree | --namespace | --config-env | --super-prefix) i=$((i + 2)) ;;
      -*) i=$((i + 1)) ;;
      *) break ;;
    esac
  done
  unquote "${ARGV[$i]:-}"
  [ "$UNQ" = checkout ] || return 1
  for ((i = i + 1; i < n; i++)); do
    unquote "${ARGV[$i]}"; w="$UNQ"
    case "$w" in
      --) return 1 ;;
      -b | -B | --orphan) i=$((i + 1)); refmode=1 ;;
      -t | --track | --track=* | --detach) refmode=1 ;;
      --pathspec-from-file*) return 0 ;;
      --ours | --theirs) ours=1 ;;
      --*) ;;
      -?*)
        case "$w" in *[bB]) i=$((i + 1)); refmode=1 ;; esac
        case "$w" in *t*) refmode=1 ;; esac ;;
      *) pos=$((pos + 1)); [ -n "$first" ] || first="$w" ;;
    esac
  done
  [ "$pos" -ge 2 ] && return 0
  [ "$pos" -eq 1 ] || return 1
  [ -n "$ours" ] && return 0
  case "$first" in
    . | .. | ./* | ../* | /* | :* | *'*'* | *'?'* | *'['* | */) return 0 ;;
  esac
  [ -n "$refmode" ] && return 1
  [ "$first" = - ] && return 1
  case "$first" in *'$'* | *'`'*) return 0 ;; esac
  git -C "$dir" rev-parse --verify -q "$first^{commit}" >/dev/null 2>&1 && return 1
  [ -n "$(git -C "$dir" for-each-ref --count=1 "refs/remotes/*/$first" 2>/dev/null)" ] && return 1
  return 0
}

check_segment() {
  local seg="$1" re

  # reset --hard  (allow bare / --soft / --mixed: those only move the index)
  re="${S}reset([[:space:]].*)?[[:space:]]--hard${END}"
  if [[ $seg =~ $re ]]; then
    add 'git reset --hard          ->  BLOCKED   (discards every uncommitted edit)' \
        'git reset / --soft / --mixed to unstage; git merge --ff-only origin/main to sync main'
  fi

  # restore  (allow --staged/-S alone: that unstages. --worktree/-W discards.)
  re="${S}restore${END}"
  if [[ $seg =~ $re ]]; then
    local staged="${S}restore([[:space:]].*)?[[:space:]](--staged|-[a-zA-Z]*S[a-zA-Z]*)${END}"
    local worktree="${S}restore([[:space:]].*)?[[:space:]](--worktree|-[a-zA-Z]*W[a-zA-Z]*)${END}"
    if ! [[ $seg =~ $staged ]] || [[ $seg =~ $worktree ]]; then
      add 'git restore <path>        ->  BLOCKED   (discards the file'"'"'s uncommitted edits)' \
          'git restore --staged <path> to unstage; to keep a file out of a commit, just do not git add it'
    fi
  fi

  # checkout with a `--` pathspec
  re="${S}checkout([[:space:]].*)?[[:space:]]--([[:space:]]|$)"
  if [[ $seg =~ $re ]]; then
    add 'git checkout -- <path>    ->  BLOCKED   (overwrites the file'"'"'s uncommitted edits)' \
        'git diff <ref> -- <path> or git show <ref>:<path> to compare; edit the changed lines back by hand to revert part of a file'
  fi

  # checkout with a pathspec but no `--`: `git checkout .`, `git checkout <ref> <path>`
  re="${S}checkout${END}"
  if [[ $seg =~ $re ]] && checkout_paths "$seg"; then
    add 'git checkout [<ref>] <path>  ->  BLOCKED   (a pathspec, even without --, overwrites the file'"'"'s uncommitted edits)' \
        'git diff <ref> -- <path> or git show <ref>:<path> to compare; edit the changed lines back by hand to revert part of a file; plain git checkout <branch> to switch'
  fi

  # checkout, forced (also inside a short-flag cluster such as -qf / -fb)
  re="${S}checkout([[:space:]].*)?[[:space:]](-[a-zA-Z]*f[a-zA-Z]*|--force)${END}"
  if [[ $seg =~ $re ]]; then
    add 'git checkout -f           ->  BLOCKED   (discards uncommitted edits on the way)' \
        'plain git checkout <branch>, which refuses instead of discarding; commit your edits first if it does'
  fi

  # switch, forced or discarding
  re="${S}switch([[:space:]].*)?[[:space:]](-[a-zA-Z]*f[a-zA-Z]*|--force|--discard-changes)${END}"
  if [[ $seg =~ $re ]]; then
    add 'git switch --force        ->  BLOCKED   (discards uncommitted edits on the way)' \
        'plain git switch <branch>, which refuses instead of discarding; commit your edits first if it does'
  fi

  # clean  (allow -n / --dry-run, including combined short flags like -nd)
  re="${S}clean${END}"
  if [[ $seg =~ $re ]]; then
    re="${S}clean([[:space:]].*)?[[:space:]](-[a-zA-Z]*n[a-zA-Z]*|--dry-run)${END}"
    if ! [[ $seg =~ $re ]]; then
      add 'git clean                 ->  BLOCKED   (untracked files have no history)' \
          'git clean -n to preview; then rm only the exact files you created'
    fi
  fi

  # stash, any mutating form  (allow list / show)
  re="${S}stash${END}"
  if [[ $seg =~ $re ]]; then
    re="${S}stash[[:space:]]+(list|show)${END}"
    if ! [[ $seg =~ $re ]]; then
      add 'git stash                 ->  BLOCKED   (hard-resets the shared working tree)' \
          'git diff <ref> -- <path> or git show <ref>:<path> to compare; a WIP commit to set work aside'
    fi
  fi

  # --- author identity ----------------------------------------------------
  re="${S}config${END}"
  if [[ $seg =~ $re ]] && [[ $seg =~ user\.(email|name) ]]; then
    # Explicit read flags settle it — never a write.
    re="[[:space:]]--(get|get-all|get-regexp|list)${END}"
    if ! [[ $seg =~ $re ]]; then
      # A write is "<key> <value>", the `set`/`unset` subcommand form, or an
      # explicit mutating flag. The value charset excludes shell operators
      # (< > & | ; )) on purpose: a read like `... user.email 2>/dev/null` must
      # not read its own redirect as the "value" — that false positive was real.
      local kv="[[:space:]][\"${Q}]?user\.(email|name)[\"${Q}]?[[:space:]]+[^-[:space:]<>&|;)]"
      local sub="${S}config[[:space:]]+(set|unset)[[:space:]]"
      local flag="[[:space:]]--(unset|unset-all|add|replace-all)${END}"
      if [[ $seg =~ $kv ]] || [[ $seg =~ $sub ]] || [[ $seg =~ $flag ]]; then
        add 'git config user.email     ->  BLOCKED   (identity is fixed; never rewrite it)' \
            'git config --get user.email to read it; report a mismatch instead of fixing it'
      fi
    fi
  fi
}

# --- git show / cat-file <rev>:<path> written over a file ----------------

# Absolute, resolved roots of this repo: the main checkout and the worktree.
ROOTS=()
ROOTS_DONE=""
repo_roots() {
  [ -n "$ROOTS_DONE" ] && return 0
  ROOTS_DONE=1
  local d top common cwd
  cwd="$(json_field cwd)"
  for d in "${CLAUDE_PROJECT_DIR:-}" "$cwd" "$PWD"; do
    [ -n "$d" ] && [ -d "$d" ] || continue
    top="$(git -C "$d" rev-parse --show-toplevel 2>/dev/null || true)"
    [ -n "$top" ] && ROOTS+=("$(realpath -m -- "$top" 2>/dev/null || printf '%s' "$top")")
    common="$(git -C "$d" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
    [ "${common##*/}" = ".git" ] && ROOTS+=("$(realpath -m -- "${common%/.git}" 2>/dev/null || printf '%s' "${common%/.git}")")
  done
  return 0
}

# Exit 0 when writing to this target cannot touch the working tree: it is
# /dev/null, or it resolves under /tmp or $TMPDIR and outside the repo. Anything
# relative, unexpanded, or unresolvable counts as the working tree.
target_safe() {
  local t="$1" r a tmpd
  t="${t//\"/}"; t="${t//\'/}"; t="${t//\\/}"
  tmpd="${TMPDIR:-/tmp}"
  case "$t" in
    '${TMPDIR}'*) t="${tmpd}${t#'${TMPDIR}'}" ;;
    '$TMPDIR'*) t="${tmpd}${t#'$TMPDIR'}" ;;
  esac
  case "$t" in /*) ;; *) return 1 ;; esac
  case "$t" in *'$'* | *'`'*) return 1 ;; esac
  [ "$t" = /dev/null ] && return 0
  command -v realpath >/dev/null 2>&1 || return 1
  r="$(realpath -m -- "$t" 2>/dev/null)" || return 1
  local ok=1
  for a in "$(realpath -m -- /tmp 2>/dev/null)" "$(realpath -m -- "$tmpd" 2>/dev/null)"; do
    [ -n "$a" ] && [ "$a" != / ] || continue
    case "$r" in "$a" | "$a"/*) ok=0 ;; esac
  done
  [ "$ok" -eq 0 ] || return 1
  repo_roots
  for a in "${ROOTS[@]+"${ROOTS[@]}"}"; do
    case "$r/" in "$a"/*) return 1 ;; esac
  done
  return 0
}

# Split one pipe stage into words. Sets ARGV (command words), TARGETS (the
# files its stdout is redirected to with `>` / `1>`; `>>` appends and passes),
# and HERESTR (the words fed by `<<<`). An unquoted word that starts with `#`
# opens a comment: it and the rest of the stage are dropped.
split_stage() {
  local s="$1" w pend=""
  ARGV=(); TARGETS=(); HERESTR=()
  s="${s#"${s%%[![:space:];&|({\`]*}"}"
  while [ -n "$s" ]; do
    if [[ $s =~ $WORD_RE ]]; then
      w="${BASH_REMATCH[1]}"
      s="${s:${#BASH_REMATCH[0]}}"
    else
      s="${s:1}"
      continue
    fi
    if [ -n "$pend" ]; then
      [ "$pend" = out ] && TARGETS+=("$w")
      [ "$pend" = here ] && HERESTR+=("$w")
      pend=""
      continue
    fi
    case "$w" in
      '#'*) break ;;
      '>' | '1>') pend=out ;;
      '<<<') pend=here ;;
      [0-9]*'>' | '>>' | [0-9]*'>>' | '<' | [0-9]*'<' | '<<') pend=skip ;;
      *) ARGV+=("$w") ;;
    esac
  done
  return 0
}

# Files a later pipe stage writes its stdin to: tee / sponge <f>, dd of=<f>,
# cp|install /dev/stdin <f>, behind sudo / env / command / xargs and the like.
stage_writes() {
  local i=0 n=${#ARGV[@]} w cmd="" last=""
  while [ "$i" -lt "$n" ]; do
    w="${ARGV[$i]}"; w="${w//\"/}"; w="${w//\'/}"
    case "$w" in
      sudo | doas | env | command | xargs | nohup | time | nice | stdbuf | exec) i=$((i + 1)); continue ;;
      -*) i=$((i + 1)); continue ;;
    esac
    if [[ $w =~ ^[A-Za-z_][A-Za-z0-9_]*= ]]; then i=$((i + 1)); continue; fi
    cmd="${w##*/}"
    break
  done
  i=$((i + 1))
  case "$cmd" in
    tee | sponge)
      local dd=""
      while [ "$i" -lt "$n" ]; do
        w="${ARGV[$i]}"
        if [ -z "$dd" ] && [ "$w" = "--" ]; then dd=1
        elif [ -z "$dd" ] && [[ $w == -* ]]; then :
        else TARGETS+=("$w"); fi
        i=$((i + 1))
      done ;;
    dd)
      while [ "$i" -lt "$n" ]; do
        w="${ARGV[$i]}"
        [[ $w == of=* ]] && TARGETS+=("${w#of=}")
        i=$((i + 1))
      done ;;
    cp | install)
      local stdin=""
      while [ "$i" -lt "$n" ]; do
        w="${ARGV[$i]}"
        case "$w" in /dev/stdin | /dev/fd/0 | /proc/self/fd/0 | -) stdin=1 ;; -*) ;; *) last="$w" ;; esac
        i=$((i + 1))
      done
      [ -n "$stdin" ] && [ -n "$last" ] && TARGETS+=("$last") ;;
  esac
  return 0
}

# rem starts at a `git ... show|cat-file` invocation; block when its stdout
# lands in a file that is not provably outside the working tree.
check_show() {
  local rem="$1" st w found="" revpath="" hit=0 k t
  local -a stages=()
  while :; do
    [[ $rem =~ $SEG_RE ]] || break
    st="${BASH_REMATCH[1]}"
    stages+=("$st")
    rem="${rem:${#st}}"
    [[ $rem == '|'* ]] || break
    rem="${rem:1}"
  done
  [ "${#stages[@]}" -gt 0 ] || return 0
  split_stage "${stages[0]}"
  # Only a <rev>:<path> (or :<path>) argument restores one file's content.
  for w in "${ARGV[@]+"${ARGV[@]}"}"; do
    if [ -z "$found" ]; then
      case "$w" in show | cat-file) found=1 ;; esac
      continue
    fi
    w="${w//\"/}"; w="${w//\'/}"
    case "$w" in -*) ;; *:*) revpath=1 ;; esac
  done
  [ -n "$revpath" ] || return 0
  for ((k = 0; k < ${#stages[@]}; k++)); do
    split_stage "${stages[$k]}"
    [ "$k" -gt 0 ] && stage_writes
    for t in "${TARGETS[@]+"${TARGETS[@]}"}"; do
      target_safe "$t" || hit=1
    done
  done
  if [ "$hit" -eq 1 ]; then
    add 'git show <rev>:<path> > <path>  ->  BLOCKED   (replaces the file, losing its other uncommitted edits)' \
        'git diff -- <path> to see what changed, then edit only those lines; or write to /tmp/... and compare'
  fi
  return 0
}

# --- scan every git invocation ---------------------------------------------

# `git` counts as a real invocation only at command-word position: start of a
# line, right after a shell separator, an opening `(`, `{`, backtick, a closing
# `)` (a `case` pattern), or `find`'s -exec / -execdir / -ok / -okdir —
# optionally behind a chain of words that still leave it the command: a
# reserved word (`then`, `do`, `else`, `if`, `!`, ...), a wrapper (`sudo`,
# `env`, `command`, `exec`, `timeout`, `xargs`, `busybox`, `watch`, ...), an
# option with its value (`sudo -u root`), a duration (`timeout 10`), or an
# assignment (`GIT_DIR=x`). `/usr/bin/git` counts too. The arguments of `eval`,
# the script of `bash|sh|zsh|dash|ksh -c` or of a here-string fed to one, the
# `-c` script of `su|runuser|script|flock`, and the command `flock <lock>` or
# `watch` runs are unquoted and scanned again as commands. This keeps quoted
# prose such as echo "never git stash" from matching. Offsets come from grep -b
# so a nested invocation is found even inside another one's args.
WRAP='(sudo|doas|env|command|builtin|nohup|setsid|exec|time|nice|ionice|stdbuf|timeout|xargs|chronic|busybox|watch|then|do|else|elif|if|while|until|!)'
NOOP="[^[:space:];&|<>()\"${Q}${BT}]"
ASSIGN="[A-Za-z_][A-Za-z0-9_]*=(${NOOP}|\"[^\"]*\"|${SQ}|${CS})*"
OPTW="-${NOOP}*([[:space:]]+[^-[:space:];&|<>()]${NOOP}*)?"
CHAIN="((${WRAP}|${ASSIGN}|${OPTW}|[0-9][0-9.]*[smhd]?)[[:space:]]+)*"
BOUNDARY="((^|[;&|(){${BT}])[[:space:]]*|[[:space:]]-(exec|execdir|ok|okdir)[[:space:]]+)${CHAIN}"
CMDPATH="(${NOOP}*/)?"
ANY_RE="${S}(reset|restore|checkout|switch|clean|stash|config|show|cat-file)${END}"
SHOW_RE="${S}(show|cat-file)${END}"
NESTERS='(bash|sh|zsh|dash|ksh|eval|su|runuser|script|flock|watch)'
SHELL_RE="^${NESTERS}([[:space:]]|$)"
ANSI_RE='\$'"${Q}"'(([^'"${Q}"'\\]|\\.)*)'"${Q}"

# unquote <word> — the word as the shell would pass it: quotes removed, `\x`
# in and out of double quotes resolved. Sets UNQ.
unquote() {
  local s="$1" c
  UNQ=""
  while [ -n "$s" ]; do
    c="${s:0:1}"; s="${s:1}"
    case "$c" in
      "'")
        UNQ+="${s%%"'"*}"
        case "$s" in *"'"*) s="${s#*"'"}" ;; *) s="" ;; esac ;;
      '"')
        while [ -n "$s" ]; do
          c="${s:0:1}"; s="${s:1}"
          if [ "$c" = '"' ]; then break; fi
          if [ "$c" = '\' ] && [ -n "$s" ]; then
            case "${s:0:1}" in '"' | '\' | '$' | '`') c="${s:0:1}"; s="${s:1}" ;; esac
          fi
          UNQ+="$c"
        done ;;
      '\') UNQ+="${s:0:1}"; s="${s:1}" ;;
      '$')
        case "$s" in
          "'"*)
            # $'…': ANSI-C quoting, decoded with printf %b.
            local body="" d
            s="${s:1}"
            while [ -n "$s" ]; do
              c="${s:0:1}"; s="${s:1}"
              if [ "$c" = '\' ] && [ -n "$s" ]; then body+="$c${s:0:1}"; s="${s:1}"; continue; fi
              [ "$c" = "'" ] && break
              body+="$c"
            done
            printf -v d '%b' "$body"
            UNQ+="$d" ;;
          '"'*) ;;
          *) UNQ+='$' ;;
        esac ;;
      *) UNQ+="$c" ;;
    esac
  done
  return 0
}

# scan_text <shell text> <depth> — judge every git invocation in the text, then
# the scripts it hands to `bash|sh|zsh|dash|ksh -c` and `eval`, to depth 3.
scan_text() {
  local text="$1" depth="$2" nc offs line off m g rem seg w k
  local -a scripts=()
  # A backslash-newline joins two lines into one command (`git \<nl>stash`).
  text="${text//$'\\\n'/}"
  # `$'…'` (ANSI-C quoting) becomes the single-quoted text it decodes to, before
  # anything below reads its backslashes (`$'git\x20stash'`).
  local n_ansi=0 body dec
  while [ "$n_ansi" -lt 32 ] && [[ $text =~ $ANSI_RE ]]; do
    body="${BASH_REMATCH[1]}"
    printf -v dec '%b' "$body"
    dec="${dec//\'/\'\\\'\'}"
    text="${text/"${BASH_REMATCH[0]}"/"'$dec'"}"
    n_ansi=$((n_ansi + 1))
  done
  # Normalise redirections so `&` and `|` inside them are not read as separators:
  # fd duplication (`2>&1`, `>&2`, `>&-`) goes away, `&>` / `>&` / `>|` become `>`,
  # `|&` becomes `|`, and `||` becomes `;` (a new command, not a pipe stage).
  # Quotes around a run of plain word characters (also `$'…'` / `$"…"`) and a
  # backslash before a letter only spell the same word (`'git' "stash"`,
  # `git st''ash`, `git $'stash'`, `\git`), so they go too; quoted text with
  # blanks or operators stays opaque.
  nc="$(printf '%s' "$text" | sed -E 's/[0-9]*>&([0-9]+|-)/ /g; s/&>/>/g; s/>&/>/g; s/>[|]/>/g; s/[|]&/|/g; s/[|][|]/;/g' \
    | sed -E "s/[\$]?${Q}([[:alnum:]_.,:\/@^~=+-]*)${Q}/\\1/g; s/[\$]?\"([[:alnum:]_.,:\/@^~=+-]*)\"/\\1/g; s/\\\\([[:alpha:]])/\\1/g")"
  offs="$(printf '%s\n' "$nc" | grep -obE -- "${BOUNDARY}${CMDPATH}(git|${NESTERS})([[:space:]]|\$)" || true)"
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    off="${line%%:*}"
    m="${line#*:}"
    # The match ends in the command word plus at most one blank; start there.
    case "$m" in *[[:space:]]) m="${m%?}" ;; esac
    g="${m##*[!a-z]}"
    rem="${nc:$((off + ${#m} - ${#g}))}"
    rem="${rem%%$'\n'*}"
    if [[ $rem =~ $SHELL_RE ]]; then
      [ "$depth" -lt 3 ] || continue
      [[ $rem =~ $SEG_RE ]] || continue
      split_stage "${BASH_REMATCH[1]}"
      local joined="" found=""
      case "${ARGV[0]}" in
        eval)
          for ((k = 1; k < ${#ARGV[@]}; k++)); do unquote "${ARGV[$k]}"; joined+="$UNQ "; done
          scripts+=("$joined") ;;
        su | runuser | script | flock)
          for ((k = 1; k < ${#ARGV[@]}; k++)); do
            unquote "${ARGV[$k]}"; w="$UNQ"
            case "$w" in
              --command=*) scripts+=("${w#--command=}"); found=1; break ;;
              -c | --command | -[a-zA-Z]*c)
                if [ $((k + 1)) -lt ${#ARGV[@]} ]; then
                  unquote "${ARGV[$((k + 1))]}"; scripts+=("$UNQ")
                fi
                found=1; break ;;
            esac
          done
          # `flock [opts] <lock> <command…>` runs the command itself.
          if [ -z "$found" ] && [ "${ARGV[0]}" = flock ]; then
            local lock=""
            for ((k = 1; k < ${#ARGV[@]}; k++)); do
              w="${ARGV[$k]}"
              case "$w" in
                -w | --wait | --timeout | -E | --conflict-exit-code) k=$((k + 1)) ;;
                -*) ;;
                *) if [ -z "$lock" ]; then lock=1; else unquote "$w"; joined+="$UNQ "; fi ;;
              esac
            done
            [ -n "$joined" ] && scripts+=("$joined")
          fi ;;
        watch)
          # watch runs its words through `sh -c`.
          for ((k = 1; k < ${#ARGV[@]}; k++)); do
            w="${ARGV[$k]}"
            if [ -z "$found" ]; then
              case "$w" in
                -n | --interval | -q | --equexit) k=$((k + 1)); continue ;;
                -*) continue ;;
              esac
              found=1
            fi
            unquote "$w"; joined+="$UNQ "
          done
          [ -n "$joined" ] && scripts+=("$joined") ;;
        *)
          for ((k = 1; k < ${#ARGV[@]}; k++)); do
            w="${ARGV[$k]}"
            case "$w" in
              -o | +o | -O | +O | --rcfile | --init-file) k=$((k + 1)) ;;
              -*c*)
                [[ $w == --* ]] && continue
                if [ $((k + 1)) -lt ${#ARGV[@]} ]; then
                  unquote "${ARGV[$((k + 1))]}"
                  scripts+=("$UNQ")
                fi
                found=1
                break ;;
              [-+]*) ;;
              *) break ;;
            esac
          done
          # A here-string fed to a shell without -c is its script.
          if [ -z "$found" ]; then
            for w in "${HERESTR[@]+"${HERESTR[@]}"}"; do unquote "$w"; scripts+=("$UNQ"); done
          fi ;;
      esac
      continue
    fi
    [[ $rem =~ $SEG_RE ]] || continue
    seg="${BASH_REMATCH[1]}"
    [[ $seg =~ $ANY_RE ]] || continue
    check_segment "$seg"
    if [[ $seg =~ $SHOW_RE ]]; then check_show "$rem"; fi
  done <<< "$offs"
  for w in "${scripts[@]+"${scripts[@]}"}"; do
    scan_text "$w" $((depth + 1))
  done
  return 0
}

scan_text "$CMD" 0

[ -n "$VIOLATIONS" ] || exit 0

MSG="Destructive git guard: this command can destroy uncommitted work.
$(printf '%b' "$VIOLATIONS")
Global options before the subcommand (-C, -c, --git-dir, --work-tree) do not
change the verdict. Each entry has destroyed work here or was reproduced as a
bypass — see the header of .salvia/packs/core/hooks/guard-destructive-git.sh.

Set HOOK_MODE=advisory to downgrade to a warning."

if [ "$HOOK_MODE" = "blocking" ]; then
  printf '%s\n' "$MSG" >&2
  exit 2
else
  printf '(advisory) %s\n' "$MSG" >&2
  exit 0
fi
