#!/usr/bin/env bash
# 실제 vLLM 없이 하네스 전체 경로를 점검한다:
#   pi → (mock) vLLM → 도구 실행(Git Bash) → oxy extension → 최종 응답
# 실제 agent/ 설정은 건드리지 않고 임시 agent 디렉터리를 사용한다.
#   bash tests/e2e-mock.sh [port]
source "$(dirname "${BASH_SOURCE[0]}")/../scripts/lib.sh"
# shellcheck disable=SC1091
source "$OXY_HOME/env.sh"
# env.sh 가 읽어 온 이 PC 의 사이트 설정(agent/oxy.env)이 mock 환경으로 새지 않게 한다 (임시 oxy.env 만 쓰도록)
while IFS= read -r k; do unset "$k"; done < <(grep -oE '^[A-Z_][A-Z0-9_]*' "$OXY_HOME/agent/oxy.env" 2>/dev/null | grep -vE '^(OXY_HOME|OXY_NODE|OXY_PI_CLI|OXY_SHELL_PATH)$')

PORT="${1:-18000}"
TMP="$(mktemp -d)"; trap 'kill "${MOCK_PID:-}" 2>/dev/null || true; rm -rf "$TMP"' EXIT
mkdir -p "$TMP/agent" "$TMP/work"
cp -r "$OXY_HOME/agent/AGENTS.md" "$OXY_HOME/agent/templates" "$OXY_HOME/agent/bin" "$OXY_HOME/agent/extensions" "$OXY_HOME/agent/skill-library" "$OXY_HOME/agent/agents" "$TMP/agent/"
cat > "$TMP/agent/oxy.env" <<ENV
OXY_VLLM_BASE_URL=http://127.0.0.1:$PORT/v1
OXY_VLLM_API_KEY=mock-key
OXY_MODEL_CODER=qwen3.6-coder-30b
OXY_MODEL_GENERAL=qwen3.8-27b
OXY_DEFAULT_MODEL=qwen3.6-coder-30b
OXY_CONTEXT_WINDOW=131072
ENV
OXY_AGENT_DIR="$TMP/agent" bash "$OXY_HOME/scripts/configure.sh" >/dev/null
# configure 가 oxy.env 의 vLLM 값을 llm.json(연결 vllm) · secrets.json(DPAPI)으로 옮겼다. 작업 수준 deep 만 범용 모델 + thinking 으로 바꿔 둔다
jq '(.levels[] | select(.id=="deep")) |= (.model="qwen3.8-27b" | .thinking="high")' "$TMP/agent/llm.json" > "$TMP/llm.json" && mv "$TMP/llm.json" "$TMP/agent/llm.json"
export PI_CODING_AGENT_DIR="$(winpath "$TMP/agent")" OXY_VLLM_API_KEY=mock-key
export OXY_FLOW=off   # oxy-flow 는 아래 전용 구역에서만 켠다

# DB MCP: SQLite 연결(dbhub) + 비밀값 주입 확인용 envcheck 서버 (dbhub 를 반입한 경우만)
HAS_DBHUB=0; [[ -f "$OXY_HOME/vendor/dbhub/node_modules/@bytebase/dbhub/dist/index.js" ]] && HAS_DBHUB=1
if (( HAS_DBHUB )); then
  "$OXY_HOME/bin/usql.exe" "sqlite:$(winpath "$TMP/e2e.db")" -c "create table t(a int); insert into t values (1),(2),(3),(4);" >/dev/null 2>&1
  "$OXY_NODE" "$(winpath "$OXY_HOME/tests/e2e-db-setup.mjs")" "$(winpath "$OXY_HOME")" "$(winpath "$TMP/agent")" "$(winpath "$TMP/e2e.db")" 'pw:한글 "q"$x' >/dev/null
  mv "$TMP/agent/mcp.json" "$TMP/mcp-on.json"
fi
# MCP 서버는 그것을 검사하는 시나리오에서만 켠다: pi 하나(subagent 포함)마다 서버 프로세스가 2개씩 떠서, 동시에 도는 구간의 메모리가 두 배를 넘는다
#   mcp_on <agent 디렉터리> · mcp_off <agent 디렉터리>
mcp_on() { cp "$TMP/mcp-on.json" "$1/mcp.json"; }
mcp_off() { rm -f "$1/mcp.json"; }

REQLOG="$TMP/requests.jsonl"
# subagent 중지 검사의 손자 프로세스 표식: 실행마다 달라야 다른 E2E · 테스트의 sleep 을 세거나 죽이지 않는다
SLEEP_MARK="${OXY_E2E_SLEEP_MARK:-41.$$${RANDOM}}"
TSLEEP_MARK="${OXY_E2E_TSLEEP_MARK:-43.$$${RANDOM}}"
MOCK_TSLEEP="$TSLEEP_MARK" MOCK_SLEEP="$SLEEP_MARK" MOCK_CHILD_DELAY_MS=300 "$OXY_NODE" "$(winpath "$OXY_HOME/tests/mock-vllm.mjs")" "$PORT" "$(winpath "$REQLOG")" >/dev/null & MOCK_PID=$!
for _ in $(seq 50); do curl -fs "http://127.0.0.1:$PORT/v1/models" >/dev/null 2>&1 && break; sleep 0.1; done

F=0
chk() { if eval "$2"; then printf '  \033[32mPASS\033[0m %s\n' "$1"; else printf '  \033[31mFAIL\033[0m %s\n' "$1"; F=$((F+1)); fi; }

# 시나리오 실행: 결과는 $out, 해당 실행의 요청 로그는 $REQ
run() {
  printf 'hello world\n' > "$TMP/work/sample.txt"
  : > "$REQLOG"
  out=$(cd "$TMP/work" && timeout 120 "$OXY_NODE" "$OXY_PI_CLI" --no-session -p "scenario:$1" < /dev/null 2>&1) || true
  REQ="$REQLOG"
  printf '\n\033[1m[%s]\033[0m %s\n' "$1" "$(head -c 160 <<< "$out" | tr '\n' ' ')"
}
first() { head -n1 "$REQ" | jq -r "$1"; }
# 대화 메시지(시스템 프롬프트 제외)를 합친 글. 문구 검사는 이것으로 한다 (AGENTS.md 에 같은 문구가 있으면 오탐하므로)
CONV='[.body.messages[] | select(.role != "system") | .content | tostring] | join(" ")'
nreq() { wc -l < "$REQ" | tr -d ' '; }

# 비정상 종료 뒤 회수 (docs/job-lifecycle-spec.md §3.2): pi 만 강제 종료하면 표식 sleep 이 남고, 새 세션이 시작될 때 끝난다
# 표식 · 정리는 시험이 정한다 (tests/rpc-reclaim.mjs). OXY_E2E_ONLY=reclaim 이면 이 구역만 돌린다
reclaim_section() {
  local rr
  rr=$(cd "$TMP/work" && timeout 280 "$OXY_NODE" "$(winpath "$OXY_HOME/tests/rpc-reclaim.mjs")" "$OXY_PI_CLI" "$(winpath "$TMP/work")" 2>"$TMP/rpc-reclaim.err" | tail -1) || true
  [[ -s "$TMP/rpc-reclaim.err" ]] && cat "$TMP/rpc-reclaim.err"
  printf '\n\033[1m[rpc-reclaim]\033[0m %s\n' "$rr"
  chk "회수: pi 만 강제 종료하면 표식 sleep 이 남고, 새 세션이 시작되면 표식 sleep 0개 (대화형)" '[[ "$rr" == *"\"leaked\":true"* && "$rr" == *"\"reclaimed\":true"* ]]'
  chk "회수: 회수 기록 closed · 끝낸 작업 id, 실행 폴더는 회수 뒤에 남음" '[[ "$rr" == *"\"recorded\":true"* && "$rr" == *"\"recordClosed\":true"* && "$rr" == *"\"folderKept\":true"* ]]'
  chk "회수: 살아 있는 다른 실행의 표식 sleep 은 그대로" '[[ "$rr" == *"\"otherRunUntouched\":true"* ]]'
  chk "회수: 비대화형(-p, 상태 파일 없음)도 같은 방법으로 회수" '[[ "$rr" == *"\"pNoState\":true"* && "$rr" == *"\"pRecorded\":true"* && "$rr" == *"\"pLeaked\":true"* && "$rr" == *"\"pReclaimed\":true"* && "$rr" == *"\"pRecordClosed\":true"* ]]'
  chk "회수: 시험이 만든 프로세스를 모두 정리" '[[ "$rr" == *"\"cleanClean\":true"* ]]'
}
if [[ "${OXY_E2E_ONLY:-}" == reclaim ]]; then
  reclaim_section
  (( F == 0 )) && log "E2E(회수만) 통과" || die "E2E(회수만) 실패 $F 건"
  exit 0
fi

# 본 대화 pi 가 강제 종료된 뒤 subagent 의 표식 sleep (docs/job-lifecycle-spec.md §3.2 · §3.3): 자식 pi 는 OS 가 끝내고 표식 sleep 은 남으며, 새 세션의 회수가 sub/<작업 id> 까지 따라가 끝낸다
# 표식 · 정리는 시험이 정한다 (tests/rpc-orphan.mjs). OXY_E2E_ONLY=orphan 이면 이 구역만 돌린다
orphan_section() {
  local ro
  ro=$(cd "$TMP/work" && timeout 280 "$OXY_NODE" "$(winpath "$OXY_HOME/tests/rpc-orphan.mjs")" "$OXY_PI_CLI" "$(winpath "$TMP/work")" 2>"$TMP/rpc-orphan.err" | tail -1) || true
  [[ -s "$TMP/rpc-orphan.err" ]] && cat "$TMP/rpc-orphan.err"
  printf '\n\033[1m[rpc-orphan]\033[0m %s\n' "$ro"
  chk "subagent 회수: 대화형 본 대화만 강제 종료 → 자식 pi 는 곧 사라지고 표식 sleep 은 남음" '[[ "$ro" == *"\"rpcParentKilled\":true"* && "$ro" == *"\"rpcChildGone\":true"* && "$ro" == *"\"rpcSleepSurvives\":true"* && "$ro" == *"\"rpcSubRecordOpen\":true"* ]]'
  chk "subagent 회수: 새 세션이 sub/<작업 id> 까지 회수 → 표식 sleep 0개, 자식 기록 closed (대화형)" '[[ "$ro" == *"\"rpcReclaimed\":true"* && "$ro" == *"\"rpcSubRecordClosed\":true"* ]]'
  chk "subagent 회수: 비대화형(-p, 상태 파일 없음) 본 대화도 같다" '[[ "$ro" == *"\"pNoStateFile\":true"* && "$ro" == *"\"pParentKilled\":true"* && "$ro" == *"\"pChildGone\":true"* && "$ro" == *"\"pSleepSurvives\":true"* && "$ro" == *"\"pReclaimed\":true"* && "$ro" == *"\"pSubRecordClosed\":true"* ]]'
  chk "subagent 회수: 시험이 만든 프로세스를 모두 정리" '[[ "$ro" == *"\"cleanClean\":true"* ]]'
}
if [[ "${OXY_E2E_ONLY:-}" == orphan ]]; then
  orphan_section
  (( F == 0 )) && log "E2E(subagent 회수만) 통과" || die "E2E(subagent 회수만) 실패 $F 건"
  exit 0
