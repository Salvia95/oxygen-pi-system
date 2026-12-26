#!/usr/bin/env bash
# 설치 TUI 회귀 테스트 (줄 입력 모드 + sandbox). 레지스트리·바탕화면·AppData 는 건드리지 않는다.
# 흐름: 신규 설치(mock vLLM) → 업데이트 → 설정 변경 → 설치된 복사본으로 자기 제거
# 번들(약 1GB)을 두 번 복사하므로 몇 분 걸린다.
source "$(dirname "${BASH_SOURCE[0]}")/../scripts/lib.sh"
NODE="$OXY_HOME/runtime/node/node.exe"
PORT="${1:-18098}"
SB="$(mktemp -d)"; trap 'kill "${MOCK_PID:-}" "${STRICT_PID:-}" 2>/dev/null || true; rm -rf "$SB"' EXIT
I="$SB/LocalAppData/Programs/oxygen-pi"
"$NODE" "$(winpath "$OXY_HOME/tests/mock-vllm.mjs")" "$PORT" "$(winpath "$SB/req.jsonl")" >/dev/null & MOCK_PID=$!
# mock 이 직접 떴는지 확인한다: 포트를 이미 다른 서버가 쓰면 mock 은 바로 종료하는데, 응답만 보면 그 서버를 mock 으로 착각한다
wait_mock() { # <pid> <port>
  local _
  for _ in $(seq 50); do curl -fs "http://127.0.0.1:$2/v1/models" >/dev/null 2>&1 && break; sleep 0.1; done
  sleep 0.2
  if ! kill -0 "$1" 2>/dev/null || ! curl -fs "http://127.0.0.1:$2/v1/models" >/dev/null 2>&1; then
    echo "mock vLLM 을 127.0.0.1:$2 에 띄우지 못함 (포트 사용 중?)" >&2; exit 1
  fi
}
wait_mock "$MOCK_PID" "$PORT"

F=0
# LLM 연결은 agent/llm.json (jq.exe 는 CRLF 로 출력하므로 \r 제거), 키는 agent/secrets.json 의 llm/<연결 id> (DPAPI)
lj() { jq -r "$1" "$I/agent/llm.json" 2>/dev/null | tr -d '\r'; }
sj() { jq -r "\"$1\"" "$I/agent/settings.json" 2>/dev/null | tr -d '\r'; }
has_key() { [[ "$(jq -r --arg k "llm/$1" 'has($k)' "$I/agent/secrets.json" 2>/dev/null | tr -d '\r')" == true ]]; }
chk() { if eval "$2"; then printf '  \033[32mPASS\033[0m %s\n' "$1"; else printf '  \033[31mFAIL\033[0m %s\n' "$1"; F=$((F+1)); fi; }
run() { # <설명> <installer node> <답...>
  local label="$1" node="$2"; shift 2
  log "$label"
  printf '%s\n' "$@" | timeout 900 "$node" "$(winpath "${INSTALLER:-$OXY_HOME/installer/install.mjs}")" ${RUN_ARGS:-} --sandbox "$(winpath "$SB")" > "$SB/out.txt" 2>&1
  RC=$?
}

# 브라우저 선택지 수는 PC 마다 다름 (Edge/Chrome 설치 여부) → 마지막 항목('사용 안 함') 번호를 계산
NONE_IDX=$("$NODE" --input-type=module -e "import('$(winpath "$OXY_HOME/installer/components.mjs" | sed 's|^|file:///|')').then(m=>console.log(m.browserChoices(process.argv[1]).length))" "$(winpath "$OXY_HOME")")
[[ -f "$OXY_HOME/runtime/sqlcl/bin/sql" && -f "$OXY_HOME/vendor/browsers/chromium/chrome.exe" ]]   || die "이 테스트는 SQLcl·Chromium 이 받아진 상태가 필요 → bash scripts/fetch-bundle.sh --all --accept-license"
compgen -G "$OXY_HOME/vendor/fonts/d2coding/D2Coding-Ver*.ttf" >/dev/null   || die "이 테스트는 D2Coding 글꼴이 받아진 상태가 필요 → bash scripts/fetch-bundle.sh"
# 번들의 패치 노트가 있으면 업데이트 확인 앞에 보이는 화면이 하나 더 있다 (줄 입력 모드에서는 Enter 한 번)
[[ -f "$OXY_HOME/PATCH_NOTES.md" ]] || die "이 테스트는 저장소 루트의 PATCH_NOTES.md 가 필요 (docs/tui-spec.md §13)"

