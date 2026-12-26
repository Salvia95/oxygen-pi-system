#!/usr/bin/env bash
# skill description 시험: 현재(before) / 후보(after) 구성으로 pi 첫 요청을 잡고, 실제 모델(agent/llm.json 의 기본 모델)로 판정
#   bash tests/skill-eval/run.sh [반복 접미사 예: -r2] [--as <이름> [--prompt <문구 폴더> | --baseline] [--flow on|off] [--set OXY_X=값]…]
#   --as: before · after 대신 그 구성 하나를 잡아 results-prompt.json 에 (variant.mjs, run-claude.sh 와 같다)
set -euo pipefail
H="$(cd "$(dirname "$0")/../.." && pwd)"
E="$(cd "$(dirname "$0")" && pwd)"
cd "$H"; source ./env.sh   # ./ 없이 쓰면 PATH 에 등록된 설치본의 env.sh 를 먼저 찾는다
# 판정 모델은 eval.mjs 가 agent/llm.json 의 기본 모델 · 연결에서 읽는다 (키는 secrets.json, 셸 변수를 거치지 않는다)
SUF=""; if [[ $# -gt 0 && "$1" != --* ]]; then SUF="$1"; shift; fi
V="$(cygpath -m "$E/variant.mjs")"
"$OXY_NODE" "$V" check "$@"
AS=""; PROMPT=""; FLOW=off; SETS=()
read -ra DROP <<< "$("$OXY_NODE" "$V" drop)"   # 셸 · 사이트 설정의 OXY_* · PI_* 는 시험하는 pi 에 넘기지 않는다
while (( $# )); do case "$1" in --baseline) shift; continue ;; --as) AS="$2" ;; --prompt) PROMPT="$(cygpath -m "$2")" ;; --flow) FLOW="$2" ;; --set) SETS+=("$2") ;; *) echo "run.sh 에 없는 옵션: $1" >&2; exit 2 ;; esac; shift 2; done
PORT=18172
"$OXY_NODE" tests/mock-vllm.mjs $PORT "$(cygpath -m "$E/mock.jsonl")" >/dev/null & M=$!
trap 'kill $M 2>/dev/null || true' EXIT
sleep 1
for v in ${AS:-before after}; do
  T="$(cygpath -u "$TEMP")/oxy-skill-eval/$v"   # 저장소 밖: 저장소의 CLAUDE.md 가 요청에 실리지 않게
  rm -rf "$T"; mkdir -p "$T/agent" "$T/work"
  cp -r agent/AGENTS.md agent/templates agent/bin agent/extensions agent/skill-library agent/agents "$T/agent/"
  "$OXY_NODE" "$V" prepare "$(cygpath -m "$T/agent")" "$PROMPT"
  grep -vE "^OXY_VLLM_BASE_URL|^OXY_VLLM_API_KEY|^OXY_MODEL_|^OXY_DEFAULT_MODEL" agent/oxy.env > "$T/agent/oxy.env"
  printf 'OXY_VLLM_BASE_URL=http://127.0.0.1:%s/v1\nOXY_VLLM_API_KEY=k\nOXY_MODEL_CODER=qwen3.6-coder-30b\nOXY_MODEL_GENERAL=qwen3.8-27b\nOXY_DEFAULT_MODEL=qwen3.6-coder-30b\n' "$PORT" >> "$T/agent/oxy.env"

  OXY_AGENT_DIR="$T/agent" bash scripts/configure.sh >/dev/null
  "$OXY_NODE" "$V" skills "$(cygpath -m "$T/agent")"
  # configure 는 하네스의 skill-library 에서 복사하므로, 복사된 agent/skills 에 후보를 적용한다
  if [[ $v == after ]]; then "$OXY_NODE" "$E/apply-desc.mjs" "$(cygpath -m "$T/agent/skills")"; fi
  : > "$E/mock.jsonl"
  (cd "$T/work" && git init -q && for k in "${DROP[@]}"; do unset "$k"; done; for k in "${SETS[@]}"; do export "$k"; done; PI_CODING_AGENT_DIR="$(cygpath -m "$T/agent")" OXY_VLLM_API_KEY=k OXY_FLOW="$FLOW" \
    timeout 120 "$OXY_NODE" "$OXY_PI_CLI" --no-session -p "hi" </dev/null >/dev/null 2>&1) || true
  head -1 "$E/mock.jsonl" | jq '.body' > "$E/$v-request.json"
  "$OXY_NODE" "$V" stamp "$(cygpath -m "$E/$v-request.json")" "$(cygpath -m "$T/agent")" "$FLOW" "$PROMPT" "${SETS[@]}"
  echo "captured $v: system $(jq -r '.messages[0].content' "$E/$v-request.json" | wc -c)자, skills $(jq -r '.messages[0].content' "$E/$v-request.json" | grep -c '<name>')개"
done
kill $M
args=("$(cygpath -m "$E/results.json")"); [[ -z "$AS" ]] || args=("$(cygpath -m "$E/results-prompt.json")" --all)
for v in ${AS:-before after}; do args+=("$v$SUF=$(cygpath -m "$E/$v-request.json")"); done
env -u OXY_VLLM_BASE_URL -u OXY_VLLM_API_KEY -u OXY_MODEL_CODER \
  "$OXY_NODE" "$E/eval.mjs" "${args[@]}"
