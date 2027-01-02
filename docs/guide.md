# Oxygen Pi System 사용 안내서

[README](../README.md) 의 자세한 판이다. 구성요소 표, 번들링 · 설치 옵션, Tweak 항목, LLM · DB 연결 저장 방식, extension · skill 하나하나의 동작을 적는다.
화면과 기능의 결정 이력은 각 명세(`docs/*-spec.md`)에, 개발 과정은 [dev-process.md](dev-process.md) · [dev-board.md](dev-board.md) 에 있다.

이 저장소는 **하네스(pi 설정·extension·skill·스크립트·설치 TUI)만** 제공하고 바이너리는 배포하지 않는다.
필요한 바이너리는 각 사용자가 인터넷 PC 에서 공식 배포처로부터 **직접 내려받아 번들로 묶은 뒤, 본인이 반입**한다.

```
[인터넷 PC]  fetch (구성요소 선택 → 직접 다운로드·검증)  →  package (필수 구성요소 검사 → zip)
                                                                  │  본인이 반입
[폐쇄망 PC]                                   install.cmd (설치 TUI)  ←┘
```

## 구성요소

`manifest/tools.lock.tsv` 에 버전, URL, sha256, 라이선스, 구분(`role`), 계층(`group`)이 고정되어 있다.
npm 패키지(pi, dbhub)는 `manifest/<이름>-package-lock.json` 으로 고정한다. 표시 정보와 skill 연결은 `installer/components.mjs` 의 CATALOG.

같은 계층 안에서 여러 개를 고를 수 있고, 호환성이 가장 검증된 대안에 **추천** 표시가 붙는다.

| 계층 | 구성요소 | 종류 | 라이선스 | 연결되는 skill |
|---|---|---|---|---|
| **core** (필수) | Node.js 22, pi coding agent | 런타임 | MIT | — |
| | fd, ripgrep | 도구 | Apache-2.0·MIT / Unlicense·MIT | `find-code` |
| | jq | 도구 | MIT | `json-querying` |
| **dev-tools** | just | 도구 | CC0-1.0 | `project-task-running` |
| | hurl | 도구 | Apache-2.0 | `http-api-testing` |
| | psmux | 터미널 멀티플렉서 (tmux 호환, Windows 네이티브) | MIT | `terminal-session-control` |
| **repository** | glab (GitLab) | 도구 | MIT | `gitlab-workflow` |
| | gh (GitHub / GHE) | 도구 | MIT | `github-workflow` |
| **code-intel** | ast-grep | 도구 (문법 단위 검색·일괄 치환) | MIT | `structural-code-search` |
| | graphin | MCP (하이브리드 검색·코드 그래프) · **Windows 빌드 직접 반입** | Apache-2.0 | `code-graph-search` |
| **internet-browsing** | agent-browser **추천** | 도구 (페이지 조작) | Apache-2.0 | `web-page-automation` |
| | obscura | 도구 (읽기·수집) + 엔진 | Apache-2.0 | `web-page-reading` |
| | Chrome for Testing **추천** | 엔진 | Google Chrome 약관 (비오픈소스) | — |
| | Chromium 오픈소스 빌드 | 엔진 | BSD-3-Clause | — |
| **database** | usql **추천** | CLI (PostgreSQL·MySQL·SQLite·SQL Server·Oracle 등) | MIT | `sql-querying` |
| | Oracle SQLcl | CLI (Oracle 전용, Java 17+) | Oracle Free Use T&C (비오픈소스) | `oracle-db-querying` |
| | dbhub | MCP 커넥터 (pi 도구로 SQL 실행) | MIT | — (연결은 Tweak TUI 의 DB 연결에서 등록) |

- agent-browser 의 브라우저 엔진은 설치 TUI 에서 고른다: Chrome for Testing (추천) / Chromium / obscura / PC 의 Edge·Chrome / 사용 안 함.
  obscura 를 고르면 `wrappers/agent-browser` 가 obscura CDP 서버를 필요할 때 띄우고 연결한다 (Chrome 대비 약 1/3 용량, 일부 CDP 기능 미지원).