fi

# 끝난 subagent 에 이어서 시키기 (docs/system-prompt-spec.md §3 · §7 단계 4, OXY_SUBAGENT_RESUME): 꺼져 있으면 도구 · 자식이 예전과 같고, 켜면 같은 세션으로 이어진다.
# 세션 넘기기 뒤의 이어서 시키기 · 이어서 한 Job 의 중지 · 회수는 시험이 정한다 (tests/rpc-resume.mjs). 표식 sleep 은 시험이 정한 표식으로만 세고 정리한다. OXY_E2E_ONLY=resume 이면 이 구역만 돌린다
resume_section() {
  local d_off d_on k_off k_on rd_off rd_on rr big pair_req
  subtool() { head -n1 "$REQ" | jq -r "[.body.tools[] | select(.function.name == \"subagent\")][0].function | $1"; }
  newest_run() { ls -td "$TMP/agent/jobs"/run-* 2>/dev/null | head -1; }
  run sub-sync
  d_off=$(subtool .description); k_off=$(subtool '.parameters.properties | keys | join(",")'); rd_off=$(newest_run)
  chk "이어서 시키기 꺼짐: subagent 도구에 resume 인자 · 설명이 없고, 자식은 세션을 남기지 않음" '[[ "$k_off" == "agent,level,task,tasks,wait" && "$d_off" != *resume* && ! -e "$rd_off/sessions" && ! -e "$TMP/agent/sessions" && "$out" == *"[oxy-jobs] job-1"* ]]'
  OXY_SUBAGENT_RESUME=on run sub-sync
  d_on=$(subtool .description); k_on=$(subtool '.parameters.properties | keys | join(",")'); rd_on=$(newest_run)
  chk "이어서 시키기 켜짐: 도구 설명은 꺼짐일 때 글에 영어 두 문장을 더한 것이고 resume 인자가 생김" '[[ "$d_on" == "$d_off"* && "${d_on#"$d_off"}" == " To continue a finished helper that remembers its work "*"Unrelated work needs a new helper." && "$k_on" == "agent,level,resume,task,tasks,wait" ]]'
  chk "이어서 시키기 켜짐: 자식 세션은 실행 폴더 아래 sessions/<처음 Job 번호>/ 에만 남고 그 밖에는 없음" '[[ -n "$(ls "$rd_on/sessions/job-1" 2>/dev/null | grep "_job-1.jsonl$")" && ! -e "$TMP/agent/sessions" && -z "$(find "$TMP/agent" -name "*.jsonl" -not -path "$rd_on/sessions/*" -not -path "*/jobs/run-*/sessions/*" 2>/dev/null | head -1)" ]]'

  # 비대화형(-p): 첫 helper 가 끝난 뒤 같은 줄기에 이어서 시킨다. 두 번째 자식 요청에 첫 지시 · 역할 글이 있고 모델이 같다
  OXY_SUBAGENT_RESUME=on run sub-resume-pair
  # 사용자 메시지의 글: pi 는 content 를 문자열이나 조각 배열로 보낸다
  local TX='def tx: if type == "string" then . else (map(.text? // "") | join("")) end; def users: [.body.messages[] | select(.role == "user") | .content | tx];'
  pair_req=$(jq -rs "$TX [.[] | select(users | any(startswith(\"Task: scenario:env pair-second\")))] | (first // empty) | [.body.model, (users | map(select(startswith(\"Task:\"))) | join(\"|\")), (.body.messages[0].content | tx | contains(\"You are a scout\"))] | @tsv" "$REQLOG") || pair_req=""
  chk "이어서 시키기: 두 번째 자식 요청에 첫 지시와 이어서 한 지시가 함께 있고, 역할 글이 있음" '[[ "$pair_req" == *"Task: scenario:env pair-first|Task: scenario:env pair-second"*true ]]'
  chk "이어서 시키기: 첫 요청과 같은 모델로 뜸" '[[ "$(jq -rs "$TX [.[] | select(users | any(startswith(\"Task: scenario:env pair-\")))] | map(.body.model) | unique | length" "$REQLOG")" == 1 ]]'
  chk "이어서 시키기: 이어서 한 Job 은 새 번호(job-2)이고 자기 턴만 셈 (2턴), 도구 결과에 첫 Job 이 아닌 새 번호가 나옴" '[[ "$(tool_text)" == *"job-1 (scout: scenario:env pair-first) done"* && "$(tool_text)" == *"job-2 (scout: scenario:env pair-second) done in "*", 2 turns"* ]]'
  chk "이어서 시키기: 작업 로그에 이어서 한다는 한 줄" '[[ "$(cat "$(newest_run)/logs/job-2.log")" == *"[oxy-jobs] continues job-1 (session job-1)"* ]]'
  chk "이어서 시키기: 이어서 한 결과에 어느 helper 인지 처음 지시가 짧게 나옴" '[[ "$(tool_text)" == *"Continues job-1 (first task: \"scenario:env pair-first\")"* ]]'

  # 거절: 실행 중인 helper · agent 를 함께 준 경우. 거절한 호출은 Job 을 만들지 않는다
  OXY_SUBAGENT_RESUME=on run sub-resume-busy
  chk "이어서 시키기: 실행 중인 helper 에는 끝난 뒤에 하라고 답하고, agent 를 함께 주면 거절" '[[ "$(tool_text)" == *"job-1 is still running. Resume it after it has finished."* && "$(tool_text)" == *"resume continues a finished helper with its own role and model"* && ! -e "$(newest_run)/logs/job-2.log" ]]'

  # 컨텍스트가 절반을 넘게 찬 helper 의 결과에는 새로 띄우라는 한 줄 (켜진 때만)
  OXY_SUBAGENT_RESUME=on run sub-big
  big=$(tool_text)
  chk "이어서 시키기: 자식의 컨텍스트가 절반을 넘으면 결과에 새로 띄우라는 한 줄" '[[ "$big" == *"Note: this helper'"'"'s context is more than half full ("*"%); a new helper is better than resuming it."* ]]'
  run sub-big
  chk "이어서 시키기 꺼짐: 같은 경우에도 그 한 줄이 없음" '[[ "$(tool_text)" != *"more than half full"* ]]'

  # 한 번의 모델 걸음에서 같은 줄기에 이어서 시키기 두 번: 하나는 하고 하나는 거절 (도구 호출이 겹쳐도 Job 은 하나)
  OXY_SUBAGENT_RESUME=on run sub-resume-dup
  chk "이어서 시키기: 한 걸음의 두 호출 중 하나만 이어서 하고 하나는 실행 중이라 거절됨" '[[ "$(tool_text | grep -o "job-2 (scout: scenario:env dup-[ab]) done" | wc -l)" == 1 && "$(tool_text | grep -o "job-2 is still running" | wc -l)" == 1 && ! -e "$(newest_run)/logs/job-3.log" ]]'

  # 다시 연 대화(-c 와 같은 --session-id): 예전 번호는 모르는 번호이고 새 helper 는 그 다음 번호부터. 대화 세션은 이 구역의 임시 폴더에만 둔다
  rm -rf "$TMP/mainsess"
  (cd "$TMP/work" && OXY_SUBAGENT_RESUME=on timeout 120 "$OXY_NODE" "$OXY_PI_CLI" --session-dir "$(winpath "$TMP/mainsess")" --session-id reopen1 -p "scenario:sub-first REOPEN1" < /dev/null >/dev/null 2>&1) || true
  : > "$REQLOG"
  out=$(cd "$TMP/work" && OXY_SUBAGENT_RESUME=on timeout 120 "$OXY_NODE" "$OXY_PI_CLI" --session-dir "$(winpath "$TMP/mainsess")" --session-id reopen1 -p "scenario:sub-reopen" < /dev/null 2>&1) || true
  REQ="$REQLOG"; printf '\n\033[1m[sub-reopen]\033[0m %s\n' "$(head -c 120 <<< "$out" | tr '\n' ' ')"
  chk "이어서 시키기: 다시 연 대화에서 예전 job-1 은 모르는 번호이고, 새 helper 는 job-2 부터 (예전 번호를 다시 쓰지 않음)" '[[ "$(tool_text)" == *"unknown job id \"job-1\""*"tart a new helper"* && "$(tool_text)" == *"job-2 (scout: scenario:env reopen-new) done"* ]]'

  # 세션 넘기기 뒤 · 중지 · 회수 · 새 pi: RPC 시험. 같은 작업 폴더의 git 저장소에서 oxy-flow 를 켠다
  mkdir -p "$TMP/resumework"; (cd "$TMP/resumework" && git init -q)
  : > "$REQLOG"
  rr=$(cd "$TMP/resumework" && timeout 280 "$OXY_NODE" "$(winpath "$OXY_HOME/tests/rpc-resume.mjs")" "$OXY_PI_CLI" "$(winpath "$TMP/resumework")" "$(winpath "$REQLOG")" 2>"$TMP/rpc-resume.err" | tail -1) || true
  [[ -s "$TMP/rpc-resume.err" ]] && cat "$TMP/rpc-resume.err"
  printf '\n\033[1m[rpc-resume]\033[0m %s\n' "$rr"
  chk "이어서 시키기: 첫 helper 의 세션이 실행 폴더에만 남음" '[[ "$rr" == *"\"firstDone\":true"* && "$rr" == *"\"sessionInRunDir\":true"* && "$rr" == *"\"noStraySessions\":true"* ]]'
  chk "이어서 시키기: /oxy-rollover 로 넘어간 세션에서 처음 번호로 이어서 시킬 수 있고, 두 번째 요청에 첫 지시 · 같은 역할 글 · 같은 모델" '[[ "$rr" == *"\"rolledOver\":true"* && "$rr" == *"\"resumedJobRecorded\":true"* && "$rr" == *"\"secondRequestHasFirst\":true"* && "$rr" == *"\"sameRoleAndModel\":true"* && "$rr" == *"\"secondOwnTurnsOnly\":true"* ]]'
  chk "이어서 시키기: 이어서 한 Job 도 중지되고 손자 표식 sleep 0개, 처음 번호로 불러도 가장 최근 Job(resumes)에서 이어짐" '[[ "$rr" == *"\"resumedRunning\":true"* && "$rr" == *"\"sleepRunning\":true"* && "$rr" == *"\"monitorStop\":true"* && "$rr" == *"\"sleepGoneAfterStop\":true"* ]]'
  chk "이어서 시키기: 중지된 줄기는 어느 번호로도 이어서 시키지 않고 새 Job 도 만들지 않음" '[[ "$rr" == *"\"stoppedRefused\":true"* && "$rr" == *"\"noJobAfterRefusal\":true"* ]]'
  chk "이어서 시키기: pi 가 강제 종료되면 새 pi 의 회수가 이어서 한 Job 의 표식 sleep 과 sub/<작업 id> 기록을 끝냄" '[[ "$rr" == *"\"bSleepRunning\":true"* && "$rr" == *"\"sleepSurvives\":true"* && "$rr" == *"\"reclaimedResumedJob\":true"* && "$rr" == *"\"subRecordClosed\":true"* ]]'
  chk "이어서 시키기: pi 를 다시 시작한 뒤에는 앞 번호로 이어서 시킬 수 없고 새로 띄우라고 답함" '[[ "$rr" == *"\"restartAnswer\":true"* ]]'
  chk "이어서 시키기: 답 없이 실패한 helper 는 이어서 할 수 있고, 도구 호출 도중에서 끊긴 세션도 pi 가 열어 이어감" '[[ "$rr" == *"\"emptyFailed\":true"* && "$rr" == *"\"failedResumed\":true"* && "$rr" == *"\"cutMade\":true"* && "$rr" == *"\"cutSessionOpened\":true"* ]]'
  chk "이어서 시키기: 시험이 만든 프로세스를 모두 정리" '[[ "$rr" == *"\"cleanClean\":true"* ]]'
  # 자식 세션 파일에 LLM 키가 남지 않는다 (키는 환경으로만 받고 대화 기록에 나오지 않음). 양성 대조: 같은 폴더에서 첫 지시는 찾아진다
  chk "이어서 시키기: 세션 파일에 키(mock-key)가 없음 (세션 파일은 있고, 같은 grep 이 첫 지시는 찾음)" '[[ -n "$(find "$TMP/agent/jobs" -path "*/sessions/*" -name "*.jsonl" | head -1)" && -n "$(grep -rl "FIRST-" "$TMP"/agent/jobs/run-*/sessions 2>/dev/null | head -1)" && -z "$(grep -rl "mock-key" "$TMP"/agent/jobs/run-*/sessions 2>/dev/null | head -1)" ]]'
}
if [[ "${OXY_E2E_ONLY:-}" == resume ]]; then
  # tool_text 는 아래 구역들이 정의한다: 이 구역만 돌릴 때도 쓰도록 먼저 정의한다
  tool_text() { jq -rs 'last | [.body.messages[] | select(.role=="tool") | .content | tostring] | join(" ")' "$REQ"; }
  resume_section
  (( F == 0 )) && log "E2E(이어서 시키기만) 통과" || die "E2E(이어서 시키기만) 실패 $F 건"
  exit 0