# 1) 신규 설치: 점검 계속 / 기본 위치 / (긴 경로 경고 시 1 = 이 경로에 설치) / 구성요소: 표시된 대로("" = 반입된 것 전부, SQLcl 포함)
#    / 브라우저: Chromium(2)
#    / LLM: 연결 종류 기본(사내 vLLM) / 연결 이름 site / 서버 주소 / 키 / (모델 목록 · 확장 파라미터 테스트) 결과대로 계속("")
#    / 모델: 1,2 둘 다 / 모델마다 컨텍스트 길이 · 응답 최대 길이 기본 ×2 / 계열 기본 ×2 / 기본 모델 기본(첫 모델)
#      (Coder 계열은 thinking 수준이 off 하나라서 thinking 화면은 나오지 않는다)
#    / GitLab / PATH·바로가기: 등록 전부 · 셸 기본(Git Bash) · 멀티플렉서 2 psmux / 설치 시작 / 상태 점검 실행 / 종료
#    주의: 구성요소 화면에 "1" 을 넣으면 "1번만 선택"이 되어 나머지가 모두 해제된다
long=$([[ ${#I} -gt 100 ]] && echo 1 || true)
run "신규 설치" "$NODE" 1 1 $long "" 2 "" site "http://127.0.0.1:$PORT" mock-key "" "1,2" "" "" "" "" "" "" "" gitlab.example.internal "" "" 2 1 1 ""
chk "설치 종료코드 0"                     '[[ $RC == 0 ]]'
chk "파일 복사 + 설치 표시 (복사를 마치면 partial 표시 없음)" '[[ -f "$I/.oxy-install" && -x "$I/runtime/node/node.exe" ]] && ! grep -q partial "$I/.oxy-install"'
chk "llm.json: 연결 site (사내 vLLM, 주소에 /v1)"   '[[ "$(lj ".connections | map(\"\(.id) \(.kind) \(.baseUrl) \(.maxConcurrent)\") | join(\",\")")" == "site vllm http://127.0.0.1:$PORT/v1 2" ]]'
chk "llm.json: 모델 2개 · 계열 (id 로 추정) · 길이"   '[[ "$(lj ".connections[0].models | map(\"\(.id)/\(.family)/\(.contextWindow)/\(.maxOutput)\") | join(\" \")")" == "qwen3.6-coder-30b/qwen-coder/131072/16384 qwen3.8-27b/qwen-thinking/131072/16384" ]]'
chk "llm.json: 기본 모델 · 작업 수준 세 개 모두 기본 모델"   '[[ "$(lj "[.main] + .levels | map(\"\(.connection)/\(.model)/\(.thinking)\") | unique | join(\",\")")" == "site/qwen3.6-coder-30b/off" && $(lj ".levels | length") == 3 ]]'
chk "API 키: secrets.json 의 llm/site (DPAPI) · oxy.env · llm.json 에 없음"   'has_key site && ! grep -q mock-key "$I/agent/oxy.env" "$I/agent/llm.json" "$I/agent/secrets.json"'
chk "oxy.env 에 LLM 값 없음 (OXY_VLLM_* · OXY_MODEL_*) · GitLab 기록"   '! grep -qE "^(OXY_VLLM_|OXY_MODEL_|OXY_CONTEXT_WINDOW|OXY_DEFAULT_MODEL)" "$I/agent/oxy.env" && grep -q "^GITLAB_HOST=gitlab.example.internal$" "$I/agent/oxy.env"'
chk "settings.json: defaultProvider oxy-site · 기본 모델"   '[[ "$(sj "\(.defaultProvider) \(.defaultModel) \(.defaultThinkingLevel) \(.enabledModels | join(\",\"))")" == "oxy-site qwen3.6-coder-30b off oxy-site/**" ]]'
chk "확인 요약: LLM 연결 · 모델 · 작업 수준 행"   'grep -q "LLM 연결 *사내 vLLM · site · API 키 저장됨" "$SB/out.txt" && grep -q "모델 *qwen3.6-coder-30b 외 1개 · 128K · thinking off" "$SB/out.txt" && grep -q "작업 수준 *세 수준 모두 기본 모델" "$SB/out.txt"'
chk "PATH / WT 프로필 / 바로가기 (sandbox)"  '[[ -f "$SB/user-path.txt" && -f "$SB/LocalAppData/Microsoft/Windows Terminal/Fragments/oxygen-pi/oxygen-pi.json" && -f "$SB/Desktop/Oxygen Pi.lnk.json" ]]'
chk "SQLcl: 번들에서 설치"                 '[[ -f "$I/runtime/sqlcl/bin/sql" ]]'
chk "선택하지 않은 브라우저는 복사 안 함"       '[[ -f "$I/vendor/browsers/chromium/chrome.exe" && ! -d "$I/vendor/browsers/chrome-win64" ]]'
chk "브라우저 선택 기록 (chromium)"           'grep -q "^OXY_BROWSER=chromium$" "$I/agent/oxy.env"'
chk "skill 자동 활성화 (설치된 도구만)"        '[[ -f "$I/agent/skills/sql-querying/SKILL.md" && -f "$I/agent/skills/web-page-automation/SKILL.md" && ! -d "$I/agent/skill-library/../skills/nonexistent" ]]'
chk "verify 통과 (FAIL 0)"               'grep -q "FAIL 0" "$SB/out.txt"'
# ast-grep 은 필수 구성요소 (system-prompt-spec D7): 구성요소 화면에서 고르는 항목이 아니라 늘 설치되고 skill 도 켜진다
chk "ast-grep 필수: 늘 설치 · skill 켜짐 · 구성요소 화면의 기본 도구 잠금 행"   '[[ -f "$I/bin/ast-grep.exe" && -f "$I/agent/skills/structural-code-search/SKILL.md" ]] && grep -q "기본 도구 1개" "$SB/out.txt" && grep -q "필수 6개 확인" "$SB/out.txt"'
# 프롬프트 스냅숏 (system-prompt-spec §3): 설치가 모델이 읽는 글을 놓고 배포본 해시를 기록한다 (바뀐 것이 없으므로 스냅숏은 아직 없음)
PS="$I/installer/prompt-snapshots.mjs"
psnap() { "$NODE" "$(winpath "$PS")" "$@" --root "$(winpath "$I")"; }
chk "프롬프트: 설치가 AGENTS.md · agents/*.md 를 놓고 해시를 기록 (스냅숏 없음)"   '[[ -f "$I/agent/AGENTS.md" && -f "$I/agent/agents/scout.md" && "$(jq -r ".shipped | keys | length" "$I/agent/prompt-snapshots/state.json" | tr -d "\r")" -ge 4 && "$(psnap list)" == "스냅숏이 없습니다" ]]'
# 터미널 글꼴 D2Coding (§12): 등록 항목 작업 앞의 작업 줄, 설치 기록(reg.font), WT 프로필의 font.face
chk "글꼴: 작업 줄 '새로 설치' (PATH 등록보다 앞)"   '[[ -n $(grep -n "✓ 글꼴 설치 (D2Coding)  새로 설치" "$SB/out.txt" | head -1) ]] && [[ $(grep -n "✓ 글꼴 설치 (D2Coding)" "$SB/out.txt" | head -1 | cut -d: -f1) -lt $(grep -n "✓ PATH 등록" "$SB/out.txt" | head -1 | cut -d: -f1) ]]'
chk "글꼴: 설치 기록 font (version · 파일 2개) + sandbox 글꼴 목록"   '[[ "$(jq -r "(.font.version // \"\") + \" \" + (.font.files | length | tostring)" "$SB/AppData/oxygen-pi/install.json" | tr -d "\r")" =~ ^[0-9.]+\ 2$ && "$(jq -r .registered "$SB/fonts.json" | tr -d "\r")" == user ]]'
chk "글꼴: WT 프로필 font.face = D2Coding"   '[[ "$(jq -r ".profiles[0].font.face" "$SB/LocalAppData/Microsoft/Windows Terminal/Fragments/oxygen-pi/oxygen-pi.json" | tr -d "\r")" == D2Coding ]]'
chk "글꼴: 확인 요약 · 완료 화면에는 줄을 더하지 않음 (작업 줄 한 번뿐)"   '[[ $(grep -c "✓ 글꼴 설치 (D2Coding)" "$SB/out.txt") == 1 ]] && ! sed -n "1,/설치하는 중입니다/p" "$SB/out.txt" | grep -q "D2Coding" && ! sed -n "/✓ 설치를 마쳤습니다/,\$p" "$SB/out.txt" | grep -q "D2Coding"'
WTF="$SB/LocalAppData/Microsoft/Windows Terminal/Fragments/oxygen-pi/oxygen-pi.json"
chk "터미널 셸 · 멀티플렉서 기록 (git-bash · psmux) + oxy.cmd 용 OXY_GIT_BASH"  'grep -q "^OXY_TERMINAL_SHELL=git-bash$" "$I/agent/oxy.env" && grep -q "^OXY_MUX=psmux$" "$I/agent/oxy.env" && grep -q "^OXY_GIT_BASH=.*bash.exe" "$I/agent/oxy.env"'
chk "WT 프로필: Git Bash 로 env.sh"           'grep -q "bash.exe.*env.sh" "$WTF"'
chk "WT 프로필: Oxygen 색 구성"               '[[ $(jq -r ".profiles[0].colorScheme + \" \" + .schemes[0].background" "$WTF") == "Oxygen #141A17" ]]'
chk "확인 요약 · 완료 화면에 멀티플렉서"         'grep -q "터미널.*Git Bash · 멀티플렉서 psmux" "$SB/out.txt" && grep -q "oxy --no-mux" "$SB/out.txt"'
# oxy 런처: OXY_MUX=psmux 여도 비대화형(파이프)·--no-mux 는 세션 없이 바로 실행
ver=$(cd "$SB" && env -u TMUX bash "$I/oxy" --version </dev/null 2>&1 | tail -1)
chk "oxy: 비대화형이면 psmux 세션 없이 바로 실행 ($ver)"   '[[ "$ver" =~ ^[0-9]+\.[0-9]+ ]]'
ver2=$(cd "$SB" && env -u TMUX bash "$I/oxy" --no-mux --version </dev/null 2>&1 | tail -1)
chk "oxy --no-mux: 바로 실행 ($ver2)"            '[[ "$ver2" == "$ver" ]]'

# 2) 업데이트: 설치 관리 메뉴 3 업데이트 / 패치 노트 계속 / 1 업데이트 시작 (덮어쓰기 확인) / 2 상태 점검 건너뛰기 / 종료
#    (번들에 새로 들어온 구성요소가 없으므로 구성요소 화면은 나오지 않는다)
echo "OXY_CUSTOM_KEEP=1" >> "$I/agent/oxy.env"
#    등록해 둔 WT 프로필 · 바로가기가 낡은 내용이면 업데이트가 이 번들의 내용으로 다시 쓴다 (colorScheme 을 지우고 바로가기를 비워 둔다)
SHORTCUT="$SB/Desktop/Oxygen Pi.lnk.json"
jq 'del(.profiles[0].colorScheme) | del(.schemes)' "$WTF" > "$SB/wt.stale" && cp "$SB/wt.stale" "$WTF"
echo '{}' > "$SHORTCUT"
#    예전 pi 가 남긴 패키지 폴더(새 번들에는 없음)를 심어 둔다: 업데이트는 vendor/pi 를 지우고 새로 복사한다 (upgrade-check-spec §8.4)
mkdir -p "$I/vendor/pi/node_modules/oxy-stale-test" && echo '{"name":"oxy-stale-test","version":"0.0.1"}' > "$I/vendor/pi/node_modules/oxy-stale-test/package.json"
#    예전에 ast-grep 을 고르지 않은 설치 (파일 · skill 없음) 도 새 번들로 업데이트하면 ast-grep 이 들어가고 skill 이 켜진다 (필수가 된 구성요소)
rm -f "$I/bin/ast-grep.exe" && rm -rf "$I/agent/skills/structural-code-search"
#    프롬프트 파일: scout.md 는 사용자가 고침, worker.md 는 예전 배포본 그대로(새 번들의 것과 다름), OXY_NETWORK=open 을 손으로 적음
echo "# MY EDIT" >> "$I/agent/agents/scout.md"
echo "old worker" > "$I/agent/agents/worker.md"
"$NODE" --input-type=module -e "const m=await import(process.argv[1]); const fs=await import('node:fs'); const p=process.argv[2]; const st=JSON.parse(fs.readFileSync(p,'utf8')); st.shipped['agents/worker.md']=m.hashOf('agents/worker.md','old worker\n'); fs.writeFileSync(p, JSON.stringify(st));" \
  "$(winpath "$PS" | sed 's|^|file:///|')" "$(winpath "$I/agent/prompt-snapshots/state.json")"
echo "OXY_NETWORK=open" >> "$I/agent/oxy.env"
run "업데이트" "$NODE" 3 "" 1 2 ""
S1=$(psnap list --json | jq -r '.[0].id' | tr -d '\r')
chk "프롬프트: 고친 scout.md 는 업데이트 뒤에도 그대로, 배포한 그대로인 worker.md 는 새 버전으로"   'grep -q "^# MY EDIT$" "$I/agent/agents/scout.md" && cmp -s "$I/agent/agents/worker.md" "$OXY_HOME/agent/agents/worker.md"'
chk "프롬프트: 스냅숏에 바뀌기 전 worker.md · 고친 scout.md · 새 버전(incoming)"   '[[ -n "$S1" ]] && grep -q "old worker" "$I/agent/prompt-snapshots/$S1/agents/worker.md" && grep -q "^# MY EDIT$" "$I/agent/prompt-snapshots/$S1/agents/scout.md" && ! grep -q "MY EDIT" "$I/agent/prompt-snapshots/$S1/incoming/agents/scout.md"'
chk "프롬프트: OXY_NETWORK=open 이면 업데이트 뒤 AGENTS.md 의 네트워크 줄이 따라가고, 파일은 여전히 배포한 그대로"   'grep -q "Internet access is available" "$I/agent/AGENTS.md" && ! grep -q "No internet access" "$I/agent/AGENTS.md" && [[ "$(jq -r ".files[\"AGENTS.md\"].action" "$I/agent/prompt-snapshots/$S1/snapshot.json" | tr -d "\r")" == current ]]'
chk "업데이트: 고르지 않았던 ast-grep (필수) 이 설치되고 skill 이 켜짐 · 새 구성요소 화면 없음"   '[[ -f "$I/bin/ast-grep.exe" && -f "$I/agent/skills/structural-code-search/SKILL.md" ]] && ! grep -q "새로 추가된 구성요소" "$SB/out.txt"'
chk "업데이트: vendor/pi 를 바꿔 넣음 (예전 패키지 폴더 없음 · pi 실행)"   '[[ ! -e "$I/vendor/pi/node_modules/oxy-stale-test" ]] && [[ "$(cd "$SB" && env -u TMUX bash "$I/oxy" --no-mux --version </dev/null 2>&1 | tail -1)" == "$ver" ]]'
chk "업데이트: WT 프로필 다시 씀 (colorScheme 복원 · 셸 유지)"   '[[ $(jq -r ".profiles[0].colorScheme + \" \" + .schemes[0].background" "$WTF") == "Oxygen #141A17" ]] && grep -q "bash.exe.*env.sh" "$WTF"'
chk "업데이트: 바탕화면 바로가기 다시 씀"            '[[ -n $(jq -r ".target // empty" "$SHORTCUT") ]]'
chk "업데이트: 작업 줄 (WT 프로필 갱신 · 바로가기 갱신)"   'grep -q "Windows Terminal 프로필 갱신" "$SB/out.txt" && grep -q "바탕화면 바로가기 갱신" "$SB/out.txt"'
chk "업데이트: 글꼴 작업 줄 (설정 파일 다시 생성 뒤 · 프로필 갱신 앞, 같은 버전이면 이미 있음) + 기록 유지"   '[[ -n $(grep "✓ 글꼴 설치 (D2Coding)  이미 있음" "$SB/out.txt") ]] && a=$(grep -n "✓ 설정 파일 다시 생성" "$SB/out.txt" | head -1 | cut -d: -f1) && f=$(grep -n "✓ 글꼴 설치 (D2Coding)" "$SB/out.txt" | head -1 | cut -d: -f1) && p=$(grep -n "✓ Windows Terminal 프로필 갱신" "$SB/out.txt" | head -1 | cut -d: -f1) && (( a < f && f < p )) && [[ "$(jq -r ".font.files | length" "$SB/AppData/oxygen-pi/install.json" | tr -d "\r")" == 2 ]]'
chk "업데이트 후 사용자 설정 유지"            'grep -q "^OXY_CUSTOM_KEEP=1$" "$I/agent/oxy.env" && grep -q "^OXY_MUX=psmux$" "$I/agent/oxy.env" && grep -q "^OXY_TERMINAL_SHELL=git-bash$" "$I/agent/oxy.env"'
chk "업데이트 후 LLM 연결 · 키 유지"           '[[ $(lj ".connections[0].models | length") == 2 ]] && has_key site'
# 패치 노트 (§13): 확인 앞에 본 화면으로 보이고, 확인 요약에 버전 문구 · 패치 노트 행, 완료 화면 '다음에 할 일' 에 설치 폴더의 PATCH_NOTES.md
chk "업데이트: 패치 노트 화면이 확인 앞에 나옴 (제목 · 계속)"   'a=$(grep -n "패치 노트$" "$SB/out.txt" | head -1 | cut -d: -f1) && c=$(grep -n "업데이트할까요" "$SB/out.txt" | head -1 | cut -d: -f1) && [[ -n $a && -n $c ]] && (( a < c )) && grep -q "Enter 계속" "$SB/out.txt"'
chk "업데이트: 확인 요약 (같은 버전 문구 · 패치 노트 행 · 새 번들 행 없음)"   'grep -qE "버전 +v[0-9.]+에서 v[0-9.]+으로 · 같은 버전으로 다시 설치합니다" "$SB/out.txt" && grep -qE "패치 노트 +v[0-9.]+ \([0-9]+개 항목\)" "$SB/out.txt" && ! grep -qE "^ +새 번들  +" "$SB/out.txt"'
chk "업데이트: 설치 폴더에 PATCH_NOTES.md · 완료 화면에 패치 노트 행"   '[[ -f "$I/PATCH_NOTES.md" ]] && grep -qE "^ +패치 노트 +.*PATCH_NOTES\.md$" "$SB/out.txt"'

# 2-1) 설치 폴더에서 넘어온 새 번들 (`install.cmd --update`, §13): 메뉴 · 패치 노트 · 확인 없이 바로 업데이트 흐름
#      입력: 2 상태 점검 건너뛰기 / 종료 (이 번들 = 저장소, 설치 폴더와 다르다)
#      기록(state.json)이 없는 예전 설치: 고친 scout.md 는 한 번만 스냅숏에 남기고 새 버전으로 바뀐다. 그 스냅숏으로 되돌리면 고친 파일이 돌아온다
rm -f "$I/agent/prompt-snapshots/state.json"
RUN_ARGS="--update" run "업데이트 (--update 로 시작)" "$NODE" 2 ""
S2=$(psnap list --json | jq -r '.[0].id' | tr -d '\r')
chk "프롬프트: 기록 없는 예전 설치는 한 번 스냅숏을 남기고 새 버전으로 (고친 파일은 스냅숏에)"   '[[ "$S2" != "$S1" ]] && ! grep -q "MY EDIT" "$I/agent/agents/scout.md" && grep -q "^# MY EDIT$" "$I/agent/prompt-snapshots/$S2/agents/scout.md" && [[ -f "$I/agent/prompt-snapshots/state.json" ]]'
psnap restore "$S2" --yes > "$SB/restore.txt" 2>&1
chk "프롬프트: restore 로 고친 scout.md 가 돌아오고, 되돌리기 전 상태도 스냅숏에 남음"   'grep -q "^# MY EDIT$" "$I/agent/agents/scout.md" && [[ "$(psnap list --json | jq -r "length" | tr -d "\r")" -ge 3 ]] && grep -q "되돌렸습니다" "$SB/restore.txt"'
chk "--update: 메뉴 · 패치 노트 · 확인 없이 업데이트 진행"   '[[ $RC == 0 ]] && ! grep -q "어떤 작업을 할까요" "$SB/out.txt" && ! grep -q "업데이트할까요" "$SB/out.txt" && ! grep -qE "v[0-9.]+ 패치 노트$" "$SB/out.txt" && grep -q "업데이트하는 중입니다" "$SB/out.txt" && grep -q "✓ 파일 복사" "$SB/out.txt" && grep -q "✓ 업데이트를 마쳤습니다" "$SB/out.txt"'
chk "--update: 완료 화면에 패치 노트 행"   'grep -qE "^ +패치 노트 +.*PATCH_NOTES\.md$" "$SB/out.txt"'

# 3) 설정 변경 (설치 관리 메뉴 1 다시 설정): / SQLcl 유지 / 브라우저 '사용 안 함'
#    / LLM: 종류 · 이름 · 주소 그대로 / 저장된 키 유지 / 결과대로 계속 / 모델 1 하나만 / 컨텍스트 · 응답 최대 길이 · 계열 그대로 / GitLab 유지
#    / 등록 1,2 · 셸 2 명령 프롬프트 · 멀티플렉서 1 사용 안 함 / 적용 / verify 아니요 / 종료
run "설정 변경" "$NODE" 1 1 "$NONE_IDX" "" "" "" "" "" 1 "" "" "" "" "1,2" 2 1 1 2 ""
chk "브라우저 '사용 안 함' 기록"              'grep -q "^OXY_BROWSER=none$" "$I/agent/oxy.env"'
chk "브라우저 없음 → web-page-automation skill 꺼짐" '[[ ! -d "$I/agent/skills/web-page-automation" && -d "$I/agent/skills/web-page-reading" ]]'
chk "SQLcl 유지"                          '[[ -f "$I/runtime/sqlcl/bin/sql" ]]'
chk "모델 하나만 선택 → llm.json 모델 1개 · 키 유지"   '[[ "$(lj ".connections[0].models | map(.id) | join(\",\")")" == qwen3.6-coder-30b ]] && has_key site'
chk "다시 설정: 저장된 키 유지 화면 · 요약에 (변경됨)"    'grep -q "저장된 API 키를 유지할까요?" "$SB/out.txt" && grep -q "qwen3.6-coder-30b · 128K · thinking off (변경됨)" "$SB/out.txt"'
chk "다시 설정: 글꼴 작업 줄 (이미 있음, 기록 유지)"   '[[ -n $(grep "✓ 글꼴 설치 (D2Coding)  이미 있음" "$SB/out.txt") ]] && [[ "$(jq -r ".font.files | length" "$SB/AppData/oxygen-pi/install.json" | tr -d "\r")" == 2 ]]'
chk "바로가기만 해제"                    '[[ ! -f "$SB/Desktop/Oxygen Pi.lnk.json" && -f "$SB/user-path.txt" ]]'
chk "셸 변경: WT 프로필이 cmd.exe /k 로, OXY_MUX=none"  'grep -q "cmd.exe.*/k.*OXY_HOME=" "$WTF" && ! grep -q "env.sh" "$WTF" && grep -q "^OXY_TERMINAL_SHELL=cmd$" "$I/agent/oxy.env" && grep -q "^OXY_MUX=none$" "$I/agent/oxy.env"'
#    바로가기를 해제한 뒤의 업데이트: 등록하지 않은 바로가기는 새로 만들지 않고, 프로필은 기록된 셸(cmd)로 다시 쓴다
jq 'del(.profiles[0].colorScheme)' "$WTF" > "$SB/wt.stale" && cp "$SB/wt.stale" "$WTF"
run "업데이트 (바로가기 없음)" "$NODE" 3 "" 1 2 ""
chk "업데이트: 등록하지 않은 바로가기는 만들지 않음"   '[[ ! -f "$SB/Desktop/Oxygen Pi.lnk.json" ]] && ! grep -q "바탕화면 바로가기 갱신" "$SB/out.txt"'
chk "업데이트: WT 프로필 다시 씀 (기록된 셸 cmd)"      '[[ $(jq -r ".profiles[0].colorScheme" "$WTF") == "Oxygen" ]] && grep -q "cmd.exe.*/k.*OXY_HOME=" "$WTF" && grep -q "Windows Terminal 프로필 갱신" "$SB/out.txt"'
#    글꼴이 이미 시스템에 있는 PC (<sandbox>/fonts.json = system, 우리가 깐 기록 없음): 이미 있음 · 기록은 남기지 않는다 (제거 때 지울 것도 없다)
INST_JSON="$SB/AppData/oxygen-pi/install.json"
cp "$INST_JSON" "$SB/install.json.keep"; cp "$SB/fonts.json" "$SB/fonts.json.keep"
jq 'del(.font)' "$SB/install.json.keep" > "$INST_JSON"; echo '{"registered":"system"}' > "$SB/fonts.json"
run "업데이트 (글꼴이 이미 시스템에 있음)" "$NODE" 3 "" 1 2 ""
chk "업데이트: 시스템 글꼴 → 이미 있음 · 설치 기록에 font 없음"   'grep -q "✓ 글꼴 설치 (D2Coding)  이미 있음" "$SB/out.txt" && [[ "$(jq -r "has(\"font\") and .font != null" "$INST_JSON" | tr -d "\r")" == false ]]'
cp "$SB/install.json.keep" "$INST_JSON"; cp "$SB/fonts.json.keep" "$SB/fonts.json"

# 3-1) 설치된 복사본의 Tweak TUI: SQLite 연결 추가 (usql + dbhub) → 설치 위치 기준 파일 생성
"$I/bin/usql.exe" "sqlite:$(winpath "$SB/t.db")" -c "create table t(a int); insert into t values (5),(6);" >/dev/null 2>&1
# Tweak 허브 (번호는 구성요소 유무와 상관없이 고정. 쓸 수 없는 항목은 비활성으로 남는다):
#   1 LLM 연결 · 2 DB 연결 · 3 GitLab 연결 · 4 브라우저 · 5 확장 기능 · 6 스킬 · 7 실행 제한 · 8 PATH·바로가기 · 9 상태 점검 · 10 종료
#   LLM 연결 하위: 연결 1..n · + 새 연결 추가… · 기본 모델 · 작업 수준 · ← 이전   (연결 하나면 1 site · 2 추가 · 3 기본 모델 · 4 작업 수준 · 5 이전)
#     연결 하나를 선택하면: 1 편집… · 2 연결 테스트 · 3 삭제… · 4 ← 이전
#   DB 연결 하위: 연결 1..n · + 새 연결 추가… · SQLcl · ← 이전   (연결 0개면 1 추가 · 2 SQLcl · 3 이전)
#   실행 제한 하위: 1 명령 출력 최대 길이 · 2 명령 실행 시간 제한 … 7 subagent 실행 시간 제한 · 8 작업 기록 보관 개수 · 9 ← 이전
# 3-1 입력: DB 연결 / 1 추가 / 6 SQLite / 이름 / 파일 / 1 읽기 전용 / "" usql+dbhub / 1 연결 테스트 / "" 저장 결과 확인 / 4 ← 이전 / 10 종료
INSTALLER="$I/installer/tweak.mjs" run "Tweak: DB 연결 추가" "$I/runtime/node/node.exe" 2 1 6 tdb "$(winpath "$SB/t.db")" 1 "" 1 "" 4 10
chk "Tweak 종료코드 0"                         '[[ $RC == 0 ]]'
chk "연결 테스트 성공"                            'grep -q "tdb 접속  성공" "$SB/out.txt"'
chk "usql.yaml / dbhub.toml / mcp.json 생성"     '[[ -f "$I/agent/usql.yaml" && -f "$I/agent/dbhub.toml" && -f "$I/agent/mcp.json" ]]'
chk "mcp.json 이 설치 위치의 dbhub 를 가리킴"     'grep -qF "$(winpath "$I")/vendor/dbhub" "$I/agent/mcp.json"'
chk "설치된 usql 래퍼로 이름 붙은 연결 조회"        '[[ "$(bash "$I/wrappers/usql" tdb -w -q --csv -c "select count(*) as n from t" | tail -1)" == 2 ]]'

# 3-2) Tweak: 항목 하나씩 (순서 무관) — GitLab 연결만 변경 → 실행 제한 값 하나만 변경 → 종료. 나머지 설정은 그대로여야 한다
#      저장하면 Enter 를 기다리지 않고 허브(하위 메뉴)의 메시지 줄에 결과를 보인다
#      입력: 3 GitLab 연결 / 호스트 / 7 실행 제한 / 1 명령 출력 최대 길이 / 9000 / 8 작업 기록 보관 개수 / 200(범위 밖) · 20 / 2 명령 실행 시간 제한 / 900(범위 밖) · 300 / 9 ← 이전 / 10 종료
before_llm=$(cat "$I/agent/llm.json")
INSTALLER="$I/installer/tweak.mjs" run "Tweak: 항목별 조정" "$I/runtime/node/node.exe" 3 gitlab2.example.internal 7 1 9000 8 200 20 2 900 300 9 10
chk "Tweak 항목별: 종료코드 0"                   '[[ $RC == 0 ]]'
chk "Tweak 항목별: GitLab 호스트만 변경"           'grep -q "^GITLAB_HOST=gitlab2.example.internal$" "$I/agent/oxy.env" && [[ "$(cat "$I/agent/llm.json")" == "$before_llm" ]]'
chk "Tweak 항목별: 한도 값 하나만 저장"            'grep -q "^OXY_TOOL_OUTPUT_MAX_CHARS=9000$" "$I/agent/oxy.env" && ! grep -q "^OXY_READ_MAX_CHARS=" "$I/agent/oxy.env"'
chk "Tweak 항목별: 작업 기록 보관 개수 (100 넘으면 거절)" 'grep -q "^OXY_FLOW_KEEP=20$" "$I/agent/oxy.env" && grep -q "1 이상 100 이하의 정수를 입력하세요" "$SB/out.txt"'
chk "Tweak 항목별: 명령 실행 시간 제한만 저장 (OXY_BASH_TIMEOUT=300, 상한 변수는 쓰지 않음)" 'grep -q "^OXY_BASH_TIMEOUT=300$" "$I/agent/oxy.env" && ! grep -q "^OXY_BASH_TIMEOUT_MAX=" "$I/agent/oxy.env"'
chk "Tweak 항목별: 명령 실행 시간 제한 (600 넘으면 거절)" 'grep -q "1 이상 600 이하의 정수를 입력하세요" "$SB/out.txt"'
chk "Tweak 항목별: 단계 흐름 없이 바로 저장"        '! grep -q "설정을 적용하는 중입니다" "$SB/out.txt" && grep -q "GitLab 연결 저장 중입니다" "$SB/out.txt"'

# 3-2-1) Tweak: PATH·바로가기 하위 메뉴 (1 등록 항목 · 2 터미널 셸 · 3 멀티플렉서 · 4 ← 이전)
#      입력: 8 PATH·바로가기 / 3 멀티플렉서 / 2 psmux / 2 터미널 셸 / 3 PowerShell / 4 ← 이전 / 10 종료
INSTALLER="$I/installer/tweak.mjs" run "Tweak: 터미널 셸 · 멀티플렉서" "$I/runtime/node/node.exe" 8 3 2 2 3 4 10
chk "Tweak 셸·멀티플렉서: 종료코드 0"            '[[ $RC == 0 ]]'
chk "Tweak 셸·멀티플렉서: 값 저장 + 결과 줄"       'grep -q "^OXY_MUX=psmux$" "$I/agent/oxy.env" && grep -q "^OXY_TERMINAL_SHELL=powershell$" "$I/agent/oxy.env" && grep -q "멀티플렉서 설정을 저장했습니다" "$SB/out.txt"'
chk "Tweak 셸: WT 프로필을 PowerShell 로 다시 만듦"  'grep -qE "powershell.exe|pwsh.exe" "$WTF" && grep -q "NoExit" "$WTF"'

# 3-3) 확장 파라미터를 거부하는 게이트웨이 (사내에서 받은 400 "property 'repetition_penalty' is unsupported")
#      Tweak 의 LLM 연결 · site · 편집… 이 하나씩 테스트해서 거부된 것만 요청에서 제외한다. 그 설정으로 pi 요청이 통과
#      입력: 1 LLM 연결 / 1 site / 1 편집… / 주소 / 저장된 키 유지("") / 결과대로 계속("") / 모델 1,2
#            / 컨텍스트 · 응답 최대 길이 그대로 ×2 / 계열 그대로 ×2 / 재시도 그대로 / 제외 파라미터 그대로 / 동시 요청 수 3 (저장) / 5 ← 이전 / 10 종료
SPORT=$((PORT + 1))
MOCK_TPM=8000 MOCK_STRICT_PARAMS=repetition_penalty "$NODE" "$(winpath "$OXY_HOME/tests/mock-vllm.mjs")" "$SPORT" "$(winpath "$SB/req2.jsonl")" >/dev/null & STRICT_PID=$!
wait_mock "$STRICT_PID" "$SPORT"
INSTALLER="$I/installer/tweak.mjs" run "Tweak: LLM 연결 편집 (엄격한 게이트웨이)" "$I/runtime/node/node.exe" 1 1 1 "http://127.0.0.1:$SPORT" "" "" "1,2" "" "" "" "" "" "" "" "" 3 5 10
chk "Tweak LLM 편집: 종료코드 0"                     '[[ $RC == 0 ]]'
chk "게이트웨이 판정: 거부된 repetition_penalty 만 제외"   '[[ "$(lj ".connections[0].request.dropParams | join(\",\")")" == repetition_penalty ]] && grep -q "repetition_penalty: 서버에서 지원하지 않아" "$SB/out.txt"'
chk "편집 결과: 주소 · 모델 2개 · 동시 요청 수 3 · 키 유지 · 결과 줄"   '[[ "$(lj ".connections[0] | \"\(.baseUrl) \(.models | length) \(.maxConcurrent)\"")" == "http://127.0.0.1:$SPORT/v1 2 3" ]] && has_key site && grep -q "LLM 연결 설정을 저장했습니다. pi를 다시 시작하면 적용됩니다." "$SB/out.txt"'
pi_out=$(cd "$SB" && PI_CODING_AGENT_DIR="$(winpath "$I/agent")" OXY_FLOW=off timeout 120 "$I/runtime/node/node.exe" \
  "$I/vendor/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js" --no-session -p "scenario:flow-half" < /dev/null 2>&1 | tail -1)
chk "그 설정으로 pi 요청 통과 (400 없음, 키는 secrets.json): $pi_out"        '[[ "$pi_out" == half-full ]]'
chk "pi 요청: repetition_penalty 빠지고 top_k 유지"     'tail -1 "$SB/req2.jsonl" | grep -q "\"top_k\":20" && ! tail -1 "$SB/req2.jsonl" | grep -q repetition_penalty'

# 3-3-1) 새 연결 추가: OpenAI 호환 서비스 (분당 토큰 한도 헤더 → 사용량 제한 맞춤 설정)
#      입력: 1 LLM 연결 / 2 + 새 연결 추가… / 2 OpenAI 호환 서비스 / 이름 기본(openai) / 주소 / 키 / 1 제한에 맞춘 설정 적용
#            / 모델 기본(첫 모델) / 컨텍스트 · 응답 최대 길이 기본 / 계열 기본 (저장) / 6 ← 이전 / 10 종료
INSTALLER="$I/installer/tweak.mjs" run "Tweak: 새 LLM 연결 추가" "$I/runtime/node/node.exe" 1 2 2 "" "http://127.0.0.1:$SPORT" test-key 1 "" "" "" "" 6 10
chk "새 연결: 종료코드 0 · 분당 토큰 한도 감지"         '[[ $RC == 0 ]] && grep -q "분당 8,000 토큰" "$SB/out.txt"'
chk "새 연결: 재시도 4 · 동시 요청 1 · 응답 최대 1000 · 계열 generic"   '[[ "$(lj ".connections[1] | \"\(.id) \(.kind) \(.request.retries) \(.maxConcurrent) \(.models[0].maxOutput) \(.models[0].family)\"")" == "openai openai 4 1 1000 generic" ]]'
chk "새 연결: 키 llm/openai · settings 에 모델 · 재시도"   'has_key openai && [[ "$(sj "\(.enabledModels | join(\",\")) \(.retry.provider.maxRetries)")" == "oxy-site/**,oxy-openai/** 4" ]]'

# 3-3-2) 작업 수준 deep: 모델 → thinking → 이름 → 설명 (화면마다 바로 저장)
#      수준 목록: 1 light · 2 normal · 3 deep · 4 + 수준 추가… · 5 ← 이전. 모델 목록: 1 site/qwen3.6-coder-30b · 2 site/qwen3.8-27b · 3 openai/… · 4 이 수준 삭제…
#      입력: 1 LLM 연결 / 5 작업 수준 (연결이 둘이라 5) / 3 deep / 2 qwen3.8-27b / 2 high / 이름 그대로 / 설명 그대로 / 5 ← 이전 / 6 ← 이전 / 10 종료
INSTALLER="$I/installer/tweak.mjs" run "Tweak: 작업 수준" "$I/runtime/node/node.exe" 1 5 3 2 2 "" "" 5 6 10
chk "작업 수준 deep → site/qwen3.8-27b · thinking high"   '[[ "$(lj ".levels[] | select(.id==\"deep\") | \"\(.connection)/\(.model)/\(.thinking)/\(.label)\"")" == "site/qwen3.8-27b/high/깊은 작업" ]]'

# 3-3-3) 기본 모델을 openai 로 → 쓰고 있는 연결은 삭제할 수 없다 (이유와 할 일) → 기본 모델을 site 로 되돌리고 openai 삭제
#      입력: 1 LLM 연결 / 4 기본 모델 / 3 openai 모델 / 1 site / 3 삭제…(막힘) / 4 ← 이전 / 2 openai / 3 삭제…(막힘) / 4 ← 이전
#            / 4 기본 모델 / 1 site coder / 2 openai / 3 삭제… / 1 openai 연결 삭제 / 5 ← 이전 / 10 종료
INSTALLER="$I/installer/tweak.mjs" run "Tweak: 기본 모델 · 연결 삭제" "$I/runtime/node/node.exe" 1 4 3 1 3 4 2 3 4 4 1 2 3 1 5 10
chk "삭제 막힘: 작업 수준이 쓰는 연결 · 기본 모델이 쓰는 연결"   'grep -q "선택할 수 없습니다: 3번 삭제… (작업 수준 3개가 이 연결을 사용합니다.)" "$SB/out.txt" && grep -q "선택할 수 없습니다: 3번 삭제… (기본 모델이 이 연결을 사용합니다.)" "$SB/out.txt"'
chk "openai 삭제: 연결 · 키 · settings 에서 빠짐, 기본 모델 site"   '[[ "$(lj ".connections | map(.id) | join(\",\")")" == site ]] && ! has_key openai && [[ "$(sj "\(.defaultProvider) \(.defaultModel) \(.enabledModels | join(\",\"))")" == "oxy-site qwen3.6-coder-30b oxy-site/**" ]]'
kill "$STRICT_PID" 2>/dev/null || true

# 3-4) Tweak: 스킬 하나 끄기 (줄 입력 문법 -N = 표시된 상태에서 N 번만 끄기)
#      스킬 목록: 1 find-code · 2 json-querying · 3 project-task-running · 4 http-api-testing · 5 terminal-session-control · …
#      입력: 6 스킬 / -5 terminal-session-control 끄기 / 10 종료
INSTALLER="$I/installer/tweak.mjs" run "Tweak: 스킬 하나 끄기" "$I/runtime/node/node.exe" 6 -5 10
chk "스킬: 종료코드 0"                        '[[ $RC == 0 ]]'
chk "스킬: 끈 것만 OXY_SKILLS_OFF 에 기록"      'grep -q "^OXY_SKILLS_OFF=terminal-session-control$" "$I/agent/oxy.env"'
chk "스킬: 끈 스킬만 agent/skills 에서 빠짐"  '[[ ! -d "$I/agent/skills/terminal-session-control" && -d "$I/agent/skills/find-code" && -d "$I/agent/skills/sql-querying" ]]'
bash "$I/scripts/configure.sh" > "$SB/configure.txt" 2>&1; CRC=$?
chk "configure.sh 를 다시 돌려도 꺼진 채 남음"       '[[ $CRC == 0 && ! -d "$I/agent/skills/terminal-session-control" && -d "$I/agent/skills/find-code" ]]'

# 3-5) 설치 폴더에서 업데이트 (§13): 새 번들(zip · 폴더)을 입력하고 확인한 뒤 새 번들의 설치 화면으로 넘기는 것까지.
#      넘김 스크립트는 OXY_UPDATE_HANDOFF 로 정한 경로에 쓰고, 복사는 새 번들 쪽(위 2-1)에서 한다. 시험용 번들은 설치 파일 세 개와 패치 노트뿐이다.
#      메뉴: 1 다시 설정 · 2 상태 점검 · 3 업데이트 · 4 제거 · 5 종료
UB="$SB/upd/src/oxygen-pi-system"; mkdir -p "$UB/installer" "$SB/Downloads"
echo '@echo off' > "$UB/install.cmd"; echo 9.9.9 > "$UB/VERSION"; : > "$UB/installer/install.mjs"
printf '# v9.9.9 (2026-11-16)\n\n## 새 기능\n\n- 테스트 항목 하나\n- 테스트 항목 둘\n' > "$UB/PATCH_NOTES.md"
TARX="$(cygpath -u "${SYSTEMROOT:-C:/Windows}")/System32/tar.exe"
ZIP="$SB/Downloads/oxygen-pi-20261116.zip"
"$TARX" -a -c -f "$(winpath "$ZIP")" -C "$(winpath "$SB/upd/src")" oxygen-pi-system
(cd "$SB/Downloads" && sha256sum oxygen-pi-20261116.zip > oxygen-pi-20261116.zip.sha256)
HO="$SB/handoff.cmd"
mkdir -p "$SB/tmp/oxygen-pi-update-1"; touch -d "3 days ago" "$SB/tmp/oxygen-pi-update-1"   # 하루 넘은 임시 폴더 (D3: 시작할 때 지운다)
#    (a) zip + .sha256 일치: 3 업데이트 / 새 번들 위치 Enter (처음 값 = Downloads 의 가장 최근 zip) / 패치 노트 계속 / 1 업데이트 시작
rm -f "$HO"
INSTALLER="$I/installer/install.mjs" RUN_ARGS="--update" OXY_UPDATE_HANDOFF="$(winpath "$HO")" run "설치 폴더에서 업데이트 (zip, .sha256 일치)" "$I/runtime/node/node.exe" 3 "" "" 1
chk "zip: 메뉴 · 입력 화면 (처음 값 = Downloads 의 zip) · 종료코드 0 (--update 는 설치 폴더에서 무시)"   '[[ $RC == 0 ]] && grep -q "3) 업데이트 *새 번들 위치 입력" "$SB/out.txt" && grep -q "업데이트할 새 번들의 위치를 입력하세요" "$SB/out.txt" && grep -q "Enter=.*oxygen-pi-20261116.zip 유지" "$SB/out.txt"'
chk "zip: 작업 줄 (무결성 확인 · 번들 압축 풀기) 뒤 패치 노트 · 확인 요약"   'a=$(grep -n "✓ 무결성 확인" "$SB/out.txt" | cut -d: -f1) && b=$(grep -n "✓ 번들 압축 풀기" "$SB/out.txt" | cut -d: -f1) && n=$(grep -n "v9.9.9 패치 노트" "$SB/out.txt" | cut -d: -f1) && q=$(grep -n "업데이트할까요" "$SB/out.txt" | cut -d: -f1) && (( a < b && b < n && n < q )) && grep -q "테스트 항목 하나" "$SB/out.txt" && grep -qE "새 번들 +.*oxygen-pi-20261116\.zip$" "$SB/out.txt" && grep -qE "버전 +v[0-9.]+에서 v9\.9\.9으로$" "$SB/out.txt" && grep -qE "패치 노트 +v9\.9\.9 \(2개 항목\)" "$SB/out.txt"'
chk "zip: 넘김 스크립트 (풀린 번들 폴더의 install.cmd --update) · 안내 한 줄"   'ub=$(ls -d "$SB"/tmp/oxygen-pi-update-*/oxygen-pi-system | head -1) && [[ -f "$HO" ]] && grep -Fq "cd /d \"$(cygpath -w "$ub")\"" "$HO" && grep -q "install.cmd\" --update" "$HO" && grep -q "새 번들의 설치 화면으로 넘어갑니다" "$SB/out.txt"'
chk "zip: 하루 넘은 임시 폴더만 정리 (D3) · 설치 폴더는 그대로"   '[[ ! -d "$SB/tmp/oxygen-pi-update-1" && $(ls -d "$SB"/tmp/oxygen-pi-update-*/ | wc -l) == 1 ]] && ! grep -q "9.9.9" "$I/VERSION"'
#    (b) 폴더 + 넘김 스크립트가 sh: 3 / 폴더 경로 / 패치 노트 계속 / 1
HOS="$SB/handoff.sh"; rm -f "$HOS"
INSTALLER="$I/installer/install.mjs" OXY_UPDATE_HANDOFF="$(winpath "$HOS")" run "설치 폴더에서 업데이트 (폴더)" "$I/runtime/node/node.exe" 3 "$(winpath "$UB")" "" 1
chk "폴더: 종료코드 0 · zip 작업 줄 없음 · 넘김 스크립트(sh)가 그 폴더의 install.sh --update"   '[[ $RC == 0 && -f "$HOS" ]] && ! grep -q "무결성 확인" "$SB/out.txt" && grep -q "cd .*/upd/src/oxygen-pi-system. && exec ./install.sh --update" "$HOS" && grep -q "새 번들의 설치 화면으로 넘어갑니다" "$SB/out.txt"'
#    (c) .sha256 불일치 → 오류를 보이고 입력 화면으로 돌아감 (다시 입력한 폴더로 계속)
cp "$ZIP" "$SB/Downloads/oxygen-pi-20261117.zip"; echo "$(printf '0%.0s' $(seq 64))  oxygen-pi-20261117.zip" > "$SB/Downloads/oxygen-pi-20261117.zip.sha256"
rm -f "$HO"
INSTALLER="$I/installer/install.mjs" OXY_UPDATE_HANDOFF="$(winpath "$HO")" run "설치 폴더에서 업데이트 (.sha256 불일치)" "$I/runtime/node/node.exe" 3 "$(winpath "$SB/Downloads/oxygen-pi-20261117.zip")" "$(winpath "$UB")" "" 1
chk ".sha256 불일치: 오류 줄 · 입력 화면 다시 · 압축 풀기 안 함"   '[[ $RC == 0 ]] && grep -q "× 무결성 확인에 실패했습니다: .sha256 파일의 값과 다릅니다" "$SB/out.txt" && [[ $(grep -c "업데이트할 새 번들의 위치를 입력하세요" "$SB/out.txt") == 2 ]] && ! grep -q "번들 압축 풀기" "$SB/out.txt" && [[ -f "$HO" ]]'
#    (d) .sha256 없음 → 경고 줄(!)을 남기고 계속
rm "$SB/Downloads/oxygen-pi-20261117.zip.sha256" "$ZIP.sha256"; rm -f "$HO"
INSTALLER="$I/installer/install.mjs" OXY_UPDATE_HANDOFF="$(winpath "$HO")" run "설치 폴더에서 업데이트 (.sha256 없음)" "$I/runtime/node/node.exe" 3 "$(winpath "$ZIP")" "" 1
chk ".sha256 없음: 경고 줄 후 압축 풀기 · 넘김"   '[[ $RC == 0 && -f "$HO" ]] && grep -q "! 무결성 확인 *확인을 건너뜁니다: 무결성 파일(.sha256)이 없습니다" "$SB/out.txt" && grep -q "✓ 번들 압축 풀기" "$SB/out.txt"'
#    (e) 잘못된 입력은 그 자리에서 오류 → 이전(<) 으로 메뉴 / 새 번들 폴더가 아닌 폴더 · 설치 폴더 자신 / 취소: 같은 버전 문구, 패치 노트 없는 번들 (화면 없음)
SAME="$SB/upd/same/oxygen-pi-system"; mkdir -p "$SAME/installer"; echo '@echo off' > "$SAME/install.cmd"; cp "$I/VERSION" "$SAME/VERSION"; : > "$SAME/installer/install.mjs"
echo stale > "$HO"   # 앞 설치 화면이 남긴 넘김 스크립트 (install.sh 는 exec 로 넘겨 경로가 같다): 시작할 때 지우므로 취소하면 남지 않아야 한다
INSTALLER="$I/installer/install.mjs" OXY_UPDATE_HANDOFF="$(winpath "$HO")" run "설치 폴더에서 업데이트 (잘못된 위치 · 취소)" "$I/runtime/node/node.exe" 3 "$(winpath "$SB/none.zip")" "$(winpath "$SB/upd/src")" "$(winpath "$I")" "$(winpath "$SAME")" 2 3 "<" 5
chk "입력 오류: 없는 파일 · 번들이 아닌 폴더 · 설치 폴더 자신"   'grep -q "× 폴더 또는 zip 파일을 찾을 수 없습니다" "$SB/out.txt" && grep -q "× 번들 폴더가 아닙니다: install.cmd 가 없습니다" "$SB/out.txt" && grep -q "× 설치 폴더 자신은 새 번들로 쓸 수 없습니다" "$SB/out.txt"'
chk "취소: 같은 버전 문구 · 패치 노트 없으면 화면 없이 확인 · 취소하면 메뉴로 · 넘기지 않음 (남아 있던 넘김 스크립트도 지움)"   '[[ $RC == 0 && ! -f "$HO" ]] && grep -qE "버전 +v[0-9.]+에서 v[0-9.]+으로 · 같은 버전으로 다시 설치합니다" "$SB/out.txt" && ! grep -q "패치 노트" "$SB/out.txt" && [[ $(grep -c "어떤 작업을 할까요" "$SB/out.txt") == 3 ]]'

# 4) 설치된 복사본으로 제거 (실행 중인 node.exe 가 설치 폴더 안 → 종료 후 삭제 예약)
#    설치 관리 메뉴는 항상 5개: 1 다시 설정 · 2 상태 점검 · 3 업데이트(새 번들 위치 입력) · 4 제거 · 5 종료
#    입력: 4 제거 / 1 설치 폴더 삭제하고 등록 해제 (초기값은 2 제거 취소) / 폴더 이름 확인 입력 / 종료
INSTALLER="$I/installer/install.mjs" run "자기 제거" "$I/runtime/node/node.exe" 4 1 oxygen-pi ""
chk "제거 종료코드 0"                      '[[ $RC == 0 ]]'
chk "등록 해제 + 설치 기록 삭제 + 설정 백업"  '[[ ! -f "$SB/user-path.txt" && ! -d "$SB/LocalAppData/Microsoft/Windows Terminal/Fragments/oxygen-pi" && ! -f "$SB/AppData/oxygen-pi/install.json" && -f "$SB/AppData/oxygen-pi/oxy.env.bak" ]]'
chk "제거: 글꼴 제거 작업 줄 (프로필 해제 뒤 · 설치 기록 삭제 앞) + 글꼴 파일 · 목록 지움"   'grep -q "✓ 글꼴 제거 (D2Coding)  지움" "$SB/out.txt" && a=$(grep -n "✓ Windows Terminal 프로필 해제" "$SB/out.txt" | head -1 | cut -d: -f1) && f=$(grep -n "✓ 글꼴 제거 (D2Coding)" "$SB/out.txt" | head -1 | cut -d: -f1) && r=$(grep -n "✓ 설치 기록 삭제" "$SB/out.txt" | head -1 | cut -d: -f1) && (( a < f && f < r )) && [[ ! -f "$SB/fonts.json" && -z "$(ls "$SB"/LocalAppData/Microsoft/Windows/Fonts/ 2>/dev/null)" ]]'
for _ in $(seq 60); do [[ -d "$I" ]] || break; sleep 1; done
chk "설치 폴더 삭제 (예약 삭제 완료)"         '[[ ! -d "$I" ]]'

(( F == 0 )) && log "설치 TUI 테스트 통과" || die "설치 TUI 테스트 실패 $F 건"