- 기본 코드 탐색은 core 의 rg/fd 와 pi 내장 grep 으로 충분하다. code-intel 은 보조 수단이다.
  - 주 에이전트의 기본 도구는 `read, bash, edit, write, grep` 이다 (`agent/templates/settings.json` 의 `defaultTools`). 내장 `ls`·`find` 는 뺐다:
    매 요청에 실리는 도구 정의가 줄고, pi 1.5.0 의 `find` 는 Windows 에서 `/` 가 든 패턴(`**/*.sql`)을 하나도 찾지 못한다. 파일 이름 찾기는 bash 의 `fd` 로 한다.
    근거 측정은 `tests/scenario-eval/` (실제 pi + 실제 모델, `bash tests/scenario-eval/run.sh --report`).
  - ast-grep: 주석·문자열을 빼고 코드 구조로 찾거나, 여러 호출부를 같은 규칙으로 바꿀 때. Windows 빌드가 경로를 `\` 로 출력하므로 `wrappers/ast-grep` 가 `/` 로 바꾼다.
  - graphin: 아직 Windows 릴리스가 없어 fetch 대상이 아니다. 직접 빌드한 `graphin.exe` 를 `vendor/graphin/` 에 넣으면(의미 검색은 `models/`, `onnxruntime.dll` 도 함께) configure·설치 TUI 가 `agent/mcp.json` 에 `--workspace . --offline` 으로 등록하고 skill 을 켠다. MCP 서버는 pi 를 실행한 폴더를 작업 폴더로 받는다.
- usql 의 Oracle 드라이버는 순수 Go 라 Oracle Instant Client 가 필요 없다. SQLcl 은 Oracle 전용 기능(`info`, `ddl` 등)이 필요할 때 추가한다.

전제: 폐쇄망 PC에 **Git for Windows** 가 설치되어 있어야 한다. **Java 17 이상**은 SQLcl 을 쓸 때만 필요하다. `ast-grep`(필수), 선택 도구 `hurl`, `obscura` 는 **Microsoft Visual C++ 2015-2022 재배포 패키지(x64)** 가 필요하다.

### 구성요소 원칙

- 저장소에는 바이너리를 넣지 않는다. URL·버전·sha256 만 고정하고, 각 사용자가 공식 배포처에서 직접 받는다.
- `role=required`: 하네스 동작에 필요한 것 (node, pi, fd, rg, jq, ast-grep). fetch 선택 화면에서 **기본 체크(해제 불가)**, 번들링할 때 없으면 실패한다.
- `role=optional`: 사용자가 필요한 것만 고른다. 반입하지 않으면 verify 는 WARN 으로 알리고 해당 skill 만 쓸 수 없다. `hurl` · `obscura` 를 설치했는데 VC++ 런타임이 없으면 DLL 이름과 함께 FAIL 로 알린다.
- 오픈소스가 아닌 라이선스(SQLcl, Chrome for Testing)는 고를 때 약관을 보여 주고 동의를 받는다. 만든 번들은 본인 반입용이다.
- 다른 런타임에 의존하는 도구(예: agent-browser 의 브라우저)는 설치 TUI 에서 **여러 선택지를 보여 주고, 호환성이 가장 검증된 것에 (추천)** 을 붙인다.
- 새 바이너리를 추가할 때도 같은 기준을 따른다 (`installer/components.mjs` 의 CATALOG 에 설명·확인 파일 추가).

## 1) 인터넷 PC: 직접 받아서 번들링

```bash
bash scripts/fetch-bundle.sh      # 선택 화면: 필수 항목은 체크된 채 고정, 나머지는 선택 (이전 선택 기억)
source ./env.sh
just package                      # 필수 구성요소 검사 → dist/oxygen-pi-YYYYMMDD.zip (+ .sha256)
```

비대화형 실행:

```bash
bash scripts/fetch-bundle.sh --defaults                         # 필수만
bash scripts/fetch-bundle.sh --select=glab,hurl,agent-browser,chromium
bash scripts/fetch-bundle.sh --all --accept-license             # 전부 (비오픈소스 약관 동의를 미리 표시)
bash scripts/package-bundle.sh --check                          # 번들링 전 검사만
```

- 선택에서 뺀 구성요소가 이전에 받아져 있으면 지운다 (번들에 원치 않는 파일이 들어가지 않도록).
- 버전을 올릴 때 ([업데이트 검증 명세](upgrade-check-spec.md) §4):
  1. `manifest/tools.lock.tsv` 의 version/url 을 고치고 `just lock` (= `fetch-bundle.sh --update-lock`).
  2. pi 를 올렸으면 `vendor/pi/node_modules/@earendil-works/pi-coding-agent/CHANGELOG.md` 에서 지난 버전 이후의 extension API · 이벤트 · TUI 변경을 읽는다.
  3. `just upgrade-check` — 바뀐 구성요소에 기대는 자동 검사(위생 · 단위 · pi 계약 · 타입 · 도구 확인 · E2E · 설치 흐름 …)를 돌리고 `tests/upgrade-check/results.jsonl` 에 기록한다.
     타입 검사에 쓰는 typescript 는 `just fetch --dev` 로 `.cache/dev` 에 받는다 (번들에 들어가지 않는다).
  4. 출력의 "남은 실측"(화면 캡처 · WT 클릭 · 실제 LLM)을 진행판 메모로 옮겨 사람이 확인한다.
  5. `just package` — 지금 lock 으로 통과한 기록이 없으면 번들을 만들지 않는다 (`--force` 로 넘길 수 있다).
- 설치·설정 TUI 의 화면 프로그램 `oxy-tui.exe` 는 선택과 상관없이 함께 받는다 (아래 [화면 프로그램](#화면-프로그램-oxy-tuiexe) 참고).
- 번들에 없는 SQLcl·Chrome for Testing 은 폐쇄망 PC 에서 zip 으로 추가할 수도 있다: 받은 `sqlcl-*.zip` / `chrome-win64.zip` 을
  `Downloads` 폴더나 번들의 `optional/` 에 두면 설치 TUI 가 찾는다.

## 2) 폐쇄망 PC: 설치

zip 을 푼 폴더의 **`install.cmd` 를 더블클릭**하면 설치 TUI 가 열린다 (Git Bash 에서는 `./install.sh`).

```
1. 환경 점검      Git Bash · Java 17+ · 번들의 필수 구성요소
2. 설치 폴더      기본 %LOCALAPPDATA%\Programs\oxygen-pi (또는 현재 폴더 그대로 / 직접 입력)
3. 구성요소       번들에 있는 구성요소 선택 (선택한 것만 복사), SQLcl·Chrome for Testing 은 직접 받은 zip 으로도 설치
                  브라우저: Chrome for Testing (추천) / Chromium / obscura / PC 의 Edge·Chrome / 사용 안 함
4. LLM 연결       연결 종류(사내 vLLM / OpenAI 호환 서비스 / Anthropic Claude) · 연결 이름 · 서버 주소 · API 키
                  → 모델 목록으로 연결 확인, (vLLM) 확장 파라미터 테스트, (한도 헤더가 있으면) 사용량 제한 맞춤 설정
5. 모델           이 연결에서 쓸 모델(여러 개) · 모델마다 컨텍스트 길이와 응답 최대 길이 · 모델 계열 · 기본 모델 · thinking 수준
                  작업 수준 세 개(light · normal · deep)는 기본 모델로 만든다. 다른 연결은 tweak.cmd 에서 더한다