fi

# foreground bash 기본 시간 제한 (docs/job-lifecycle-spec.md §5 · D1, Q2): 표식 sleep 을 제한보다 오래 돌리는 호출은 제한에서 끝나고,
# 결과에 시간 초과 · background 안내가 붙고, 표식 sleep 은 남지 않는다. OXY_E2E_ONLY=bashtimeout 이면 이 구역만 돌린다
# 표식은 이 실행의 것만 센다 (TSLEEP_MARK). 남은 것은 그 표식으로 찾은 pid 만 끝낸다
tsleeps() { powershell.exe -NoProfile -Command "@(Get-CimInstance Win32_Process -Filter \"Name='sleep.exe'\" | Where-Object { (\$_.CommandLine -split '\s+') -contains '$TSLEEP_MARK' }).Count" | tr -d '\r'; }
tsleep_clean() { powershell.exe -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='sleep.exe'\" | Where-Object { (\$_.CommandLine -split '\s+') -contains '$TSLEEP_MARK' } | ForEach-Object { Stop-Process -Id \$_.ProcessId -Force }" >/dev/null 2>&1 || true; }
tool_text() { jq -rs 'last | [.body.messages[] | select(.role=="tool") | .content | tostring] | join(" ")' "$REQ"; }
bash_timeout_section() {
  local t0 el_def el_clamp el_low tx_def tx_clamp tx_low left_def left_clamp left_low args_def ra
  t0=$SECONDS; OXY_BASH_TIMEOUT=3 OXY_BASH_TIMEOUT_MAX=4 run bash-timeout; el_def=$((SECONDS - t0)); tx_def=$(tool_text)
  args_def=$(jq -rs 'last | [.body.messages[] | select(.role=="assistant") | .tool_calls[]?.function.arguments] | join(" ")' "$REQ")
  sleep 1; left_def=$(tsleeps); tsleep_clean
  chk "bash 기본 제한: timeout 없는 호출이 OXY_BASH_TIMEOUT(3초)에서 끝나고 background 안내가 붙음 (${el_def}s)" '[[ "$tx_def" == *"Command timed out after 3 seconds"* && "$tx_def" == *"background tool"* && "$out" == *after-timeout* && $el_def -lt 30 ]]'
  t0=$SECONDS; OXY_BASH_TIMEOUT=3 OXY_BASH_TIMEOUT_MAX=4 run bash-clamp; el_clamp=$((SECONDS - t0)); tx_clamp=$(tool_text)
  sleep 1; left_clamp=$(tsleeps); tsleep_clean
  chk "bash 기본 제한: 모델이 준 9999초는 OXY_BASH_TIMEOUT_MAX(4초)로 줄어 끝남 (${el_clamp}s)" '[[ "$tx_clamp" == *"Command timed out after 4 seconds"* && "$out" == *after-clamp* && $el_clamp -lt 30 ]]'
  t0=$SECONDS; OXY_BASH_TIMEOUT=3 OXY_BASH_TIMEOUT_MAX=4 run bash-lower; el_low=$((SECONDS - t0)); tx_low=$(tool_text)
  sleep 1; left_low=$(tsleeps); tsleep_clean
  chk "bash 기본 제한: 기본값보다 낮게 준 2초는 그대로 (${el_low}s)" '[[ "$tx_low" == *"Command timed out after 2 seconds"* && "$out" == *after-lower* ]]'
  # Q2 (docs/job-lifecycle-spec.md §7): pi 가 제한에서 taskkill /F /T 로 끝내도 MSYS 손자(표식 sleep)가 남던 것을 oxy-bash-override 가 끝낸다
  chk "bash 기본 제한: 제한 뒤 표식 sleep 0개 (기본 $left_def · 상한 $left_clamp · 낮은 값 $left_low)" '[[ "$left_def" == 0 && "$left_clamp" == 0 && "$left_low" == 0 ]]'
  # 사용자가 도중에 중단 (RPC abort): 같은 방법으로 끝난다. 표식 · 정리는 시험이 정한다 (tests/rpc-bash-abort.mjs)
  ra=$(cd "$TMP/work" && timeout 120 "$OXY_NODE" "$(winpath "$OXY_HOME/tests/rpc-bash-abort.mjs")" "$OXY_PI_CLI" "$(winpath "$TMP/work")" 2>"$TMP/rpc-bash-abort.err" | tail -1) || true
  [[ -s "$TMP/rpc-bash-abort.err" ]] && cat "$TMP/rpc-bash-abort.err"
  printf '\n\033[1m[rpc-bash-abort]\033[0m %s\n' "$ra"
  chk "bash 중단: 실행 중 abort → 표식 sleep 0개, 시험이 만든 프로세스 정리" '[[ "$ra" == *"\"started\":true"* && "$ra" == *"\"goneAfterAbort\":true"* && "$ra" == *"\"cleanClean\":true"* ]]'
  # 주입한 timeout 은 대화 기록의 호출 인자에 나타나지 않는다 (pi 가 검증한 사본에 넣는다)
  chk "bash 기본 제한: 넣은 timeout 이 대화 기록의 호출 인자에 보이지 않음" '[[ "$args_def" == *"sleep"* && "$args_def" != *timeout* ]]'
}
if [[ "${OXY_E2E_ONLY:-}" == bashtimeout ]]; then
  bash_timeout_section
  (( F == 0 )) && log "E2E(bash 시간 제한만) 통과" || die "E2E(bash 시간 제한만) 실패 $F 건"
  exit 0
fi

# 주기 점검 (docs/job-lifecycle-spec.md §4 §5, 단계 6): 짧은 한도로 subagent 하나를 끝내고, 알림이 모델 요청에 들어간다 · background 무출력 알림도 한 번 들어간다
# 한도 값은 시험 전용 밀리초 변수로 줄인다 (OXY_SUBAGENT_MAX_MS · OXY_JOBS_IDLE_NOTICE_MS · OXY_JOBS_SWEEP_MS). 표식 sleep 은 이 실행의 SLEEP_MARK 만 세고 정리한다. OXY_E2E_ONLY=joblimits 이면 이 구역만 돌린다
lsleeps() { powershell.exe -NoProfile -Command "@(Get-CimInstance Win32_Process -Filter \"Name='sleep.exe'\" | Where-Object { (\$_.CommandLine -split '\s+') -contains '$SLEEP_MARK' }).Count" | tr -d '\r'; }
lsleep_clean() { powershell.exe -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='sleep.exe'\" | Where-Object { (\$_.CommandLine -split '\s+') -contains '$SLEEP_MARK' } | ForEach-Object { Stop-Process -Id \$_.ProcessId -Force }" >/dev/null 2>&1 || true; }
job_limits_section() {
  local conv log left before pid n req
  # 모델 요청의 사용자 메시지(알림)에서 문구가 나온 메시지 수: mock 은 마지막 사용자 메시지를 답에 되풀이하므로 전체 글에서 세면 두 번 센다
  user_mentions() { jq -rs --arg t "$1" 'last | [.body.messages[] | select(.role == "user") | .content | tostring | select(contains($t))] | length' "$REQ"; }
  # 한도(12초)가 오기 전에 표식 sleep 이 1개 돌고 있어야 한도 뒤의 0개가 끝낸 결과다 (양성 대조). pi 는 뒤에서 돌리고 표식 수를 짧게 되풀이해서 본다
  OXY_SUBAGENT_MAX_MS=12000 OXY_JOBS_SWEEP_MS=500 run sub-limit & pid=$!
  before=0
  for _ in $(seq 8); do before=$(lsleeps); [[ "$before" == 1 ]] && break; sleep 0.5; done
  wait "$pid" || true; REQ="$REQLOG"   # 뒤에서 돈 run 의 REQ 는 이 셸에 없다
  sleep 2; left=$(lsleeps); lsleep_clean
  conv=$(jq -rs "last | $CONV" "$REQ"); req=$(nreq)
  log=$(ls -t "$TMP/agent/jobs/"run-*/logs/job-1.log 2>/dev/null | head -1)
  # 이유는 완료 알림 한 건에 실린다 (따로 알리는 글이 없으므로 모델 턴이 한 번 더 열리지 않는다: 요청은 시작 · 도구 결과 · 완료 알림 뒤 3번)
  chk "점검: 총 시간 한도를 넘은 subagent 는 끝나고, 완료 알림 한 건에 이유가 실려 모델 요청에 들어감" '[[ "$conv" == *"[oxy-jobs] job-1 (scout: scenario:env-sleep long) stopped in"* && "$conv" == *"was stopped because it reached its time limit of 12 seconds."* ]]'
  chk "점검: 끝낸 subagent 의 손자 표식 sleep 은 한도 전 $before 개 → 뒤 0개, 작업 로그에 무엇을 왜 끝냈는지 한 줄" '[[ "$before" == 1 && "$left" == 0 && -n "$log" && "$(cat "$log")" == *"[oxy-jobs] stopped job-1 and its processes: time limit 12s"* ]]'
  n=$(user_mentions "time limit of 12 seconds")
  # -p 에서는 예전의 별도 알림도 완료 알림과 한 메시지로 나가 요청 수로는 가려지지 않는다(요청 $req 회). 별도 알림이 모델을 깨우는 것은 단위 시험이 본다
  chk "점검: 한도 이유는 사용자 메시지 한 건에 한 번만 ($n)" '[[ "$n" == 1 ]]'
  # 출력 없이 2초 넘은 background: 알림이 모이는 사이 작업이 끝나면 "아직 실행 중" 알림은 버린다 (거짓 알림 없음)
  OXY_JOBS_IDLE_NOTICE_MS=2000 OXY_JOBS_SWEEP_MS=500 run bg-idle
  conv=$(jq -rs "last | $CONV" "$REQ")
  chk "점검: 대화가 끝나기 전에 이미 끝난 background 의 무출력 알림은 버려지고 완료 알림만 들어감" '[[ "$conv" != *"has printed no output"* && "$conv" == *"[oxy-jobs] job-1 done (exit 0)"* ]]'
  # 양성 대조: 같은 시나리오에서 기다리는 시간을 줄여 작업이 아직 실행 중일 때 내보내면 알림이 들어간다
  OXY_JOBS_IDLE_NOTICE_MS=2000 OXY_JOBS_SWEEP_MS=500 OXY_JOBS_WAIT_MS=3500 run bg-idle
  conv=$(jq -rs "last | $CONV" "$REQ")
  n=$(user_mentions "has printed no output for 2 seconds")
  chk "점검: 아직 실행 중인 background 의 무출력 알림은 모델 요청에 한 번 들어가고, 작업은 끝까지 감 ($n)" '[[ "$n" == 1 && "$conv" == *"[oxy-jobs] job-1 is still running but has printed no output for 2 seconds: echo idle-start; sleep 5; echo idle-done"* && "$conv" == *"[oxy-jobs] job-1 done (exit 0)"* ]]'
}
if [[ "${OXY_E2E_ONLY:-}" == joblimits ]]; then
  job_limits_section
  (( F == 0 )) && log "E2E(주기 점검만) 통과" || die "E2E(주기 점검만) 실패 $F 건"
  exit 0
fi