6. GitLab 연결    사내 호스트 (선택)
7. PATH·바로가기  PATH · Windows Terminal 'Oxygen Pi' 프로필 · 바탕화면 바로가기
8. 확인           요약 → 설치 → 상태 점검(verify)
```

- 방향키·Enter·Space 로 조작하고, **Esc 는 이전 단계**로 돌아간다. `?` 는 지금 화면의 도움말이다.
- 설치 후 다시 실행하면 **다시 설정 / 상태 점검 / 업데이트 / 제거** 메뉴가 나온다.
  - 업데이트할 때 `agent/oxy.env` 는 유지된다.
  - 업데이트는 모델이 읽는 글(`agent/SYSTEM.md` · `AGENTS.md` · `agents/*.md`)을 덮어쓰기 전에 `agent/prompt-snapshots/` 에 남긴다. [프롬프트 스냅숏](#프롬프트-스냅숏) 참고.
  - 제거할 때 `oxy.env` 는 `%APPDATA%\oxygen-pi\oxy.env.bak` 으로 백업된다.
- 선택 구성요소를 설치하지 않으면 verify 는 FAIL 이 아니라 WARN 으로 표시한다(설치한 도구에 VC++ 런타임이 없으면 DLL 이름과 함께 FAIL. 필수 도구 ast-grep 은 파일이 없으면 FAIL, VC++ 런타임이 없으면 DLL 이름과 함께 WARN). 나중에 `tweak.cmd` 에서 추가할 수 있다.
- 설치 기록은 `%APPDATA%\oxygen-pi\install.json` 에 남는다.
- 화면은 `bin/oxy-tui.exe` 가 그린다. 진짜 콘솔이 아닌 환경(파이프 입력, winpty 없는 mintty)이거나 `oxy-tui.exe` 가 없으면
  번호를 입력하는 **줄 입력 모드**로 동작한다. 할 수 있는 일은 같다 (`OXY_TUI=line` 으로 강제할 수 있다).
- `--sandbox <폴더>` 를 주면 레지스트리(PATH)·바탕화면·AppData 대신 그 폴더에만 기록한다 (체험·테스트용).
  `just install-demo` 는 mock vLLM 과 sandbox 로 설치 TUI 를 체험하는 명령이다.

### 화면 프로그램 (`oxy-tui.exe`)

설치 TUI 와 Tweak 의 화면은 `bin/oxy-tui.exe` 가 그린다 (소스는 `installer/oxy-tui`, Rust + Ratatui). 무엇을 묻고 저장할지는 Node 쪽(`installer/*.mjs`)이 정한다.
다른 구성요소와 마찬가지로 저장소에는 exe 가 없다.

- **받기**: `bash scripts/fetch-bundle.sh` 가 GitHub Release 의 exe 를 받아 sha256 을 확인하고 `bin/oxy-tui.exe` 에 둔다 (`manifest/tools.lock.tsv` 의 `oxy-tui` 행).
  아직 릴리스가 없는 동안(sha256 이 `-`)에는 받지 않고 알려 준다.
- **직접 빌드**: Rust(stable, msvc)가 있는 PC 에서 `just tui-build`. Rust 는 빌드할 때만 필요하고 폐쇄망 PC 에는 필요 없다.
- **없을 때**: 번들링과 설치는 그대로 되고, 설치·설정 TUI 가 줄 입력 모드로 동작한다.
- **릴리스**: `installer/oxy-tui/Cargo.toml` 의 version 과 같은 태그 `oxy-tui-v<version>` 을 push 하면 `.github/workflows/oxy-tui-release.yml` 이 빌드해 Release 에 올린다.
  그 뒤 `bash scripts/fetch-bundle.sh --only=oxy-tui --update-lock` 으로 sha256 을 manifest 에 고정한다.

화면 배치와 문구 규칙, 실제 터미널에서 캡처해 확인하는 방법은 [docs/tui-spec.md](tui-spec.md) 에 있다.

수동 설치도 가능하다:

```bash
bash scripts/configure.sh         # 최초 실행 시 agent/oxy.env 생성 → 편집 후 재실행
bash scripts/verify.sh            # 오프라인 자가진단 (PASS/WARN/FAIL)
./oxy                             # 실행 (cmd / Windows Terminal 에서는 oxy.cmd)
```

## 3) 종합 설정 (Tweak TUI)

설치 폴더의 **`tweak.cmd`** (Git Bash 에서는 `./tweak.sh`, `just tweak`) 로 이미 설치된 항목을 **순서와 상관없이 하나씩** 바꾼다.
메인 메뉴에 항목마다 현재 값이 보이고, 선택한 항목만 변경해 바로 저장한 뒤 메뉴로 돌아온다 (Esc 는 변경하지 않고 복귀).

| 항목 | 내용 |
|---|---|
| LLM 연결 | **연결 목록**(연결마다 편집 · 연결 테스트 · 삭제. 편집은 주소, API 키, 모델, 요청 설정, 동시 요청 수) · **새 연결 추가** · **기본 모델**(모델 → thinking 수준) · **작업 수준**(수준마다 모델 → thinking → 이름 → 설명, 수준 추가·삭제). 기본 모델이나 작업 수준이 쓰는 연결은 삭제할 수 없다 |
| DB 연결 | PostgreSQL · MySQL · MariaDB · SQL Server · Oracle · SQLite 연결 추가·편집·연결 테스트·삭제. 연결마다 **usql**(CLI) / **dbhub**(pi MCP 도구) 중 등록할 곳과 읽기 전용 여부를 정한다. SQLcl 을 zip 으로 설치·교체 |
| GitLab 연결 | 사내 GitLab 호스트 |
| 브라우저 | agent-browser 가 사용할 브라우저 (agent-browser 를 반입한 경우만) |
| 확장 기능 | 위험 명령 차단 · 작업 기록 · 백그라운드 작업 등 extension 켜기/끄기 |
| 스킬 | 설치된 구성요소의 skill 켜기/끄기 |
| 실행 제한 | 명령 출력 최대 길이, 명령 실행 시간 제한(초), 파일 읽기 최대 길이, 반복 호출 허용 횟수, 세션 자동 전환 기준, 백그라운드 작업 동시 실행 수, subagent 실행 시간 제한(분), 작업 기록 보관 개수 — 값 하나씩 (subagent 동시 요청 수는 LLM 연결의 편집에서, 알림 · 로그 상한 · 점검 간격은 `agent/oxy.env` 에서) |
| PATH·바로가기 | PATH · Windows Terminal 프로필 · 바탕화면 바로가기 등록/해제 |
| 상태 점검 | verify 실행 (결과는 터미널에 남는다) |

입력 칸에서는 붙여넣기(우클릭 · Ctrl+V · Windows Terminal 의 bracketed paste)를 그대로 받는다. 붙여넣은 내용의 줄바꿈은 입력 확정으로 보지 않는다.

DB 연결은 다음처럼 저장된다 (모두 PC 로컬, git·번들 제외):

- `agent/connections.json`: 연결 정보 원본 (비밀번호 없음)
- `agent/secrets.json`: 비밀번호. **Windows DPAPI** 로 암호화돼 현재 Windows 사용자만 복호화할 수 있다 (PowerShell 에는 stdin 으로 전달, 평문 파일·명령줄 없음)
- `agent/usql.yaml`: usql 이름 붙은 연결 (비밀번호 없음). `wrappers/usql` 이 실행할 때만 비밀번호를 넣은 임시 설정을 만들고 바로 지운다
- `agent/dbhub.toml` + `agent/mcp.json`: dbhub 소스와 pi MCP 등록 (`exposure: direct`, 연결마다 `lazy` 접속).
  비밀번호는 `${OXY_DB_<ID>_PASSWORD}` 로 참조하고, pi 가 서버를 띄울 때 `!command` 로 복호화해 넘긴다 (전역 환경변수에 남지 않음)
- 모델이 비밀 저장소를 읽거나 복호화하는 명령은 bash-guard 가 차단한다 (`secret-access`)

pi 도구 이름: 연결이 하나면 `mcp__dbhub__execute_sql`, 여러 개면 `mcp__dbhub__execute_sql_<연결 이름>` (search_objects 도 같음). 실행 중인 pi 에는 `/reload` 로 반영된다.

## LLM 연결과 작업 수준 (`agent/llm.json`)

LLM 연결은 여러 개를 함께 등록해 쓴다 (사내 vLLM 여러 대, 외부망 테스트용 OpenAI 호환 서비스 · Anthropic Claude). 화면 명세는 [docs/tui-spec.md §11](tui-spec.md#11-llm-연결과-작업-수준).

| 파일 | 내용 |
|---|---|
| `agent/llm.json` | 연결 목록(종류 · 주소 · 모델별 컨텍스트 길이와 응답 최대 길이 · 요청 설정 · 동시 요청 수), 기본 모델, 작업 수준 |
| `agent/secrets.json` | API 키. DPAPI(CurrentUser) 암호문, 키 이름 `llm/<연결 id>`. 같은 Windows 사용자만 복호화할 수 있다 |

- **pi 에 적용**: extension `oxy-llm` 이 시작할 때 키를 한 번 복호화해 연결마다 provider `oxy-<연결 id>` 로 등록한다. 키는 pi 프로세스 메모리에만 있어서
  bash 도구로 실행한 명령이 읽을 수 없다 (`models.json` 의 `!command` 는 요청마다 실행되어 쓰지 않는다). subagent 에는 띄울 때만 넘기고 자식이 받자마자 지운다.
- **연결 종류**: `scripts/llm-connections.mjs` 의 `LLM_KINDS` 표 (`vllm` · `openai` · `anthropic`). Claude 는 pi 내장 모델 정보에 입력한 컨텍스트 길이 · 응답 최대 길이를 덮어써서,
  사내 vLLM 과 같은 조건(예: 128K)으로 테스트할 수 있다. thinking 수준은 effort 로 보낸다.
- **작업 수준**: `light` · `normal` · `deep` (더하거나 지울 수 있다). 수준마다 연결 · 모델 · thinking 을 정해 두면, 본 모델이 subagent 에게 일을 맡길 때
  `level` 로 일의 수준을 고른다. agent 기본 수준: scout = light, worker = normal, reviewer = deep.
- **예전 설치**: `agent/oxy.env` 에 남은 `OXY_VLLM_*` · `OXY_MODEL_*` · `OXY_CONTEXT_WINDOW` · `OXY_VLLM_DROP_PARAMS` · `OXY_PROVIDER_RETRIES` · `OXY_MAX_OUTPUT_TOKENS` 는
  `just configure` 가 처음 한 번 연결 `vllm` 으로 옮기고(키는 secrets.json 으로) oxy.env 에서 지운다.
- `just verify` 가 연결마다 키 복호화 · 모델 목록 · tool call · (vLLM) 샘플링 파라미터를 확인한다.

## 사내 vLLM 요구사항

pi 는 OpenAI Chat Completions 의 tool calling 을 사용한다. vLLM 서버에 다음 옵션이 필요하다.

```
--enable-auto-tool-choice --tool-call-parser <모델에 맞는 파서, 예: qwen3_coder / hermes>
--max-model-len 131072
--served-model-name <llm.json 의 연결에 등록한 모델 id>
# 하이브리드 thinking 모델: --reasoning-parser qwen3
```

`just verify` 가 `/v1/models` 조회와 tool call 왕복, 그리고 pi 가 보내는 샘플링 파라미터를 서버가 받는지 실제로 시험한다.

**앞단 게이트웨이 · 다른 OpenAI 호환 엔드포인트**: vLLM 확장 파라미터(`top_k`, `repetition_penalty`, `min_p`,
thinking 제어용 `chat_template_kwargs`·`reasoning_effort`)를 400 `property '…' is unsupported` 로 거부하는 곳이 있다.
설치 TUI·Tweak 의 LLM 연결 단계가 1토큰 요청으로 하나씩 확인해서 거부된 것만 그 연결의 `request.dropParams` 에 적고 요청에서 제외한다.

**모델 계열**: 모델마다 thinking(추론) 제어 방식과 권장 샘플링 값이 다르다. 설치 TUI·Tweak 의 모델 단계에서 선택하고(id 로 추정한 값이 기본),
연결의 모델마다 `family` 로 기록된다. 모델 설정은 `scripts/llm-connections.mjs` 의 `MODEL_FAMILIES` 프리셋 하나에서 나온다.

| 계열 | thinking 제어 | 샘플링 |
|---|---|---|
| `qwen-coder` | 없음 | temperature 0.7 · top_p 0.8 · top_k 20 · repetition_penalty 1.05 |
| `qwen-thinking` | `chat_template_kwargs.enable_thinking` (vLLM `--reasoning-parser qwen3`) | 0.6 · 0.95 · top_k 20, thinking 끔: 0.7 · 0.8 |
| `gpt-oss` | `reasoning_effort` (끌 수 없어 off 는 low) | temperature 1.0 · top_p 1.0 |
| `generic` | 없음 | temperature 0.7 |

서버가 그 계열의 thinking 제어 파라미터를 거부하면 thinking 제어 없이 쓴다 (모델 이름에 "thinking 제어 없음" 표시).

**사용량 제한이 있는 엔드포인트** (외부망 테스트용 Groq 등): LLM 연결 단계가 응답 헤더(`x-ratelimit-limit-tokens`)로 분당 토큰 한도를 보고,
30,000 이하이면 맞춤 설정(재시도 · 응답 상한 · subagent 동시 실행 1)을 제안한다. 직접 맞출 때는 Tweak 의 LLM 연결에서 그 연결을 편집한다.
Groq 무료 등급은 분당 입력 7,000 · 출력 1,000 토큰이라, 하네스 요청(약 5,000토큰) 기준으로 1분에 한 번 정도만 보낼 수 있다.

| 설정 (`llm.json` 의 연결) | 이유 |
|---|---|
| `request.retries=4` | Groq 의 429 문구에 "billing" 이 섞여 있어 pi 가 할당량 소진으로 보고 재시도하지 않는다 → 요청 단계에서 서버가 알려 준 대기 시간만큼 기다렸다 재시도 (pi 의 재시도 설정은 하나라 연결 중 가장 큰 값) |
| 모델의 `maxOutput=1000` | `max_tokens` 가 분당 출력 한도를 넘으면 재시도해도 안 되는 "Request too large" 로 거부된다 |
| `maxConcurrent=1` | subagent 를 동시에 돌리면 한도에 더 빨리 걸린다 |

## 오프라인 보장 장치

- `PI_OFFLINE=1`, `PI_SKIP_VERSION_CHECK=1`, `PI_TELEMETRY=0`, `enableInstallTelemetry=false`
- `PI_CODING_AGENT_DIR=agent/` : 설정·세션·skill 이 모두 하네스 안에 있음 (`~/.pi` 미사용)
- `agent/bin/{fd,rg}.exe` : pi 가 GitHub 에서 자동 다운로드하지 않도록 미리 배치
- `AGENT_BROWSER_EXECUTABLE_PATH` : agent-browser 가 브라우저를 내려받지 않도록, 설치할 때 고른 브라우저(`OXY_BROWSER`)를 지정
- `npm_config_offline=true`: `oxy.env` 에 직접 적어도 소용없다. `env.sh` 가 `oxy.env` 를 읽은 뒤 `OXY_NETWORK` 로 다시 정한다 (`open` 이면 `false`)

## 디렉터리

```
install.cmd, install.sh 설치 TUI 실행 (installer/)
tweak.cmd, tweak.sh     종합 설정 TUI (installer/tweak.mjs)
installer/oxy-tui/      설치·설정 TUI 의 화면 프로그램 소스 (Rust). 빌드한 exe 는 bin/oxy-tui.exe (저장소에는 없다)
docs/tui-spec.md        설치·설정 TUI 의 배치 · 문구 규칙과 검증 방법
oxy, oxy.cmd, env.sh   런처 / 환경
VERSION                하네스 버전 (설치 TUI 배너에 표시)
wrappers/              Git Bash 보정 래퍼 (sql, jq, usql, agent-browser)
config/                도구 설정 (ripgreprc)
tests/                 mock vLLM + E2E 점검
justfile               작업 목록 (just --list)
manifest/              버전·해시 고정 파일
scripts/               fetch / package / configure / verify
agent/                 PI_CODING_AGENT_DIR
  AGENTS.md            전역 규칙 (모델에게 주는 환경 설명)
  templates/           settings.json, models.json 템플릿
  extensions/ prompts/
  skill-library/       skill 원본 (설치된 구성요소의 것만 skills/ 로 켜짐)
```

## 프롬프트 스냅숏

업데이트가 모델이 읽는 글을 덮어써서 사용자가 고친 내용이 사라지지 않도록, 바꾸기 전에 `agent/prompt-snapshots/<UTC 시각>/` 에 남긴다
(설계: [시스템 프롬프트 명세](system-prompt-spec.md) §3). 대상은 `agent/SYSTEM.md` · `agent/AGENTS.md` · `agent/agents/*.md` 이고 최근 5개만 남긴다 (붙잡은 것은 지우지 않는다).
스냅숏 폴더는 번들 zip 과 설치 복사에 들어가지 않는다.

| 파일의 상태 | 업데이트가 하는 일 |
| --- | --- |
| 배포한 그대로 | 스냅숏을 남기고 새 버전으로 바꾼다 |
| 사용자가 고침 | **그대로 둔다.** 새 버전은 스냅숏의 `incoming/` 에 넣는다 |
| 사용자가 지움 | 되살리지 않는다 (새 버전은 `incoming/` 에) |
| 사용자가 더한 역할 파일 | 건드리지 않는다 |
| 새 버전에서 빠진 배포 파일 | 고치지 않았으면 지운다 (스냅숏에 남는다). 고쳤으면 둔다 |
| `AGENTS.md` | 번들에 `SYSTEM.md` 가 들어간 뒤 새 틀로 **한 번** 바꾸고, 그 뒤로는 이 PC 의 파일이라 늘 그대로 둔다 |
| 기록이 없는 예전 설치 | 고쳤는지 알 수 없으므로 **한 번만** 지금 파일을 스냅숏에 남기고 새 버전으로 바꾼다 |

"배포한 그대로" 는 설치 · 업데이트가 `agent/prompt-snapshots/state.json` 에 남긴 배포본 해시로 판단한다 (줄 끝 문자와 `AGENTS.md` 의 네트워크 줄은 보지 않는다).
번들 폴더에 직접 설치한 경우(복사 없음)는 지금 파일을 배포본으로 기록만 하고 바꾸지 않는다.

```bash
just prompts list                          # 스냅숏 목록 (최근 것부터). just 가 없으면 node installer/prompt-snapshots.mjs list
just prompts diff [<id>] [<파일>]           # 스냅숏(기본: 가장 최근)과 지금 파일의 차이. --incoming 은 스냅숏에 넣어 둔 새 버전과 비교
just prompts hold <id> <파일>               # 한 파일을 그 스냅숏의 내용으로 되돌려 붙잡는다. 업데이트가 건드리지 않고 그 스냅숏도 지우지 않는다
just prompts release <파일>                 # 붙잡기를 놓는다 (다음 업데이트부터 배포본과 비교)
just prompts restore <id> [--dry-run]      # 스냅숏의 모든 파일로 되돌린다. 먼저 지금 상태를 스냅숏으로 남긴다
```

- `<파일>` 은 `SYSTEM.md` · `AGENTS.md` · `agents/<이름>.md` 만 된다. 설치 폴더(`--root`) 의 `agent/` 밖은 건드리지 않는다.
- 파일을 바꾸는 명령(hold · release · restore)은 TTY 에서는 확인을 묻고, 파이프나 스크립트에서는 `--yes` 가 있어야 한다.
- `restore` 는 스냅숏에 없는 파일(그 뒤에 더한 역할 파일)을 지우지 않는다.

## 인터넷 설정 (`OXY_NETWORK`)

`agent/oxy.env` 의 `OXY_NETWORK`: `closed` (기본) · `open`. 모르는 값은 `closed` 로 본다. 바꾼 뒤에는 `just configure` (설치 TUI 의 설정 저장 · 업데이트도 같은 일을 한다).

- 가드(`oxy-bash-guard`)의 패키지 설치 규칙(`offline-install`): `closed` 는 막고 "인터넷이 없다" 고 답한다. `open` 은 막지 않고 실행하기 전에 사용자에게 묻는다. 묻는 것은 패키지 설치뿐이고, 그 밖의 내려받기(`curl` 등)는 가드가 따로 막거나 묻지 않으며 `AGENTS.md` 가 모델에게 알리라고 한다.
- `AGENTS.md` 의 네트워크 줄: 배포한 문구(지금 `AGENTS.md` 의 줄 또는 새 틀의 줄) 그대로일 때만 설정에 맞춰 바꾼다. 직접 고친 줄은 그대로 두고, 이 줄만 바뀐 파일은 "배포한 그대로" 로 본다.
- `npm_config_offline` (`env.sh`): `closed` 는 `true` (npm 이 레지스트리에 접속하다 멈추지 않는다), `open` 은 `false`. `oxy.env` 를 읽은 뒤에 정하므로 새 셸부터 따른다. `PI_OFFLINE` 과 `scripts/fetch-bundle.sh` 는 이 설정과 상관없다.
- `OXY_NETWORK` 은 셸이 `oxy.env` 를 읽는 것과 같이 해석한다: `export` · 따옴표 · 값 뒤의 `# 주석`을 처리하고, 앞뒤 공백을 뺀 값이 대소문자 구분 없이 `open` 일 때만 열린다.

## 소형 모델용 extension (`agent/extensions/`)

pi 는 권한 시스템이 없고 기본 동작이 대형 모델 기준이므로 다음 4종을 기본으로 로드한다. 각각 환경변수로 끌 수 있다.

| extension | 동작 | 끄기 |
|---|---|---|
| `oxy-bash-guard` | 체인 명령을 세그먼트별로 검사. **차단**: 루트/홈/드라이브 삭제, 디스크 포맷, 종료, 패키지 설치(폐쇄망, `OXY_NETWORK=open` 이면 차단 대신 확인). **확인**: 재귀 삭제, `git push`/`reset --hard` 등(`git -C <폴더> push` · `git -c k=v push` · `--git-dir` · `--no-pager` 같은 앞 옵션이 붙어도 같다), glab·gh 쓰기(`gh pr -R x merge` 처럼 저장소 옵션이 앞에 와도 같다), DB 변경 SQL(sql·usql, `@script.sql`·`-f` 파일 내용 포함). 확인 UI 가 없는 `-p` 모드에서는 확인 대상도 차단 | `OXY_BASH_GUARD=off` |
| `oxy-read-before-edit` | 읽지 않았거나 읽은 뒤 디스크에서 바뀐 파일의 edit 차단, 기존 파일 write 는 read 후에만 허용. compaction 후 기록 초기화 | `OXY_READ_BEFORE_EDIT=off` |
| `oxy-loop-guard` | 텍스트로 쓴 tool call(`<tool_call>` 등) 감지 시 재호출 안내(최대 2회), 빈 응답 1회 재촉, 같은 호출 3번째 차단(파일 수정 시 초기화) | `OXY_LOOP_GUARD=off` (`OXY_REPEAT_LIMIT`) |
| `oxy-context-budget` | bash/grep/find/ls 출력 12K자, read 40K자 초과 시 앞뒤만 남김. 상태줄에 컨텍스트 사용률 표시, 압축 반복 경고 | `OXY_CONTEXT_BUDGET=off` (`OXY_TOOL_OUTPUT_MAX_CHARS`, `OXY_READ_MAX_CHARS`) |
| `oxy-prompt-trim` | 매 요청에 실리는 pi 문서 안내(`<docs>`, 약 1,400자)를 한 문단으로 줄임. 문서 경로는 그대로 남아 pi 자체를 물을 때는 읽을 수 있다 | `OXY_PROMPT_TRIM=off` |

컨텍스트 관리(작업 기록 · 세션 넘기기 · compaction 교체)는 아래 oxy-flow 참고.
테스트: `just test` (단위 테스트 + mock vLLM E2E 9개 시나리오), `just test-installer` (설치 TUI 전체 흐름, sandbox), `just tui-test` (화면 프로그램 단위 테스트, Rust 필요).
`just demo` 는 mock vLLM 으로 pi TUI 를 직접 써 보는 명령이다 (프롬프트에 `scenario:git-push` 등 입력).

## 작업 흐름 기록 · 컨텍스트 관리 (`agent/extensions/oxy-flow/`)

LLM 요약(compaction)에 기대지 않고, **작업 기록 파일**로 컨텍스트를 이어간다. 기록은 프로젝트의 `.oxy/flow/`에 남는다
(`.oxy/.gitignore` 를 스스로 만들어 사용자 저장소에는 잡히지 않는다).

| 구분 | 동작 |
|---|---|
| 커밋 단위 노드 | `git commit` 이 성공하면 노드(`n1`, `n2` …)를 만들고 그 사이의 **결정 사항**과 커밋 파일을 붙인다. pi 밖에서 한 커밋도 다음 요청 때 노드로 잡힌다 |
| 자동 기록 | 수정한 파일, 명령 성공/실패(실패는 마지막 출력, 같은 명령이 성공하면 해결로 처리), 백그라운드 작업·subagent |
| 모델 도구 | `flow_note` (결정+이유 · 목표 · 다음 단계 · 막힌 점 · 완료) / `flow_plan` (할 일 계획) / `flow_show` (현재 상태 · `node=n3` 세부 · `query=` 결정 검색) |
| 할 일 계획 | 작업 흐름의 항목(`p1`) → 그 항목의 할 일(`p1.1`), 2단까지. 모델이 `flow_plan` 으로 계획을 쓰고 `doing` · `done` 으로 바꾼다. 항목은 할 일의 상태를 따라가고, 커밋은 그때 `doing` 인 할 일에 붙는다. 컨텍스트의 "Next" 는 첫 번째 `doing`(없으면 `todo`) 할 일 |
| 세션 단위 | 작업 기록은 pi 세션에 묶인다 (`flow.json` 의 `sessions`). **새로 시작한 세션은 빈 기록**으로 시작하고, 남아 있던 다른 세션의 작업은 `.oxy/flow/archive/` 로 보관한다. `/resume` · `-c` 로 그 세션을 다시 열면 보관된 기록을 되살린다. 세션 넘기기로 이어진 세션은 같은 작업을 이어 간다 (예전: 새로 시작해도 이전 작업의 목표 · 계획이 그대로 보이고 새 요청이 그 기록에 섞였다) |
| 작업 상태 주입 | 기록이 있는 세션(다시 연 세션 · 세션 넘기기)의 첫 요청에 작업 상태(목표 · 최근 노드의 결정 · 커밋 전 작업 · 해결 안 된 실패)를 넣는다. 오래된 노드는 제목만 (`OXY_FLOW_CONTEXT_MAX_CHARS`, 기본 6000자) |
| 세션 넘기기 | 컨텍스트가 `OXY_FLOW_ROLLOVER_PCT`(기본 50%) 이상인 상태에서 새 메시지를 보내면, **그 메시지를 새 세션에서** 작업 상태와 함께 처리한다 (대화형에서만. `-p` 는 그 세션에서 처리하고 compaction 이 맡는다). 직접: `/oxy-rollover [메시지]` |
| 작업 도중 한도 | 도구를 연달아 쓰는 중에는 세션을 바꿀 수 없으므로 pi compaction 이 안전망으로 남는다. 이때 **LLM 요약 대신 작업 상태 + 최근 요청**으로 교체한다 (요약 호출 없음). `OXY_FLOW_COMPACT=llm` 이면 pi 기본 요약 |
| `/flow` | 기록 보기 · `show n3` · `trace 키워드`(결정 추적) · `new 목표`(현재 작업 보관 후 새로 시작) · `rollback n3`(확인 후 이후 커밋을 `git revert`, 이력은 지우지 않음) |
| 락 | 프로젝트마다 쓰는 pi 는 하나 (`.oxy/flow/lock`, PID). 다른 pi 가 쓰는 중이면 읽기 전용, 주인이 없으면 넘겨받는다. subagent 는 기록하지 않는다 |

컨텍스트 여유분: `compaction.reserveTokens=49152` (128K 의 약 62% 에서 compaction). 응답 최대 32K + 도구 출력 한 묶음을 담을 수 있는 크기다.
기록 엔진은 `store.ts` 의 `FlowEngine` 경계 뒤에 있어, 이후 flowout 으로 바꿀 수 있다. 끄기: `OXY_FLOW=off` · 세션 넘기기만 끄기: `OXY_FLOW_ROLLOVER=off`.

## 백그라운드 작업 · subagent (`agent/extensions/oxy-jobs/`)

작은 컨텍스트를 아끼기 위해, 오래 걸리는 명령과 넓은 탐색을 본 대화 밖으로 뺀다.

| 도구 | 동작 |
|---|---|
| `background` | `action=start` 로 명령을 백그라운드 실행 → 바로 작업 id 반환. **끝나면 결과(종료 코드·마지막 출력)를 메시지로 알려 새 턴을 시작**하므로 모델이 polling 하지 않는다. `status` / `output` / `stop`. bash-guard 검사를 똑같이 거친다 |
| `subagent` | `agent/agents/*.md` 의 도우미(scout · reviewer · worker)를 별도 pi 프로세스(독립 컨텍스트)로 실행. `tasks=[...]` 로 병렬, `wait=false` 면 백그라운드로 돌리고 완료 시 결과를 알린다. 자식에는 agent 에 지정한 도구만 주어 재귀 실행을 막는다. 일마다 `level`(작업 수준)을 정해 맡기면 그 수준의 연결 · 모델 · thinking 으로 실행한다 |

- **자식의 모델**: 도구의 `level` → agent 파일 frontmatter 의 `level` → frontmatter 의 `provider:` · `model:` · `thinking:` → 부모가 지금 쓰는 모델 · thinking 순서로 정한다.
- **동시 실행 제한**: subagent 는 연결마다 (`llm.json` 연결의 `maxConcurrent`, 없으면 `OXY_LLM_MAX_CONCURRENT` · 기본 2). 사내 vLLM 이 꽉 차도 다른 연결로 가는 작업은 기다리지 않는다.
  bash 작업은 `OXY_JOBS_MAX_CONCURRENT` (기본 4). 넘치는 작업은 대기열에서 순서대로 시작한다.
  사내 vLLM 의 실제 한계는 요청 수보다 **동시에 처리하는 긴 컨텍스트 요청의 KV 캐시**이므로, 128K 기준으로 2 에서 시작해 조정한다.
- **vLLM 혼잡 감지** (선택): `OXY_VLLM_METRICS=on` 이면 subagent 를 시작하기 전에 vLLM `/metrics` 의 대기 요청 수와 KV 캐시 사용률
  (`OXY_VLLM_KV_LIMIT`, 기본 0.9)을 보고 잠시 기다린다. 지표 이름은 vLLM 버전에 따라 다를 수 있어 사내 서버에서 확인 후 켠다.
- **가시성**: 입력창 위 작업 패널(`⏳ job-3 bash  npm test  1m12s  마지막 출력`), 상태줄(`jobs 2 · agents 1/2`),
  `/jobs` (로그 보기 · psmux 안이면 옆 pane, Windows Terminal 이면 옆 창에 로그 열기 · 중지). 실행 중인 작업에 연 pane 은 작업이 끝나면 끝남 안내 뒤 10초 있다가 함께 닫힌다. 한참 출력이 없는 작업은 Job Monitor 에 `stuck?` 이 경고색으로 붙는다. 로그는 `agent/jobs/run-<pid>-<시작 시각>/logs/` (끝난 실행은 최근 20개 보관).
- **비대화형(`-p`)**: 대화가 끝나기 전에 남은 작업을 기다렸다가 결과를 모아 넘기고 이어서 진행한다 (`OXY_JOBS_WAIT_MS`, 기본은 subagent 시간 제한 + 5분, 곧 65분).
- pi 를 종료하거나 작업을 멈추면 프로세스 트리째 정리한다. Git Bash(MSYS)가 띄운 손자 프로세스는 Windows 부모 관계가 끊겨 `taskkill /T` 로 남으므로,
  bash 작업은 시작할 때 적어 둔 MSYS 프로세스 그룹을, subagent 는 자식 pi 트리 안의 MSYS 프로세스 그룹(`ps -W`)을 먼저 끝낸다. 자가진단이 남은 subagent 프로세스를 찾아 알린다.
- 켜기/끄기·혼잡 감지·동시 실행 수는 Tweak 의 확장 기능 · 실행 제한에서 변경한다 (`OXY_JOBS=off` 로 끔).

작업 시간과 로그 (값은 환경변수로 바꾼다):

- **subagent 자동 중지**: subagent 가 60분을 넘기면 pi 가 그 subagent 를 멈추고, 완료 알림에서 모델에게 "시간 한도에 도달해 멈췄다"고 알립니다. 값은 `OXY_SUBAGENT_MAX_MINUTES` (분, 기본 60).
- **멈춘 것 같을 때 알림**: 알리기만 하고 작업은 끝내지 않습니다. 작업마다 한 번만 알립니다.
  - background 작업이 10분 동안 출력이 없으면 알립니다 (`OXY_JOBS_IDLE_NOTICE`, 분, 기본 10).
  - subagent 가 15분 동안 진행이 없으면 알립니다 (`OXY_SUBAGENT_IDLE_NOTICE`, 분, 기본 15).
  - 알림이 나가기 전에 작업이 끝났다면 알리지 않습니다.
  - 점검은 30초마다 합니다 (`OXY_JOBS_SWEEP_SEC`, 초, 기본 30).
- **로그 크기 제한**: 작업 로그 하나는 20MB 를 넘으면 앞부분을 버리고 뒷부분만 남깁니다. 잘린 로그의 첫 줄에 그렇게 적힙니다. 값은 `OXY_JOBS_LOG_MAX_MB` (MB, 기본 20).
- **일반 bash 시간 제한**: `background` 를 쓰지 않는 bash 명령은 120초가 지나면 끝납니다 (`OXY_BASH_TIMEOUT`, 초). 모델이 더 길게 달라고 해도 600초까지만 됩니다 (`OXY_BASH_TIMEOUT_MAX`, 초). 더 오래 걸리는 명령은 `background` 로 실행해야 합니다.

## 도구별 skill (`agent/skill-library/` → `agent/skills/`)

skill 이름은 도구가 아니라 **용도** 기준이고, description 은 "무엇을 · 언제 쓰는지"를 구체적으로 적는다.
원본은 `agent/skill-library/` 에 있고, configure 와 설치 TUI 가 **설치된 구성요소의 skill 만** `agent/skills/` 로 켠다
(브라우저를 "사용 안 함"으로 선택하면 `web-page-automation` 도 끈다). `agent/skills/` 에 직접 넣은 사용자 skill 은 건드리지 않는다.
시스템 프롬프트에는 켜진 skill 의 이름과 설명만 들어가고, 모델이 필요할 때 SKILL.md 를 read 로 읽는다.
명령과 옵션은 번들 버전의 `--help` 와 실제 실행으로 확인한 것만 넣었다.

| skill | 쓰는 때 (도구) | 핵심 |
|---|---|---|
| `find-code` | 심볼 정의·사용처, 파일 유형·날짜별 목록, 일괄 처리 (rg, fd) | 단순 검색은 내장 grep 또는 `fd` 한 번, fd 첫 인자는 패턴 |
| `json-querying` | JSON 필드 추출·필터·CSV 변환·값 수정 (jq) | `--arg` 로 값 전달, 파일 수정은 임시 파일 경유 |
| `oracle-db-querying` | 테이블 데이터·스키마·DDL·PL/SQL 조회, .sql 실행 (sql) | 저장된 연결(`-name`), heredoc/`@script` 만 (`-e` 는 콘솔 없이 실패), SP2- 오류는 종료코드 0 |
| `gitlab-workflow` | MR·리뷰 코멘트·이슈·파이프라인·GitLab API (glab) | `-F json --jq`, 쓰기는 승인 후, `glab api -F` 는 암묵적 POST |
| `http-api-testing` | API 호출·응답 확인·API 테스트 작성 (hurl) | `.hurl` 파일 + `--variable`, Asserts/Captures, `--test` |
| `web-page-automation` | 화면 확인·UI 흐름·폼 제출·스크린샷 (agent-browser) | 세션 이름 필수, snapshot 의 `@ref` 만 사용 |
| `project-task-running` | 빌드·테스트 명령 찾기·작업 추가 (just) | `just --list` 우선, recipe 작성 규칙 |
| `terminal-session-control` | 입력을 기다리는 REPL·CLI·TUI, 지켜보며 조작할 서버 (psmux) | 분리 세션 → send-keys → capture-pane 반복, 기다릴 때는 출력 polling, 끝나면 kill-session |
| `github-workflow` | PR·리뷰·이슈·Actions·GitHub API (gh) | `--json --jq`, 쓰기는 승인 후, `--web` 금지, `gh api -f` 는 쓰기 |
| `sql-querying` | 여러 DB 의 데이터·스키마 조회, .sql 실행 (usql) | 이름 붙은 연결(`agent/usql.yaml`), `-w -q --csv`, DB별 행 수 제한 문법 |
| `structural-code-search` | 주석·문자열을 뺀 호출·구조 검색, 여러 호출부 일괄 치환 (ast-grep) | 패턴은 작은따옴표 + `-l <언어>`, `-r` 로 미리보기 → `-U` 적용, Java 메서드 선언은 클래스 문맥 없이 파싱 안 됨 |
| `code-graph-search` | 기능·심볼 위치, 호출자/피호출자, 변경 영향 (graphin MCP) | search_hybrid → explore_graph → read_code, 받은 node id 만 사용 |
| `web-page-reading` | 페이지 내용·링크 추출, 여러 페이지 수집 (obscura) | `--dump markdown/text`, `--selector` 는 대기만, 일부 추출은 `scrape --eval` |

환경 쪽 보정:
- `wrappers/agent-browser`: `OXY_BROWSER=obscura` 이면 obscura CDP 서버를 띄우고 `AGENT_BROWSER_CDP` 로 연결한다.
- `wrappers/usql`: PC 로컬 연결 설정 `agent/usql.yaml` (git·번들 제외)이 있으면 자동으로 `--config` 로 넘긴다.
- obscura: 기본은 사설망 주소 접속을 막으므로(SSRF 방지) `OBSCURA_ALLOW_PRIVATE_NETWORK=1` 을 켠다.
- gh: 업데이트 확인·텔레메트리·진행 애니메이션을 끈다 (`GH_*`).
- `wrappers/jq`: `jq.exe` 의 CRLF 출력을 막기 위해 `-b`(LF)를 항상 붙인다.
- `config/ripgreprc`: rg 경로를 `/` 로 출력하고, 300자가 넘는 줄은 앞부분만 보여 준다 (minified js 한 줄이 출력을 채우는 것을 막는다. 전체가 필요하면 `rg --max-columns=0`). pi 의 grep 도구는 `--no-config` 라 영향 없음.
- `wrappers/sql`: SQLcl 에 `-noupdates` 를 붙인다.
- glab: 업데이트 확인·텔레메트리·Duo CLI 자동 다운로드·하이퍼링크 제어문자를 끈다 (`GLAB_*`).
- agent-browser: 버전 일치 가이드 `vendor/agent-browser-skill-data` 를 `AGENT_BROWSER_SKILLS_DIR` 로 지정한다.

## Git Bash 보정

- `wrappers/sql` : SQLcl 을 sh 런처(`bin/sql`)로 호출한다.
  - `sql.exe` 는 설치 경로가 약 120자를 넘으면 접근 위반으로 크래시하므로 사용하지 않는다 (26.3.1 에서 확인).
  - sh 런처는 `JAVA_HOME` 을 그대로 믿으므로, 유효하지 않으면 실제 `java` 위치로 보정한다.
  - Git Bash 가 `/nolog` 를 `C:/Program Files/Git/nolog` 로 바꾸는 문제를 `MSYS_NO_PATHCONV=1` 로 막는다.
- pi 를 스크립트에서 `-p` 로 실행할 때 stdin 이 TTY 가 아니면 입력을 기다린다 → `< /dev/null` 을 붙일 것.

## Windows 터미널 참고

pi 문서상 mintty(기본 Git Bash 창)에서는 화면에 이상한 문자가 섞일 수 있다. **Windows Terminal 의 Git Bash 프로필**에서 실행하는 것을 권장한다.

### psmux (선택 구성요소)

[psmux](https://github.com/psmux/psmux) 는 Windows 네이티브 tmux 호환 멀티플렉서다 (ConPTY 직접 사용, WSL·Cygwin 불필요).

- 설치 TUI·`tweak.cmd` 의 PATH·바로가기에서 멀티플렉서를 psmux 로 정하면(`OXY_MUX=psmux`) 대화형 `oxy` 가
  `oxy-<폴더 이름>-<경로 해시>` psmux 세션 안에서 pi 를 실행한다. 세션이 있으면 다시 붙는다 (같은 폴더의 두 번째 창도 같은 세션).
  `oxy -p`, 파이프 입력, `--help` 같은 비대화형 실행과 이미 세션 안일 때는 바로 실행한다. 한 번만 바로 실행: `oxy --no-mux [인자…]`.
- **모니터 pane** (`agent/extensions/oxy-monitor/`, [docs/monitor-spec.md](monitor-spec.md)): psmux 세션 안의 pi 에서 `/monitor jobs` · `/monitor flow` 를 입력하면
  오른쪽 30% 열에 모니터 pane 이 열린다. 연 순서대로 위에서 아래로 쌓이고 같은 높이로 나뉜다. 같은 명령을 다시 입력하면 닫힌다.
  jobs: 작업 목록 · 로그(Enter) · 중지(s 두 번). flow: 목표 → 항목 → 할 일 트리, 연결된 커밋, 커밋 전 작업 (Enter 로 펼치기). q 로 닫는다.
  입력창 아래 **하단 바**(`▸ jobs 2 실행 중 · 1 완료   ▸ flow 3/7`)에서도 연다: 빈 입력창에서 ↓ 로 들어가 ←→ 로 고르고 Enter (↑ · Esc 로 입력창),
  또는 클릭 (pi fullscreen 모드). psmux 안에서는 입력창 위 작업 목록 대신 바를 쓰고, psmux 밖에서는 바의 Enter 가 `/jobs` · `/flow` 를 연다.
  pi 를 끝내면 함께 닫힌다. 끄기: `OXY_MONITOR=off`.
- **컨텍스트 뷰** ([docs/context-view-spec.md](context-view-spec.md)): 입력창 아래 테두리의 `ctx 40% · 52K/131K` 를 고르면 무엇이 컨텍스트를 차지하는지 종류별로 보인다.
  하단 바에서 ←→ 로 `ctx` 까지 가서 Enter, 클릭 (pi fullscreen 모드), 또는 `/context`. Enter 로 항목별 크기, Esc 로 닫는다. psmux 밖에서도 열린다.
  합계는 서버가 센 값이고 항목별 크기는 추정이다. `ctx` 는 50% 부터 주의색, 자동 압축까지 5% 남으면 빨강이다.
- `oxy mux [pi 인자…]`: 설정과 관계없이 이번만 psmux 세션 안에서 실행한다.
  창을 닫아도 세션은 남으므로 `oxy` 로 이어서 쓸 수 있다. 세션 안에서는 `/jobs` 의 로그를 옆 pane 으로 연다.
- 실행 중인 `psmux.exe` 는 덮어쓸 수 없어서, 설치 TUI 의 업데이트·제거는 하네스 psmux 세션을 확인받고 종료한 뒤 진행한다.
- 터미널 셸(Git Bash · 명령 프롬프트 · PowerShell)은 Windows Terminal 프로필과 바탕화면 바로가기가 여는 셸만 바꾼다.
  pi 의 bash 도구와 psmux pane 은 항상 Git Bash 다. 명령 프롬프트·PowerShell 에서는 `oxy` 가 `oxy.cmd` 로 실행된다.
- 모델은 `terminal-session-control` skill 로 대화형 프로그램(REPL, 질문하는 CLI, 지켜볼 서버)을 분리 세션에서 조작한다.
  pi 의 bash 도구에는 TTY 가 없어 이런 프로그램을 직접 실행할 수 없기 때문이다.
- `wrappers/psmux` 는 하네스 전용 서버(`-L oxy`)와 `agent/psmux.conf`(configure 가 생성, pane 셸 = Git Bash)를 쓴다.
  사용자가 따로 쓰는 psmux 세션과 섞이지 않는다. psmux pane 안에서는 그 서버를 그대로 쓴다.
- bash-guard 는 psmux 로 보내는 명령(`send-keys` 로 타이핑, 세션 시작 명령, `run-shell`)도 같은 규칙으로 검사한다.
  내용을 검사할 수 없는 `send-keys -H`(원시 바이트)는 사용자 확인을 받는다.
- psmux 3.4.0 은 `extended-keys` 를 아직 지원하지 않아, psmux 안의 pi 에서는 Shift+Enter 가 Enter 와 구분되지 않을 수 있다.

## 라이선스

이 저장소의 코드는 [Apache License 2.0](../LICENSE) 을 따른다 (저작권 표기: [NOTICE](../NOTICE)).

이 저장소는 외부 구성요소의 바이너리를 포함하지도 배포하지도 않는다 (이 저장소의 화면 프로그램 `oxy-tui.exe` 만 GitHub Release 로 배포한다).
`scripts/fetch-bundle.sh` 로 각 사용자가 공식 배포처에서 직접 받는 서드파티 구성요소(Node.js, pi, fd, ripgrep, jq, just, hurl, psmux, glab, gh,
ast-grep, agent-browser, obscura, Chromium, Chrome for Testing, usql, Oracle SQLcl, dbhub, D2Coding 글꼴)는
각자의 라이선스를 따른다. 버전별 라이선스는 `manifest/tools.lock.tsv` 의 license 열에 있다. 오픈소스가 아닌 Chrome for Testing 과 Oracle SQLcl 은 받을 때 약관 동의를 받으며,
이를 포함해 만든 번들은 본인 반입용이다. 다른 사람에게 배포하려면 해당 약관을 따로 확인한다.