# SYSTEM.md 방식 (docs/system-prompt-spec.md §3 · §5 M0 · §7 단계 2): agent/templates/system-prompt 를 임시 agent 폴더에 덮어 본 대화와 세 역할이 받는 시스템 프롬프트를 mock 요청으로 본다
# 실제 agent/ 에는 SYSTEM.md 가 없다. 폴더가 생기는 것은 이 임시 폴더뿐이다. OXY_E2E_ONLY=sysprompt 이면 이 구역만 돌린다
SPW="$TMP/spwork"
sp_run() { : > "$REQLOG"; out=$(cd "${SPDIR:-$SPW}" && timeout 120 "$OXY_NODE" "$OXY_PI_CLI" --no-session ${SPARGS:-} -p "scenario:$1" < /dev/null 2>&1) || true; REQ="$REQLOG"; printf '\n\033[1m[%s]\033[0m %s\n' "$1" "$(head -c 120 <<< "$out" | tr '\n' ' ')"; }
sp_main() { head -n1 "$REQ" | jq -r '.body.messages[0].content | tostring'; }
sp_childq() { jq -c 'select(.body.messages | map(select(.role=="user"))[0].content | tostring | contains("Task:"))' "$REQ" | sed -n 1p; }
sp_child() { sp_childq | jq -r '.body.messages[0].content | tostring'; }
sp_ctools() { sp_childq | jq -r '[.body.tools[].function.name] | sort | join(",")'; }
# 시스템 프롬프트 글 → 섹션 $2 안에서 줄 앞머리 `- 이름` 의 이름들 (정렬, 쉼표로 이음)
sp_names() { printf '%s\n' "$1" | sed -n "/^<$2>\$/,/^<\\/$2>\$/p" | sed -n 's/^- \([A-Za-z0-9_-]*\).*/\1/p' | sort | paste -sd,; }
sp_tags() { printf '%s\n' "$1" | grep -xE '<(work_model|tasks|jobs|tool_use|shell|editing|working_rules|approval|precedence|communication|project_context|skills|cwd|tools|cli_programs|docs|addendum|scouting|reviewing|making_the_change|report)>' | tr -d '<>' | paste -sd' '; }
sp_skills() { printf '%s\n' "$1" | sed -n 's/^ *<name>\(.*\)<\/name>$/\1/p' | sort | paste -sd,; }
SP_PI_DEFAULT='You are a coding assistant running inside pi|Additional tools may be available|Pi documentation \(read only|Be concise in your responses|Show file paths clearly'
SP_CLI_ALL="rg fd jq just ast-grep hurl usql sql psmux glab gh agent-browser obscura"
# 이 PC 에 실제로 있는 프로그램 (파일 확인: 번들 bin · SQLcl · ast-grep 은 VC++ 런타임 DLL 도)
sp_present() {
  local n f out="" sr; sr=$(cygpath -u "${SYSTEMROOT:-C:/Windows}")
  for n in $SP_CLI_ALL; do
    f="$OXY_HOME/bin/$n.exe"; [[ $n == sql ]] && f="$OXY_HOME/runtime/sqlcl/bin/sql"
    [[ -f "$f" ]] || continue
    if [[ $n == ast-grep && ! -f "$OXY_HOME/bin/VCRUNTIME140.dll" && ! -f "$sr/System32/VCRUNTIME140.dll" && ! -f "$sr/Sysnative/VCRUNTIME140.dll" ]]; then continue; fi
    out+="$n"$'\n'
  done
  printf '%s' "$out" | sort | paste -sd,
}
system_prompt_section() {
  local T="$OXY_HOME/agent/templates/system-prompt" SP="$TMP/agent-sp" keep="$PI_CODING_AGENT_DIR" ENABLED_NAMES
  local plain_main plain_child bare_main bare_child M C tl listed expd docs_dir bytes
  mkdir -p "$SPW"; (cd "$SPW" && git init -q)
  ENABLED_NAMES=$(ls "$TMP/agent/skills" | sort | paste -sd,)

  # 1) SYSTEM.md 가 없으면 본 대화 · subagent 의 프롬프트는 새 확장이 있어도 없어도 같고 예전 모양이다 (자식 인자: 역할 글은 <addendum> 으로 붙는다)
  OXY_FLOW=on sp_run sub-sync; plain_main=$(sp_main); plain_child=$(sp_child)
  mv "$TMP/agent/extensions/oxy-system-prompt.ts" "$TMP/oxy-system-prompt.aside"
  OXY_FLOW=on sp_run sub-sync; bare_main=$(sp_main); bare_child=$(sp_child)
  mv "$TMP/oxy-system-prompt.aside" "$TMP/agent/extensions/oxy-system-prompt.ts"
  chk "SYSTEM.md 없음: 본 대화 프롬프트가 새 확장이 있어도 없어도 같고, pi 기본 프롬프트 + prompt-trim 의 docs 문단이다" '[[ -n "$plain_main" && "$plain_main" == "$bare_main" && "$plain_main" == "You are a coding assistant running inside pi"* && "$plain_main" == *"Pi harness docs — read only when"* ]]'
  chk "SYSTEM.md 없음: subagent 프롬프트가 같고, 역할 글은 pi 프롬프트의 <addendum> 에 붙는다 (--append-system-prompt)" '[[ -n "$plain_child" && "$plain_child" == "$bare_child" && "$plain_child" == "You are a coding assistant running inside pi"* && "$plain_child" == *"<addendum>"*"You are a scout working for another agent"* ]]'
  # 임시 agent 폴더에는 위에서 agent/templates (system-prompt 포함)가 복사돼 있다: pi 는 그 폴더를 읽지 않는다 (SYSTEM.md · AGENTS.md · skill · 역할 어느 것도 적용되지 않음)
  chk "SYSTEM.md 없음: agent/templates/system-prompt 는 pi 가 읽지 않는다 (새 원칙 · AGENTS.md · outline 안내가 프롬프트에 없음)" '[[ -d "$TMP/agent/templates/system-prompt" && "$plain_main" != *"You are Oxygen Pi"* && "$plain_main" != *"# This PC"* && "$plain_main" != *"ast-grep outline"* && "$plain_main" != *"templates/system-prompt"* && "$(sp_skills "$plain_main")" == "$ENABLED_NAMES" ]]'
  chk "SYSTEM.md 없음: 새 섹션(cli_programs)이 없다" '[[ "$plain_main" != *"<cli_programs>"* && "$plain_child" != *"<cli_programs>"* ]]'

  # 2) SYSTEM.md 가 있는 임시 agent 폴더 (템플릿을 agent 폴더처럼 덮는다: SYSTEM.md · AGENTS.md · agents/ · skill 덮어쓰기)
  cp -r "$TMP/agent" "$SP"
  cp "$T/SYSTEM.md" "$T/AGENTS.md" "$SP/"
  rm -rf "$SP/agents"; cp -r "$T/agents" "$SP/agents"
  cp -r "$T/skill-library/." "$SP/skill-library/"; cp -r "$T/skill-library/." "$SP/skills/"
  # 앞 구역(여러 연결)이 deep 수준을 Claude 연결로 바꿔 두었을 수 있다: reviewer(deep)도 vLLM mock 으로 받게 되돌린다
  jq '(.levels[] | select(.id=="deep")) |= (del(.connection) | .model="qwen3.8-27b" | .thinking="high")' "$SP/llm.json" > "$TMP/llm-sp.json" && mv "$TMP/llm-sp.json" "$SP/llm.json"
  export PI_CODING_AGENT_DIR="$(winpath "$SP")"

  if (( HAS_DBHUB )); then mcp_on "$SP"; fi
  OXY_FLOW=on sp_run env
  mcp_off "$SP"
  M=$(sp_main); tl=$(first '[.body.tools[].function.name] | sort | join(",")')
  listed=$(sp_names "$M" tools | tr ',' '\n' | sort | paste -sd,)
  chk "M0 본 대화: SYSTEM.md 로 시작하고 절이 정해진 순서로 붙는다" '[[ "$M" == "You are Oxygen Pi, a coding agent"* && "$(sp_tags "$M")" == "work_model tasks jobs tool_use shell editing working_rules approval precedence communication project_context skills cwd tools cli_programs docs" ]]'
  chk "M0 본 대화: <tools> 는 요청에 실제 선언된 도구와 같다 ($tl)" '[[ -n "$tl" && "$listed" == "$tl" && "$tl" == *flow_plan* && "$tl" == *subagent* ]]'
  # MCP 도구(dbhub 연결)는 pi 의 MCP 확장이 서버를 기다린 뒤에 켜진다: <tools> 가 첫 처리 함수 시점의 목록(selectedTools)이면 빠진다
  if (( HAS_DBHUB )); then chk "M0 본 대화: MCP 도구(dbhub)도 선언된 도구와 <tools> 양쪽에 있다" '[[ ",$tl," == *,mcp__dbhub__*  && ",$listed," == *,mcp__dbhub__* ]]'; else log "dbhub 를 받지 않아 MCP <tools> 검사는 건너뜀"; fi
  chk "M0 본 대화: pi 기본 문구가 없다" '! grep -qE "$SP_PI_DEFAULT" <<< "$M"'
  expd=$(sp_present); listed=$(sp_names "$M" cli_programs)
  chk "M0 본 대화: <cli_programs> 는 이 PC 에 있는 프로그램과 같다 ($listed)" '[[ -n "$expd" && "$listed" == "$expd" ]]'
  chk "M0 본 대화: skill 이름은 켜진 skill 일 때만 적힌다" '[[ -z "$(grep -o "(skill: [a-z-]*)" <<< "$M" | sed "s/(skill: \(.*\))/\1/" | while read -r s; do [[ ",$ENABLED_NAMES," == *",$s,"* ]] || echo "$s"; done)" && "$(sp_skills "$M")" == "$ENABLED_NAMES" ]]'
  docs_dir=$(sed -n 's/.*itself: \(.*\)\/<topic>\.md.*/\1/p' <<< "$M")
  chk "M0 본 대화: <docs> 는 실제 pi 문서 폴더를 가리키는 한 문단이다 ($docs_dir)" '[[ -d "$docs_dir" && "$M" != *"- Additional docs: "* && $(grep -c "^Pi harness docs" <<< "$M") == 1 ]]'
  bytes=$(printf '%s' "$M" | wc -c)
  log "SYSTEM.md 방식 본 대화 프롬프트: $bytes바이트 (한도 13573 = 지금 12927 의 105%, <docs> 포함)"
  chk "M0 본 대화: 프롬프트 크기가 지금(12,927바이트)의 105% 이하 ($bytes)" '[[ $bytes -le 13573 ]]'
  chk "M0 본 대화: 폐쇄망 · 한국어 안내는 SYSTEM.md 가 아니라 AGENTS.md(<project_context>) 에 있다" '[[ "${M%%<project_context>*}" != *[Cc]losed* && "${M%%<project_context>*}" != *Korean* && "${M#*<project_context>}" == *"Network: closed"*"Korean"* ]]'

  # 3) 세 역할: 역할 글이 프롬프트의 맨 앞, 그 역할의 도구에 딸린 절만, 가진 도구의 이름만
  local role scenario_of
  for role in scout reviewer worker; do
    case $role in scout) scenario_of=sub-sync ;; reviewer) scenario_of=sub-review ;; worker) scenario_of=sub-work ;; esac
    OXY_FLOW=on sp_run $scenario_of
    C=$(sp_child); tl=$(sp_ctools); listed=$(sp_names "$C" tools | tr ',' '\n' | sort | paste -sd,)
    chk "M0 $role: 역할 글이 맨 앞이고 SYSTEM.md 의 고른 절만 붙는다" '[[ "$C" == "You are the $role of Oxygen Pi"* && -z "$(grep -E "^<(work_model|tasks|jobs|approval|precedence|communication|docs)>" <<< "$C")" && "$C" == *"<tool_use>"* && "$C" == *"<shell>"* && "$C" == *"<working_rules>"* && "$C" == *"<project_context>"* && "$C" == *"<cli_programs>"* ]]'
    if [[ $role == worker ]]; then
      chk "M0 worker: edit · write 가 있으니 <editing> 이 붙는다" '[[ "$C" == *"<editing>"* ]]'
      chk "M0 worker: flow_ · subagent 의 이름이 없다 (background 는 가졌다)" '[[ "$C" != *flow_* && "$C" != *subagent* && "$tl" == *background* ]]'
    else
      chk "M0 $role: 읽기 전용이라 <editing> 이 없고, flow_ · subagent · background 의 이름이 없다" '[[ "$C" != *"<editing>"* && "$C" != *flow_* && "$C" != *subagent* && "$C" != *background* ]]'
    fi
    chk "M0 $role: <tools> 는 요청에 실제 선언된 도구와 같다 ($tl)" '[[ -n "$tl" && "$listed" == "$tl" ]]'
    chk "M0 $role: pi 기본 문구가 없다" '! grep -qE "$SP_PI_DEFAULT" <<< "$C"'
    chk "M0 $role: 가져다 쓴 절에 '사용자' 가 없다 (읽는 것은 본 대화)" '[[ "$(sed -n "/^<tool_use>\$/,/^<\\/working_rules>\$/p" <<< "$C")" != *[Uu]ser* ]]'
    bytes=$(printf '%s' "$C" | wc -c); log "SYSTEM.md 방식 $role 프롬프트: $bytes바이트"
  done
  OXY_FLOW=on sp_run sub-sync;   C=$(sp_child)
  chk "M0 scout: skill 은 역할 머리의 skills 3개뿐, 프로그램은 rg fd jq ast-grep 만" '[[ "$(sp_skills "$C")" == "find-code,json-querying,structural-code-search" && "$(sp_names "$C" cli_programs | tr "," "\n" | grep -vxE "rg|fd|jq|ast-grep" | wc -l)" == 0 ]]'
  chk "M0 scout: 도구는 read grep bash 뿐 (find · ls 뺌)" '[[ "$(sp_ctools)" == "bash,grep,read" ]]'
  OXY_FLOW=on sp_run sub-review; C=$(sp_child)
  chk "M0 reviewer: skill 은 find-code project-task-running structural-code-search 뿐" '[[ "$(sp_skills "$C")" == "find-code,project-task-running,structural-code-search" && "$(sp_ctools)" == "bash,grep,read" ]]'
  OXY_FLOW=on sp_run sub-work;   C=$(sp_child)
  chk "M0 worker: skills 목록이 없으니 켜진 skill 모두" '[[ "$(sp_skills "$C")" == "$ENABLED_NAMES" && "$(sp_ctools)" == "background,bash,edit,grep,read,write" ]]'

  # 4) 역할의 skills 목록 환경변수는 본 대화에도, 목록 없는 역할에도 새지 않는다 (이 PC 의 환경에 남은 값이 있어도)
  OXY_SUBAGENT_SKILLS=json-querying OXY_FLOW=on sp_run sub-work; M=$(sp_main); C=$(sp_child)
  chk "skills 환경변수: 환경에 값이 있어도 본 대화와 목록 없는 worker 는 켜진 skill 모두" '[[ "$(sp_skills "$M")" == "$ENABLED_NAMES" && "$(sp_skills "$C")" == "$ENABLED_NAMES" ]]'
  OXY_SUBAGENT_SKILLS=json-querying OXY_FLOW=on sp_run sub-sync; C=$(sp_child)
  chk "skills 환경변수: 목록 있는 scout 는 환경 값이 아니라 역할 머리의 목록" '[[ "$(sp_skills "$C")" == "find-code,json-querying,structural-code-search" ]]'

  # 5) 신뢰한 프로젝트의 .pi/SYSTEM.md 는 Oxygen 의 SYSTEM.md 를 통째로 대신한다. 실행할 때의 사실 섹션은 그대로 붙고, subagent 는 agent 폴더의 SYSTEM.md 로 조립한다
  local PW="$TMP/spproj"; mkdir -p "$PW/.pi"; (cd "$PW" && git init -q)
  printf 'PROJECT-PROMPT: answer with one word.\n' > "$PW/.pi/SYSTEM.md"
  SPDIR="$PW" SPARGS="--approve" OXY_FLOW=on sp_run sub-sync; M=$(sp_main); C=$(sp_child)
  chk "프로젝트 .pi/SYSTEM.md: 그 글이 프롬프트의 맨 앞이고 Oxygen 의 원칙 절은 없다" '[[ "$M" == "PROJECT-PROMPT: answer with one word."* && "$M" != *"<work_model>"* && "$M" != *"You are Oxygen Pi"* ]]'
  chk "프로젝트 .pi/SYSTEM.md: 실행할 때의 사실(tools · cli_programs · docs)과 AGENTS.md 는 그대로 붙는다" '[[ "$(sp_tags "$M")" == "project_context skills cwd tools cli_programs docs" ]]'
  chk "프로젝트 .pi/SYSTEM.md: subagent 는 이 agent 폴더의 SYSTEM.md 로 조립한다" '[[ "$C" == "You are the scout of Oxygen Pi"* && "$C" == *"<tool_use>"* && "$C" != *PROJECT-PROMPT* ]]'
  SPDIR="$PW" OXY_FLOW=on sp_run env; M=$(sp_main)
  chk "프로젝트 .pi/SYSTEM.md: 신뢰하지 않으면(--approve 없음, 기본 ask) 쓰지 않는다" '[[ "$M" == "You are Oxygen Pi, a coding agent"* ]]'

  export PI_CODING_AGENT_DIR="$keep"
}
if [[ "${OXY_E2E_ONLY:-}" == sysprompt ]]; then
  system_prompt_section
  (( F == 0 )) && log "E2E(SYSTEM.md 방식만) 통과" || die "E2E(SYSTEM.md 방식만) 실패 $F 건"
  exit 0
fi

run env
chk "최종 응답 수신"                         '[[ "$out" == *MOCK-DONE* ]]'
chk "bash 도구가 Git Bash(Msys)에서 실행"      '[[ "$out" == *hello-from-Msys* ]]'
chk "번들 fd / jq 래퍼가 PATH 우선"            '[[ "$out" == *"/agent/bin/fd"* && "$out" == *"$OXY_HOME/wrappers/jq"* ]]'
chk "sql 은 래퍼로 연결"                      '[[ "$out" == *"$OXY_HOME/wrappers/sql"* ]]'
chk "요청 2회 (tool call → 결과 회신)"          '[[ $(nreq) -eq 2 ]]'
chk "model id / Authorization"               '[[ $(first .body.model) == qwen3.6-coder-30b && $(first .headers.authorization) == "Bearer mock-key" ]]'
chk "max_tokens 사용, store·developer role 없음" '[[ $(first ".body.max_tokens // empty") != "" && $(first ".body | has(\"store\")") == false && $(first "[.body.messages[].role] | index(\"developer\")") == null ]]'
chk "sampling (temperature 0.7, top_k 20)"   '[[ $(first .body.temperature) == 0.7 && $(first .body.top_k) == 20 ]]'
chk "내장 tools 5종 + oxy-jobs 2종 (+MCP direct)" '[[ $(first "[.body.tools[].function.name | select(startswith(\"mcp__\") | not)] | sort | join(\",\")") == "background,bash,edit,grep,read,subagent,write" ]]'
chk "AGENTS.md 가 시스템 프롬프트에 포함"        '[[ $(first ".body.messages[0].content | tostring | contains(\"oxygen-pi-system\")") == true ]]'
SYS="$(first '.body.messages[0].content | tostring')"
ENABLED=$(ls "$TMP/agent/skills")
missing_skill=$(for s in $ENABLED; do grep -q "<name>$s</name>" <<< "$SYS" || echo "$s"; done)
chk "켜진 skill $(wc -w <<< "$ENABLED")개가 모두 프롬프트에 노출" '[[ -n "$ENABLED" && -z "$missing_skill" ]]'
chk "skill-library 원본은 프롬프트에 없음"        '[[ "$SYS" != *"skill-library"* ]]'
# prompt-trim: pi 의 docs 안내(문서 위치 3줄 + 주제별 안내)를 한 문단으로 바꿨다. pi 가 문구를 바꾸면 조용히 꺼지므로 실제 요청으로 본다 (docs/upgrade-check-spec.md §3 C1)
chk "prompt-trim: pi 문서 안내를 한 문단으로 바꿈"   '[[ "$SYS" == *"Pi harness docs — read only when"* && "$SYS" != *"- Additional docs: "* ]]'
log "첫 요청 크기: system $(first '.body.messages[0].content | tostring | length')자, tools $(first '.body.tools | tostring | length')자"

run offline-install
chk "bash-guard: npm install 차단(deny)"     '[[ "$out" == *"oxy-guard/offline-install"* ]]'

run git-push
chk "bash-guard: 확인 UI 없는 모드에서 git push 차단" '[[ "$out" == *"oxy-guard/git-history"* && "$out" == *"no confirmation UI"* ]]'

run edit-unread
chk "read-before-edit: 읽지 않은 파일 edit 차단"  '[[ "$out" == *"oxy-read-before-edit"* && $(cat "$TMP/work/sample.txt") == "hello world" ]]'

run write-existing
chk "read-before-edit: 기존 파일 write 차단"      '[[ "$out" == *"oxy-read-before-edit"* && $(cat "$TMP/work/sample.txt") == "hello world" ]]'

run read-then-edit
chk "read-before-edit: read 후 edit 는 허용"      '[[ "$out" != *"BLOCKED"* && $(cat "$TMP/work/sample.txt") == "bye world" ]]'

run big-output
chk "context-budget: 긴 bash 출력 축약"          '[[ "$out" == *"characters omitted"* && "$out" == *"30000"* && ${#out} -lt 14000 ]]'

run text-toolcall
chk "loop-guard: 텍스트 tool call 감지 → 재호출 안내" '[[ "$out" == *"[oxy-loop-guard]"* && $(nreq) -eq 2 ]]'

run read-skill
chk "skill: 프롬프트의 위치로 SKILL.md 읽기"       '[[ "$out" == *"# Find code and files (rg, fd)"* && "$out" == *"First: built-in tools or CLI?"* ]]'

if (( HAS_DBHUB )); then
  mcp_on "$TMP/agent"
  run db-mcp
  chk "dbhub MCP: pi 가 도구를 선언하고 SQLite 조회"  '[[ "$out" == *'"'"'"n": 4'"'"'* || "$out" == *'"'"'\"n\": 4'"'"'* ]]'
  chk "dbhub MCP: exposure=direct 로 바로 선언"     '[[ $(first "[.body.tools[].function.name] | map(select(startswith(\"mcp__dbhub__execute_sql\"))) | length") -ge 1 ]]'
  run env-mcp
  mcp_off "$TMP/agent"
  chk "MCP env \"!command\" 로 DPAPI 비밀값 주입"   '[[ "$out" == *"ENVCHECK: match"* ]]'
else
  log "dbhub 미포함 → DB MCP 시나리오 생략"
fi

# ---- oxy-jobs: 백그라운드 작업 · subagent ----
run bg-start
chk "background: 끝나면 결과를 알리고 이어서 응답"  '[[ "$out" == *"[oxy-jobs] job-1 done (exit 0)"* && "$out" == *"bg-finished-ok"* ]]'
chk "background: 작업 로그 파일 (실행 폴더)"     '[[ -n "$(ls "$TMP/agent/jobs/"run-*/logs/job-1.log 2>/dev/null)" ]]'
chk "background: 비대화형은 상태 파일을 쓰지 않음" '[[ -z "$(ls "$TMP/agent/jobs/"run-*/state.json 2>/dev/null)" ]]'

run bg-guard
chk "background 도 bash-guard 검사 (npm install 차단)" '[[ "$out" == *"oxy-guard/offline-install"* ]]'

run sub-sync
chk "subagent: 별도 컨텍스트 실행 후 결과 반환"     '[[ "$out" == *"(scout: scenario:env check the environment) done"* && "$out" == *"hello-from-Msys"* ]]'
: > "$REQLOG"
out=$(cd "$TMP/work" && timeout 120 "$OXY_NODE" "$OXY_PI_CLI" --no-session -p --model qwen3.8-27b --thinking low "scenario:sub-sync" < /dev/null 2>&1) || true
child() { jq -r 'select((.body.messages | map(select(.role=="user"))[0].content | tostring) | test("Task:")) | "\(.body.model) \(.body.chat_template_kwargs.enable_thinking)"' "$REQLOG" | sort -u | tr '\n' ' '; }
cm=$(child)
# scout 의 기본 수준 light 는 기본 모델(coder-30b)과 같다 → "기본 모델" 로 보고 지금 대화의 모델(qwen3.8-27b)을 따른다. thinking 은 수준의 off (docs/tui-spec.md §11, 2026-11-14)
chk "subagent: 수준을 정하지 않으면 agent 의 기본 수준(scout=light) → 기본 모델과 같은 수준은 지금 대화 모델 ($cm)" '[[ "$cm" == "qwen3.8-27b false " ]]'
: > "$REQLOG"
out=$(cd "$TMP/work" && timeout 120 "$OXY_NODE" "$OXY_PI_CLI" --no-session -p "scenario:sub-level" < /dev/null 2>&1) || true
cl=$(child)
chk "subagent: level=deep → 그 수준의 모델 · thinking ($cl)" '[[ "$cl" == "qwen3.8-27b true " && "$out" == *"(scout: scenario:env deep check) done"* ]]'
chk "LLM 연결: 키는 DPAPI 로 저장되고 oxy.env 에는 남지 않음" '[[ -f "$TMP/agent/secrets.json" && $(jq -r "has(\"llm/vllm\")" "$TMP/agent/secrets.json") == true && -z "$(grep -E "^OXY_VLLM_API_KEY=" "$TMP/agent/oxy.env")" ]]'
chk "subagent: 자식에는 지정한 도구만 (재귀 방지)"   '[[ $(jq -r "select(.body.messages | map(select(.role==\"user\"))[0].content | tostring | contains(\"Task:\")) | [.body.tools[].function.name] | sort | join(\",\")" "$REQ" | sort -u) == "bash,find,grep,ls,read" ]]'

run sub-async
chk "subagent wait=false: 완료 후 결과 알림"        '[[ "$out" == *"(scout: scenario:env async check) done"* ]]'

# 동시 실행 제한: 자식 요청을 300ms 씩 늦춘 상태에서 요청이 들어온 순서로 판별
order() { jq -r '.body.messages | map(select(.role=="user"))[0].content | if type=="string" then . else map(.text // "") | join("") end | select(startswith("Task:")) | capture("env (?<x>[ABC])").x' "$REQ" | tr -d '\n'; }
# 동시 실행 수는 연결마다 (llm.json 의 maxConcurrent)
conc() { jq --argjson n "$1" '(.connections[] | select(.id=="vllm")).maxConcurrent = $n' "$TMP/agent/llm.json" > "$TMP/llm.json" && mv "$TMP/llm.json" "$TMP/agent/llm.json"; }
conc 1; run sub-par; o1=$(order)
chk "동시 실행 제한 1: 자식이 하나씩 순서대로 ($o1)"    '[[ "$o1" =~ ^(AA|BB|CC)(AA|BB|CC)(AA|BB|CC)$ ]]'
conc 3; run sub-par; o3=$(order); conc 2
chk "동시 실행 제한 3: 자식 3개가 함께 시작 ($o3)"      '[[ ${#o3} -eq 6 && $(printf %s "${o3:0:3}" | fold -w1 | sort -u | wc -l) -eq 3 ]]'

# subagent 를 멈추면 자식 pi 의 bash 도구가 띄운 손자 프로세스(MSYS)도 끝난다 (예전: taskkill /T 로는 sleep 이 남음)
# 이 실행의 표식($SLEEP_MARK)을 인자로 받은 sleep 만 센다 (예전: 시스템 전체의 sleep 41 을 세고 끝나면 모두 죽였다)
sleeps() { powershell.exe -NoProfile -Command "@(Get-CimInstance Win32_Process -Filter \"Name='sleep.exe'\" | Where-Object { (\$_.CommandLine -split '\s+') -contains '$SLEEP_MARK' }).Count" | tr -d '\r'; }
s0=$(sleeps)
run sub-stop
sleep 2; s1=$(sleeps)
chk "subagent 중지: 손자 프로세스까지 끝남 (sleep $SLEEP_MARK: $s0 → $s1)" '[[ "$out" == *"(scout: scenario:env-sleep long) stopped"* && "$s0" == 0 && "$s1" == 0 ]]'
powershell.exe -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='sleep.exe'\" | Where-Object { (\$_.CommandLine -split '\s+') -contains '$SLEEP_MARK' } | ForEach-Object { Stop-Process -Id \$_.ProcessId -Force }" >/dev/null 2>&1 || true

# ---- LLM 연결 여러 개 · 작업 수준 (docs/tui-spec.md §11) ----
# 자식 pi 의 bash 에 부모가 넘긴 키가 남지 않는다 (oxy-llm 이 받자마자 process.env 에서 지운다)
run sub-keys
kt=$(jq -r '[.body.messages[] | select(.role=="tool") | .content | tostring] | join(" ")' "$REQ" | grep -o 'inherit=[^ "\\]*' | sort -u | tr '\n' ' ')
chk "LLM 키: 자식 pi 의 bash 환경에 남지 않음 ($kt)" '[[ "$out" == *"(scout: scenario:env-keys look) done"* && "$kt" == "inherit=none " ]]'
# 두 번째 연결 claude (Anthropic 형식 mock) 를 더하고 deep 수준을 그쪽으로. 키는 DPAPI 로 저장
APORT=$((PORT + 1)); ALOG="$TMP/anthropic.jsonl"; : > "$ALOG"
# mock 은 워크스페이스가 지정되지 않은 조직 키처럼 동작한다 (anthropic-workspace-id 헤더가 없으면 400)
MOCK_ANTHROPIC_WORKSPACE=wrkspc_e2e1 MOCK_ANTHROPIC_KEY='sk-ant-$e2e!' "$OXY_NODE" "$(winpath "$OXY_HOME/tests/mock-anthropic.mjs")" "$APORT" "$(winpath "$ALOG")" >/dev/null & AMOCK_PID=$!
trap 'kill "${MOCK_PID:-}" "${AMOCK_PID:-}" 2>/dev/null || true; rm -rf "$TMP"' EXIT
"$OXY_NODE" --input-type=module -e "const s = await import(process.argv[1]); s.setSecret(process.argv[2], 'llm/claude', 'sk-ant-\$e2e!');" \
  "$(winpath "$OXY_HOME/installer/secrets.mjs" | sed 's#^#file:///#')" "$(winpath "$TMP/agent")"
jq --arg u "http://127.0.0.1:$APORT" '.connections += [{id: "claude", kind: "anthropic", name: "Claude", baseUrl: $u, maxConcurrent: 2, workspaceId: "wrkspc_e2e1",
  request: {retries: 0}, models: [{id: "claude-haiku-5-5", contextWindow: 131072, maxOutput: 16384}]}]
  | (.levels[] | select(.id=="deep")) |= (.connection="claude" | .model="claude-haiku-5-5" | .thinking="high")' "$TMP/agent/llm.json" > "$TMP/llm.json" && mv "$TMP/llm.json" "$TMP/agent/llm.json"
run sub-claude
ar=$(jq -c '{keyMatches, model, thinking, effort, max_tokens, workspace, firstUser}' "$ALOG" | head -1)
chk "여러 연결: 본 대화는 vLLM 기본 모델 그대로"      '[[ $(first .body.model) == qwen3.6-coder-30b ]]'
chk "여러 연결: deep 수준만 Claude 연결로 ($ar)"     '[[ $(wc -l < "$ALOG") -eq 1 && "$ar" == *"\"model\":\"claude-haiku-5-5\""* && "$ar" == *"claude-task review"* ]]'
chk "여러 연결: 부모가 넘긴 DPAPI 키로 인증 · effort high · 128K/16K 덮어쓰기" '[[ "$ar" == *"\"keyMatches\":true"* && "$ar" == *"\"thinking\":\"adaptive\",\"effort\":\"high\",\"max_tokens\":16384"* ]]'
chk "여러 연결: 조직 키의 워크스페이스 헤더 (anthropic-workspace-id)" '[[ "$ar" == *"\"workspace\":\"wrkspc_e2e1\""* ]]'
nc=$("$OXY_NODE" "$(winpath "$OXY_HOME/scripts/llm-check.mjs")" "$(winpath "$OXY_HOME")" "$(winpath "$TMP/agent")" --net 2>&1 | tr '	' ' ')
jq '(.connections[] | select(.id=="claude")) |= del(.workspaceId)' "$TMP/agent/llm.json" > "$TMP/llm-nows.json"
mkdir -p "$TMP/agent-nows"; cp "$TMP/llm-nows.json" "$TMP/agent-nows/llm.json"; cp "$TMP/agent/secrets.json" "$TMP/agent-nows/"
nw=$("$OXY_NODE" "$(winpath "$OXY_HOME/scripts/llm-check.mjs")" "$(winpath "$OXY_HOME")" "$(winpath "$TMP/agent-nows")" --net 2>&1 | tr '	' ' ')
chk "상태 점검: 워크스페이스 PASS · 없으면 FAIL 과 해결 방법" '[[ "$nc" == *"PASS 워크스페이스 wrkspc_e2e1"* && "$nw" == *"FAIL 이 API 키는 워크스페이스가 지정되지 않았습니다 → tweak.cmd의 LLM 연결에서 이 연결을 편집해 워크스페이스를 선택하세요"* ]]'
chk "여러 연결: light 수준은 vLLM 에서 실행"          '[[ "$out" == *"MOCK-ANTHROPIC Task: claude-task review"* && "$out" == *"(scout: scenario:env vllm-task) done"* && "$out" == *"hello-from-Msys"* ]]'

# 대화형 경로 (RPC 모드: 작업 패널·상태줄, 완료 시 새 턴, /jobs 로그 보기)
rpc=$(cd "$TMP/work" && timeout 240 "$OXY_NODE" "$(winpath "$OXY_HOME/tests/rpc-jobs.mjs")" "$OXY_PI_CLI" "$(winpath "$TMP/work")" 2>&1 | tail -1) || true
printf '\n\033[1m[rpc-jobs]\033[0m %s\n' "$rpc"
chk "대화형: 작업 패널·상태줄 표시"            '[[ "$rpc" == *"\"widgetRunning\":true"* && "$rpc" == *"\"statusRunning\":true"* && "$rpc" == *"\"widgetDone\":true"* ]]'
chk "대화형: 작업이 끝나면 새 턴으로 결과 전달"   '[[ "$rpc" == *"\"followUpTurn\":true"* ]]'
chk "대화형: /jobs → 로그 보기"               '[[ "$rpc" == *"\"jobsLogView\":true"* ]]'
chk "모니터: 상태 파일에 작업 목록·로그 경로"    '[[ "$rpc" == *"\"stateFile\":true"* && "$rpc" == *"\"stateRunning\":true"* ]]'
chk "모니터: 중지 요청 → 작업 중지·알림·모델에 전달" '[[ "$rpc" == *"\"monitorStop\":true"* && "$rpc" == *"\"monitorStopNotice\":true"* && "$rpc" == *"\"stopReported\":true"* ]]'
chk "모니터: 이미 끝난 작업 중지 요청은 실패로 기록" '[[ "$rpc" == *"\"monitorStopRejected\":true"* ]]'
chk "모니터: subagent 의 셸이 sub/<작업 id>/state.json 에, 그 셸을 모니터에서 중지, subagent 는 끝남 (jobs-view-spec §3)" '[[ "$rpc" == *"\"subState\":true"* && "$rpc" == *"\"subStop\":true"* && "$rpc" == *"\"subDone\":true"* ]]'
chk "실시간 활동: 도구 실행 중 live.json 에 상태 · 도구 요약" '[[ "$rpc" == *"\"liveTool\":true"* ]]'
chk "실시간 활동: 끝나면 대기 · 최근 이벤트(요청 · 도구 · 작업)" '[[ "$rpc" == *"\"liveIdle\":true"* ]]'
chk "실시간 활동: 긴 도구 동안에도 live.json 이 5초마다 갱신" '[[ "$rpc" == *"\"liveHeartbeat\":true"* ]]'

reclaim_section
orphan_section
resume_section
bash_timeout_section
job_limits_section

# oxy-flow: 별도 git 작업 폴더 (위 시나리오들은 OXY_FLOW=off 로 실행해 서로 영향을 주지 않게 한다)
FW="$TMP/flowwork"; mkdir -p "$FW"; (cd "$FW" && git init -q)
# 작업 기록은 세션 단위다: FSID 가 같으면 같은 세션을 다시 연다 (--session-id), 없으면 저장하지 않는 새 세션
frun() {
  : > "$REQLOG"
  local s=(--no-session); [[ -n ${FSID:-} ]] && s=(--session-id "$FSID")
  out=$(cd "${FWD:-$FW}" && OXY_FLOW=on timeout 120 "$OXY_NODE" "$OXY_PI_CLI" "${s[@]}" -p "$1" < /dev/null 2>&1) || true
  REQ="$REQLOG"
  printf '\n\033[1m[%s]\033[0m %s\n' "${1%% *}" "$(head -c 160 <<< "$out" | tr '\n' ' ')"
}
FSID=flowa frun "scenario:flow-commit add the f file"
chk "flow: 도구 flow_note · flow_plan · flow_show 등록" '[[ $(first "[.body.tools[].function.name] | map(select(startswith(\"flow_\"))) | sort | join(\",\")") == "flow_note,flow_plan,flow_show" ]]'
chk "flow: 커밋 → 노드 n1 + 결정 + 커밋 파일"       '[[ $(jq -r ".nodes[0] | \"\(.id) \(.title) \(.decisions[0].text) \(.files|join(\",\"))\"" "$FW/.oxy/flow/flow.json") == "n1 feat: add f Store sessions in SQLite f.txt" ]]'
chk "flow: 커밋 결과에 기록 안내"                 '[[ $(tail -1 "$REQ" | jq -r "[.body.messages[] | select(.role==\"tool\") | .content | tostring] | join(\" \")") == *"Recorded step n1"* ]]'
chk "flow: .oxy 는 사용자 git 에 안 잡힘"          '[[ -z "$(cd "$FW" && git status --porcelain)" ]]'
FSID=flowb frun "scenario:env another task"
chk "flow: 새 세션은 빈 기록으로 시작 (이전 작업은 보관, 첫 요청에 넣지 않음)" '[[ $(first "$CONV") != *"Store sessions in SQLite"* && $(jq -r ".goal + \" \" + (.nodes|length|tostring)" "$FW/.oxy/flow/flow.json") == "scenario:env another task 0" && $(cat "$FW"/.oxy/flow/archive/*.json | grep -c "scenario:flow-commit add the f file") -ge 1 ]]'
FSID=flowa frun "scenario:flow-plan add g with a plan"
chk "flow: 이전 세션을 다시 열면 그 작업 기록을 되살려 첫 요청에 넣음" '[[ $(first "$CONV") == *"[oxy-flow] Task state"*"scenario:flow-commit add the f file"*"Store sessions in SQLite"* && $(cat "$FW"/.oxy/flow/archive/*.json | grep -c "scenario:env another task") -ge 1 ]]'
chk "flow 계획: 항목·할 일 저장, 커밋이 진행 중인 할 일에 연결" '[[ $(jq -r "[.plan[0].id, .plan[0].status, .plan[0].children[0].nodes[0], .plan[0].children[1].status, .plan[1].status] | join(\" \")" "$FW/.oxy/flow/flow.json") == "p1 done n2 done todo" ]]'
chk "flow 계획: 걸린 시간 기록 (시작한 할 일만 시작 · 끝 시각, flow-view-spec §3)" '[[ $(jq -r "[(.plan[0].children[0] | has(\"startedAt\") and has(\"endedAt\")), (.plan[0].children[1] | has(\"startedAt\")), (.plan[0] | has(\"endedAt\"))] | map(tostring) | join(\" \")" "$FW/.oxy/flow/flow.json") == "true false true" ]]'
chk "flow 계획: 도구 결과에 계획과 다음 할 일"     '[[ $(tail -1 "$REQ" | jq -r "[.body.messages[] | select(.role==\"tool\") | .content | tostring] | join(\" \")") == *"Updated p1 [done]."*"p2 [todo] Report"*"Next: p2 Report"* ]]'
chk "flow 계획: 커밋 결과에 연결된 할 일과 done 안내" '[[ $(tail -1 "$REQ" | jq -r "[.body.messages[] | select(.role==\"tool\") | .content | tostring] | join(\" \")") == *"Linked to plan item p1.1 "*"write g"*"If this commit finishes it, call flow_plan(action="* ]]'
chk "flow 계획: FLOW.md 에 계획"                 '[[ $(cat "$FW/.oxy/flow/FLOW.md") == *"## 계획"*"✓ p1 Add g file"*"· p2 Report"* ]]'
# 계획이 있는 세션을 다시 열면 첫 요청에 계획과 다음 할 일이 들어간다. 작업 상태는 세션마다 한 번만 넣으므로(flowa 는 이미 넣었다)
# 별도 작업 폴더에서 새 세션 flowc 에 계획을 만들고, 다른 세션 flowd 로 바꿨다가 flowc 를 다시 연다
FW2="$TMP/flowwork2"; mkdir -p "$FW2"; (cd "$FW2" && git init -q)
FWD="$FW2" FSID=flowc frun "scenario:flow-plan add g with a plan"
FWD="$FW2" FSID=flowd frun "scenario:env switch to another task"
FWD="$FW2" FSID=flowc frun "scenario:env plan check"
chk "flow 계획: 다시 연 세션의 첫 요청에 계획과 다음 할 일" '[[ $(first "$CONV") == *"Next: p2 Report"*"Plan (update it with flow_plan):"*"- p1 [done] Add g file"*"(2/2 sub-tasks done)"*"- p2 [todo] Report"* ]]'
# 되돌리기 (docs/flow-rollback-spec.md): 같은 응답에서 파일 쓰기와 Task done 을 부르면(병렬 실행) 스냅숏은 쓰기 뒤여야 한다
FW3="$TMP/flowwork3"; mkdir -p "$FW3"; (cd "$FW3" && git init -q)
FWD="$FW3" FSID=flowr frun "scenario:flow-rollback-par two tasks"
shadow_has() { local gd; gd=$(ls -d "$FW3"/.oxy/flow/shadow/*/ | head -1); git --git-dir="$gd" ls-tree -r --name-only "$1" 2>/dev/null | tr '\n' ' '; }
p1snap=$(jq -r '.plan[0].snaps | to_entries[0].value' "$FW3/.oxy/flow/flow.json"); p2snap=$(jq -r '.plan[1].snaps | to_entries[0].value' "$FW3/.oxy/flow/flow.json")
chk "되돌리기: Task 끝 스냅숏이 같은 응답의 앞선 쓰기를 담음 (병렬 실행)" '[[ "$(shadow_has "$p1snap")" == *"a.txt"* && "$(shadow_has "$p1snap")" != *"b.txt"* && "$(shadow_has "$p2snap")" == *"b.txt"* ]]'
chk "되돌리기: 그림자 저장소는 사용자 git 에 안 잡힘" '[[ -z "$(cd "$FW3" && git status --porcelain | grep -v "a.txt\|b.txt")" ]]'
rbcli() { "$OXY_NODE" --experimental-strip-types --no-warnings "$(winpath "$OXY_HOME/tests/flow-rollback-cli.mjs")" "$(winpath "$FW3")" "$@"; }
rb=$(rbcli rollback p1 2>&1) || true; printf '\n\033[1m[rollback p1]\033[0m %s\n' "$rb"
chk "되돌리기: p1 까지 → a.txt 남고 b.txt 지움 (pi 가 만든 기록 · 엔진)" '[[ "$(cat "$FW3/a.txt")" == a1 && ! -e "$FW3/b.txt" ]]'
rb=$(rbcli undo 2>&1) || true; printf '\n\033[1m[undo]\033[0m %s\n' "$rb"
chk "되돌리기 취소: b.txt 돌아옴" '[[ "$(cat "$FW3/b.txt")" == b1 && "$(jq -r ".rollbacks[0].undone != null" "$FW3/.oxy/flow/flow.json")" == true ]]'
cp "$TMP/agent/settings.json" "$TMP/settings.bak"
jq '.compaction.keepRecentTokens = 50' "$TMP/settings.bak" > "$TMP/agent/settings.json"   # 작은 대화로도 compaction 이 일어나게
FSID=flowa frun "scenario:flow-big refactor the parser"
chk "flow: 작업 도중 compaction → LLM 요약 요청 없음" '[[ "$out" == *after-compaction* && $(grep -c "context summarization" "$REQ") -eq 0 ]]'
chk "flow: compaction 요약 = 작업 상태 + 최근 요청"  '[[ $(tail -1 "$REQ" | jq -r "$CONV") == *"[oxy-flow] Task state"*"Latest user request: scenario:flow-big"* ]]'
# compaction 직후(사용률을 모를 때) 보낸 메시지 → 새 세션 (docs/flow-spec.md §1-6, keepRecentTokens 50 인 동안)
: > "$REQLOG"
FWC="$TMP/flowwork4"; mkdir -p "$FWC"; (cd "$FWC" && git init -q)
rc=$(cd "$FWC" && OXY_FLOW=on timeout 150 "$OXY_NODE" "$(winpath "$OXY_HOME/tests/rpc-compact.mjs")" "$OXY_PI_CLI" "$(winpath "$FWC")" "$(winpath "$REQLOG")" 2>/dev/null | tail -1) || true
printf '\n\033[1m[rpc-compact]\033[0m %s\n' "$rc"
chk "flow: compaction 직후 메시지 → 새 세션 + 작업 상태 + 마지막 답" '[[ "$rc" == *"\"compacted\":true"* && "$rc" == *"\"newSession\":true"* && "$rc" == *"\"stateInjected\":true"* && "$rc" == *"\"lastReplyCarried\":true"* ]]'
cp "$TMP/settings.bak" "$TMP/agent/settings.json"
: > "$REQLOG"
rf=$(cd "$FW" && OXY_FLOW=on timeout 120 "$OXY_NODE" "$(winpath "$OXY_HOME/tests/rpc-flow.mjs")" "$OXY_PI_CLI" "$(winpath "$FW")" "$(winpath "$REQLOG")" 2>"$TMP/rpc-flow.err" | tail -1) || true; [[ -s "$TMP/rpc-flow.err" ]] && grep "injected tail" "$TMP/rpc-flow.err" || true
printf '\n\033[1m[rpc-flow]\033[0m %s\n' "$rf"
# -p(1회 실행)에서는 세션 넘기기를 하지 않고 그 메시지를 처리한다 (예전: 실행이 먼저 끝나 /oxy-rollover 가 끝난 세션을 건드려 오류, 메시지 유실)
: > "$REQLOG"
(cd "$FW" && OXY_FLOW=on timeout 120 "$OXY_NODE" "$OXY_PI_CLI" -p "scenario:flow-half fill" < /dev/null > /dev/null 2>&1) || true
pc=$(cd "$FW" && OXY_FLOW=on timeout 120 "$OXY_NODE" "$OXY_PI_CLI" -p -c "after half" < /dev/null 2>&1) || true
printf '\n\033[1m[-p -c 50%% 이상]\033[0m %s\n' "$(head -c 160 <<< "$pc" | tr '\n' ' ')"
chk "flow: -p 에서는 세션 넘기기 없이 그 메시지를 처리 (오류 없음)" '[[ "$pc" == *"MOCK-DONE"* && "$pc" != *"stale"* && "$pc" != *"Error"* && $(nreq) -ge 2 ]]'
chk "flow: 컨텍스트가 찬 뒤 새 메시지 → 새 세션 + 작업 상태" '[[ "$rf" == *"\"newSession\":true"* && "$rf" == *"\"stateInjected\":true"* ]]'
chk "flow: 세션 넘기기 → 앞 세션의 마지막 답이 새 세션에 (선택지 대답)" '[[ "$rf" == *"\"lastReplyCarried\":true"* ]]'

system_prompt_section

run repeat
chk "loop-guard: 같은 호출 3번째 차단"            '[[ "$out" == *"oxy-loop-guard"* && "$out" == *"2 times"* ]]'

printf '\n'
cp "$REQLOG" "$OXY_HOME/.cache/last-e2e-requests.jsonl" 2>/dev/null || true
(( F == 0 )) && log "E2E 통과" || die "E2E 실패 $F 건"
