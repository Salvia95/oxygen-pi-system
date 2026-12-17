# 작업 수명 관리 명세 (남은 프로세스 회수 · 작업 유형별 시간 제한)

pi 가 띄운 셸 · subagent · 그 자식들이 pi 보다 오래 남거나(누수) 끝나지 않고 자리를 차지하는 것(행)을 막는다. 대상은 이 배포판의 pi extension (`oxy-jobs` · `oxy-monitor` · `oxy-flow`)이며 Claude Code 세션은 아니다.
진행 상태: [진행판](dev-board.md) 의 `job-lifecycle` 행. 관련: `docs/monitor-spec.md` §3 (손자 프로세스 정리), `docs/jobs-view-spec.md` §3 (subagent 의 실행 폴더), `docs/tui-spec.md` Tweak 실행 제한.

요청 (사용자, 2026-12-16): "에이전트 차원에서 행이나 누수를 방지하기 위해 쉘이나 에이전트에 대한 주기적인 가비지컬렉션 기능" — 이어서 "작업 유형별로 오래걸릴수 있는 작업이 있을 수 있는데 이들에 대한 타임아웃 시간 정책까지" — "명세초안 써줘".
결정된 사항 (사용자, 2026-12-16: "권장안대로 진행할게, 단계 1은 기존 내역이 있다면 수집하고 없으면 지금은 API 크레딧 문제로 연결 방법이 없으니 바로 구현에 착수해줘")
- §10 의 D1 ~ D11 을 모두 권장안으로 정했다: D1 (a) foreground `bash` 기본 120초 · 모델 상한 600초, D2 (a) 총 시간 한도 켬, D3 (a) `background` 에 `service` · `timeout` 인자, D4 (a) 단계 A 먼저, D5 (a) 의심될 때만 생성 시각 조회, D6 (a) `httpIdleTimeoutMs` 하나 (300초), D7 (a) `query_timeout = 55` · `timeout = 60` 고정, D8 (a) 남은 손자는 보고만, D9 (a) 작업 로그 20 MB · 뒤 10 MB 남김, D10 은 Q7 실측 뒤 정함, D11 (a) 비 Windows 는 범위 밖.
- D3: 단계 9 의 과금 측정은 승인하지 않았다 (API 크레딧 없음). 단계 9 가 승인 · 측정될 때까지 `background` 는 (b) 처럼 동작한다: 무출력 알림만, 총 시간 한도 없음 (§5).
- D12 (단계 4 구현 중 추가, 사용자 2026-12-16 "분리하지 않음"): 자식 pi 를 분리하지 않는다. 자식은 OS 가 부모와 같이 끝내고, 자식의 bash 작업은 다음 세션 회수(§3.2)가 끝낸다. 분리 + 자기 종료 안은 콘솔 창 · 감시 실패 시 남는 자식 pi · Ctrl+C 그룹 위험으로 고르지 않았다 (§3.3).
- D13 (단계 5 구현 중 추가, 사용자 2026-12-16 "bash 실행부 교체"): 시간 초과 · 중단 뒤 남는 MSYS 손자(Q2)는 `bash` 도구를 pi 의 공식 덮어쓰기 경로로 다시 등록해 실행 층에서만 막는다 (`agent/extensions/oxy-bash-override.ts` · `_lib/fgbash.ts`). 정상 종료 뒤 남은 자식은 끝내지 않는다 (D8 과 같은 이유). 명령 앞에 붙이기(`event.input` 변경) · `BASH_ENV` · 명령줄 조회 · 그대로 두기 안은 고르지 않았다. 사용자가 친 `!` 명령(`user_bash`)은 범위 밖.
- D7 값 조정 (단계 10 구현 중 발견, 사용자 2026-12-17 "50초로 변경 승인"): dbhub 는 `query_timeout` + 5초를 클라이언트 기한으로 쓴다 (dbhub 1.x `dist`). 55초면 그 기한이 pi MCP `timeout` 60초와 같아져 §2 원칙 3 (안쪽 < 바깥쪽) 이 깨지므로 `query_timeout = 50` 으로 둔다. MCP `timeout = 60` 은 그대로.
- 단계 8 (사용자 2026-12-17, AskUserQuestion "2행만 (Recommended)"): `docs/tui-spec.md` §14 Tweak 실행 제한을 승인했다. Tweak 에는 `명령 실행 시간 제한` (`OXY_BASH_TIMEOUT`) · `subagent 실행 시간 제한` (`OXY_SUBAGENT_MAX_MINUTES`) 두 행만 두고 나머지는 `agent/oxy.env` 로만 바꾼다. 사용자는 이것이 §2 원칙 5 를 좁힌다는 것을 보고 골랐다 (원칙 5 를 고침).
- D14 (단계 8 초안 검토 중 추가, 사용자 2026-12-17 "대기를 65분으로 늘림 (Recommended)"): 비대화형(`pi -p`)이 끝나기 전에 남은 작업을 기다리는 시간(`OXY_JOBS_WAIT_MS`)의 기본을 subagent 총 시간 한도 + 5분으로 한다 (기본 60분이면 65분, Tweak 에서 한도를 바꾸면 따라감). `OXY_JOBS_WAIT_MS` 를 직접 주면 그 값이 먼저다. §10 D14.
- D10: Q7 실측 전까지는 (b) (다음 세션의 회수 §3.2 만)와 같다. Q7 결과가 나오면 (a) · (b) 를 사용자에게 묻고 여기에 더한다.
- §9 범위 밖 (Windows Job Object 를 쓰지 않음) 을 확인했다.
- 승인하지 않은 승인 지점 (그때 따로 묻는다): 단계 5 · 9 의 실제 모델 확인 (과금 LLM), 단계 7 · 8 · 마무리 실측의 사용자 화면 캡처, 설치본 반영.

이 문서의 값(초 · 분 · MB)은 사용자가 권장안으로 정한 시작값이다 (2026-12-16). 단계 1 의 기존 기록(§5 실측)은 일부 유형만 근거가 되어 값은 고치지 않았다. 값을 바꿀 때는 근거 실측과 함께 사용자에게 묻는다.

## 1. 지금 상태 (2026-12-16 점검, HEAD a6ce653 + 미커밋, extension 은 미커밋 변경 없음)

코드를 읽어 확인한 것이다. 줄 번호는 이 기준이다.

| # | 사실 | 근거 |
| --- | --- | --- |
| F1 | background 작업은 Git Bash 를 직접 띄우고, 명령 앞에서 MSYS `$$` 를 `logs/<id>.pid` 에 적는다 | `oxy-jobs/index.ts:182` spawn, `oxy-jobs/manager.ts:138` `bashJobScript` |
| F2 | 동시 실행은 FIFO 세마포어. bash `OXY_JOBS_MAX_CONCURRENT` 기본 4, subagent 는 연결마다(`maxConcurrent`, 없으면 `OXY_LLM_MAX_CONCURRENT` 기본 2) | `oxy-jobs/index.ts:76-77`, `manager.ts:41-58` |
| F3 | subagent 는 따로 띄운 pi(Node) 프로세스다. 부모 실행 폴더를 `OXY_JOBS_PARENT` · `OXY_JOBS_PARENT_JOB` 으로 받아 `<부모 실행 폴더>/sub/<작업 id>` 에 상태를 쓴다. 깊이는 `OXY_SUBAGENT_MAX_DEPTH` (기본 1) | `subagent.ts:136`, `index.ts:312`, `state.ts:68-72`, `index.ts:81` |
| F4 | 중지: bash 는 `bashKiller` (MSYS 그룹 `kill -9 -- -<pid>` → `taskkill /T`), subagent 는 `killTreeWithMsys` (`Get-CimInstance` 로 Windows 트리 15초 제한 → `ps -W` 의 MSYS 그룹 → `taskkill /T`) | `manager.ts:143-152`, `manager.ts:119-130`, 커밋 46a5128 |
| F5 | 정상 종료: `session_shutdown` 에서 `mgr.stopAll()`. 세션 넘기기(`reason === "new"` + rollover)는 작업을 새 세션에 넘긴다 | `index.ts:396-407` |
| F6 | pi 가 죽거나 강제 종료되면 처리하는 곳이 없다. 작업 · subagent · 손자 프로세스가 남고 `state.json` 은 `closed:false` 로 남는다 | `index.ts` 전체에 `exit` · 신호 처리 없음 |
| F7 | 다음 세션의 `pruneRuns(jobsDir, 20, [runDir])` 는 죽은 실행 폴더를 최근 20개만 남기고 지운다 (`.pid` 파일 포함). 남은 프로세스는 끝내지 않는다 | `state.ts:268-282`, 호출 `index.ts:391` |
| F8 | 살아 있는지는 `process.kill(pid, 0)` 만 본다. PID 가 다시 쓰이면 죽은 실행이 살아 있는 것으로 보인다. 같은 판정이 네 곳에 따로 있다 | `oxy-jobs/state.ts:91-94`, `oxy-flow/store.ts:169-172` (락 `:197`), `oxy-monitor/monitor.ts:27-30` (`:201` · `:300`), `oxy-rate/store.ts:11-14` |
| F9 | bash 작업과 subagent 모두 실행 시간 · 무출력 시간 제한이 없다. 끝날 때까지 `close` 를 기다리므로 멈춘 작업이 슬롯을 계속 쥔다 | `index.ts:187`, `subagent.ts:180-183` |
| F10 | `/jobs` 의 "옆 pane 에 로그 열기"(psmux `split-window`) · "옆 창"(`wt split-pane`) 은 `tail -f` 를 `detached` · `unref` 로 띄우고 핸들을 남기지 않는다. 작업이 끝나도 닫히지 않는다 | `index.ts:374-378` |
| F11 | 작업 로그는 크기 제한 없이 덧붙인다. 제한은 실행 폴더 수(20)와 예전 위치 로그 수(50)뿐이다 | `manager.ts:213`, `manager.ts:275` `pruneLogs` |
| F12 | 주기 점검에 쓸 수 있는 타이머: `StateWriter` 심장 박동 5초 (`unref`), `ControlInbox` 1초 폴링 (`unref`). 심장 박동이 늦은지(`updatedAt`) 읽는 곳은 없다 | `state.ts:138-143`, `state.ts:196` |
| F13 | `state.json` 은 UI 가 있거나 subagent 일 때만 쓴다. 비대화형 본 대화(`pi -p`)는 상태 파일이 없어, 비정상 종료 뒤 회수할 기록이 `.pid` 파일뿐이다 | `index.ts:137-138` `startMonitorState` |
| F14 | pi 1.5.0 의 기본 `bash` 도구는 기본 시간 제한이 없다 ("Timeout in seconds (optional, no default timeout)"). 제한이 지나면 `taskkill /F /T` 만 하고 `Command timed out after N seconds` 를 돌려준다. MSYS 손자는 `taskkill /T` 가 놓친다 (`docs/dev-process.md` §7 함정 6) | `vendor/pi/…/dist/core/tools/bash.js:30` · `:84-89` · `:273-275`, `dist/utils/shell.js:189-204` `killProcessTree` |
| F15 | pi 는 Windows 에서 `SIGTERM` 만 받아 `killTrackedDetachedChildren()` (`taskkill /T`) 을 한다. `SIGHUP`(콘솔 창 닫기)은 Windows 에서 등록하지 않는다 | `vendor/pi/…/dist/bundle/chunks/chunk-44DLKSKE.js` `registerSignalHandlers` (`signals=["SIGTERM"]`, `win32` 아니면 `SIGHUP` 추가) |
| F16 | pi 의 LLM 요청 시간: `httpIdleTimeoutMs` (기본 300000, undici `headersTimeout` · `bodyTimeout` 에 같은 값) 와 `retry.provider.timeoutMs` (SDK 요청 제한, 기본 없음). `render-config` 는 `retry.provider.maxRetries` · `maxRetryDelayMs: 90000` 만 쓴다 | `vendor/pi/…/dist/core/http-dispatcher.js:3`, `settings-manager.js:713-740`, `scripts/render-config.mjs:65-77` |
| F17 | pi 의 MCP 요청은 서버마다 `timeout` (초, 기본 60, 진행 알림이 오면 다시 셈). dbhub 는 소스마다 `query_timeout` (초, 상한 있음)을 받는다. `installer/connections.mjs` 의 `dbhub.toml` 은 `connection_timeout = 10` 만 쓰고 `query_timeout` · `mcp.json` 의 `timeout` 은 쓰지 않는다 | `vendor/pi/…/dist/core/mcp-servers.d.ts:42-43`, dbhub 1.x `dist/chunk-PDKPK25P.js` 검사 문구, `installer/connections.mjs:63-64` · `:108` |
| F18 | 비 Windows 의 `killTree` 는 직속 자식에 `SIGTERM` 하나만 보낸다 | `manager.ts:81-85` |
| F19 | 이 영역을 정한 ADR 은 없다 (salvia-decisions `why agent/extensions/oxy-jobs` → 없음, `list` → ADR 없음) | 2026-12-16 부모 조회 |

## 2. 원칙 (확정 후보)

1. 끝내는 것은 기록된 신원(§3.1)이 맞는 프로세스뿐이다. 이름 · 명령줄 패턴 · 끝낼 때 조회한 포트로 끝내지 않는다 (`.claude/rules/salvia/core/destructive-acts.md` §Processes 와 같은 규칙).
2. 조용한 것은 알리고, 한도를 넘은 것만 끝낸다. 출력이 없다는 이유만으로 끝내지 않는다.
3. 안쪽 제한은 바깥 제한보다 짧다 (도구 제한 < 작업 제한 < subagent 제한, dbhub `query_timeout` < MCP `timeout`). 바깥 제한이 지나면 그 아래 트리 전체를 끝낸다.
4. 모델은 한도를 올릴 수 있지만 상한(사용자가 정한 값)까지만이다.
5. 작업을 끝내는 기본 값 둘(`명령 실행 시간 제한` · `subagent 실행 시간 제한`)은 Tweak 실행 제한에서, 알림 · 로그 상한 · 점검 간격 · 모델이 올릴 수 있는 상한(`OXY_BASH_TIMEOUT_MAX`)은 `agent/oxy.env` 에서 바꾼다 (단계 B, 사용자 2026-12-17 `docs/tui-spec.md` §14 D1 로 좁힘. `OXY_JOBS_MAX_MINUTES` 행은 단계 9 뒤). 단계 A 는 새 값 없이 동작한다.
6. 회수하지 못한 것을 지우지 않는다: 실행 폴더는 그 안의 기록된 프로세스를 회수한 뒤에만 정리한다.
7. 회수 · 중지는 남는다: 무엇을 왜 끝냈는지 작업 로그와 알림에 한 줄을 남긴다.

## 3. 단계 A — 화면 변화 없음 (먼저)

### 3.1 프로세스 신원

- 신원 = Windows pid + 기록 시각. 기록 시각은 "이 pid 의 프로세스가 이미 있었다고 확실한 시각"이다.
  - pi 자신: 실행 폴더 이름의 시작 시각 (`run-<pid>-<startedAt>`), `state.json` 의 `startedAt`, flow 락의 `at`.
  - 띄운 자식: `spawn()` 이 돌아온 직후의 `Date.now()` (`spawnedAt`, 새로 기록). MSYS pid(`.pid` 파일)도 함께 둔다.
- 판정: pid 가 살아 있고 그 프로세스의 생성 시각이 기록 시각보다 늦지 않으면(허용 오차 2초, 단계 2에서 실측) 같은 프로세스다. 생성 시각이 더 늦으면 PID 가 다시 쓰인 다른 프로세스다.
- 생성 시각은 의심될 때만 조회한다 (조회 한 번 약 1초, §7 Q5): `process.kill(pid, 0)` 은 살아 있다는데 그 실행의 심장 박동(`updatedAt`)이 30초 넘게 멈췄을 때, 그리고 §3.2 회수 직전.
- 판정 함수 하나(`_lib` 또는 `oxy-jobs/state.ts`)를 `pruneRuns` · flow 락 · 모니터 · `oxy-rate` 가 함께 쓴다 (F8 의 네 곳).
- 심장 박동이 멈췄는데 신원이 맞으면 pi 는 살아 있고 멈춘 것이다. 회수하지 않는다.

### 3.2 비정상 종료 뒤 회수 (세션 시작)

- 세션 시작(`session_start`, subagent 가 아닐 때)에 `jobs` 폴더의 다른 실행 폴더를 본다: `closed` 가 아니고(또는 `state.json` 이 없고) 주인 pi 가 §3.1 로 죽은 것.
- 그 폴더의 기록된 작업(`running` · `queued` 상태, 또는 `.pid` 파일이 있고 끝난 기록이 없는 것) 가운데 신원이 맞는 프로세스 트리를 기존 `killTreeWithMsys` · MSYS 그룹 kill 로 끝낸다. subagent 는 `sub/<작업 id>` 의 기록까지 같은 방법으로.
- 회수한 뒤에 그 폴더에 `closed:true` 와 회수 기록(끝낸 작업 id · 시각)을 쓰고, 그다음에 `pruneRuns` 가 정리한다. 회수하지 못한 폴더(조회 실패 등)는 지우지 않고 다음 세션에 다시 본다.
- F13: 회수에 필요한 기록(작업 id · 종류 · pid · MSYS pid · `spawnedAt` · 상태)은 UI 유무와 관계없이 실행 폴더에 쓴다. 모니터용 `state.json` 과 같은 파일로 할지 작은 파일을 따로 둘지는 구현에서 정하고 보고한다 (화면 영향 없음).
- 사용자에게: 회수한 것이 있으면 세션 시작 알림 한 줄 (`이전 세션이 남긴 작업 n개를 정리했습니다`, 문구는 단계 B 에서 확정, 단계 A 는 작업 로그에만).

### 3.3 subagent 자기 종료

- 바뀜 (사용자, 2026-12-16, 아래 D12): 처음 안(자식이 부모 신원을 보고 스스로 끝냄)은 Windows 에서 돌 틈이 없다. libuv 는 분리하지 않은 자식을 부모 소유 job 에 넣어, 본 대화 pi 가 강제 종료되면 자식 pi 도 코드를 돌리지 못하고 1초 안에 같이 끝난다 (Q6). 남는 것은 job 에서 빠져나가는 자식의 bash 작업(MSYS)뿐이다.
- 그래서 자식 pi 는 분리하지 않는다 (OS 가 끝내는 것을 받아들인다). 자식이 남긴 bash 작업은 본 대화의 bash 작업과 같이 다음 세션의 회수(§3.2, `sub/*` 까지)가 끝낸다.
- 프로세스가 스스로 끝날 때(예외 · EPIPE)는 `process.once("exit")` 에서 자기 작업을 `stopAll` 한다 (본 대화 · 자식 모두, `session_shutdown` 에서 해제). 강제 종료(`taskkill /F`)는 이 훅을 건너뛰므로 §3.2 가 맡는다.

## 4. 단계 B — 세션 중 주기 점검 (화면 · Tweak 변화, 나중에)

- 점검 주기 30–60초, `unref` 타이머 하나 (본 대화의 `oxy-jobs`). 점검 하나는 파일 읽기와 시각 비교만 하고, 프로세스 조회(§3.1)는 의심될 때만 한다.
- 멈춤 의심: §5 의 신호가 기준을 넘으면 모니터(Job Monitor 배지)와 모델(작업 알림 메시지)에 알린다. 끝내지 않는다.
- 한도: §5 의 총 시간 한도를 넘으면 그 작업 트리를 끝내고 `failed` 대신 `stopped` 와 이유(`time limit 60m`)를 기록 · 알린다.
- 남은 손자: 작업이 끝났는데 그 MSYS 그룹에 프로세스가 남았으면 보고만 한다 (서버를 일부러 띄운 경우가 있다, D8).
- 옆 pane · 옆 창(F10): 띄울 때 psmux pane id 를 기록하고 작업이 끝나거나 세션이 끝나면 그 pane 만 닫는다. `wt split-pane` 은 닫을 핸들이 없어(§7 Q8) 작업마다 스크립트 `logs/<id>.pane.sh` 로 띄운다: `tail -n 100 -F` 로 따라 보다가 끝남 표식 `logs/<id>.done` 이 생기면 `작업 끝남 · 10초 뒤 닫힘` 을 보이고 10초 기다렸다가 끝난다. psmux 는 여기에 더해 기록한 pane id 로 12초 뒤 `kill-pane` 을 늦춰 걸고, 세션이 끝나거나 나갈 때는 바로 닫는다.
- 로그 상한(F11): 작업 로그가 N MB 를 넘으면 앞부분을 잘라 뒤쪽 절반을 남기고 첫 줄에 잘랐다고 적는다 (D9).

## 5. 작업 유형별 시간 제한 (초안 값)

| 유형 | 멈춤 신호 | 정책 (초안 값) | 바깥 제한 |
| --- | --- | --- | --- |
| foreground `bash` (pi 기본 도구) | 시간 | 기본 120초, 모델이 600초까지 올릴 수 있음. 넘으면 트리를 끝내고 `background` 를 쓰라는 문구를 결과에 붙인다 (D1) | 본 대화 턴 |
| background 유한 작업 (빌드 · 시험 · 적재 · 내려받기) | 출력 없음 + 총 시간 | 출력 없이 10분 → 알림만. 총 60분 → 끝냄. Tweak 에서 바꿈 (D2) | 세션 |
| background 서비스 (개발 서버 · watch) | 프로세스는 죽었는데 기록은 실행 중 | 시간 제한 없음. 수명은 세션 (끝날 때 멈춤, 비정상 종료 뒤 §3.2 회수) | 세션 |
| subagent | 심장 박동 끊김 · 진행 없음 (새 턴 · 도구 호출 · 토큰 없음) | 심장 박동 30초 끊김 → 멈춤으로 봄. 진행 없이 15분 → 알림. 총 60분 → 끝냄. vLLM 대기(`waitForVllm`, `subagent.ts:69`) · 연결 슬롯 대기 · `oxy-rate` 한도 대기는 진행 없음에 세지 않는다 | 부모 턴(`wait`) 또는 세션 |
| LLM 요청 | 첫 토큰 없음 · 스트림 끊김 | pi 의 `httpIdleTimeoutMs` 하나(기본 300초, 헤더 · 본문 같은 값, F16)를 쓴다. 따로 나누는 것은 D6 | pi 재시도 (`maxRetries` · `maxRetryDelayMs`) |
| MCP (dbhub 조회) | 응답 없음 | DB 쪽 `query_timeout` 을 MCP `timeout` 보다 짧게 (50초 / 60초 — dbhub 클라이언트 기한 55초 < 60초), 연결 설정이 쓴다. 바깥에서 프로세스를 끝내지 않는다 (D7) | pi MCP `timeout` |
| 옆 pane · 모니터 pane | 주인이 없어짐 | 시간이 아니라 주인(작업 · pi)의 수명을 따른다. 모니터는 §3.1 판정으로 pi 를 본다 | 세션 |

- 유한 작업과 서비스를 가리는 방법: `background` 에 선택 인자(예: `service: true`, `timeout`)를 두고 기본은 유한 작업 (D3). 도구 설명이 바뀌므로 모델이 읽는 글이다: `skill-evaluator` 의 실제 모델 측정이 필요하고, 과금 LLM 이라 사용자 승인이 필요하다 (`.claude/rules/project-constraints.md`). 따로 단계로 둔다 (단계 9).
- 인자가 생기기 전에는 background 에 총 시간 한도를 두지 않는다 (서버를 60분에 끊지 않게). 무출력 알림만 한다.
- 총 시간은 `startedAt` 부터 센다 (슬롯 · vLLM 대기 뒤, `index.ts:177` · `subagent.ts:120`).
- 비대화형(`pi -p`) 본 대화는 끝나기 전에 남은 작업(`notify` 가 있는 background · 기다리지 않는 subagent)을 `OXY_JOBS_WAIT_MS` 까지 기다리고, 넘으면 끝난 것만 넘기고 이어 간다 (`index.ts:363` `agent_before_settle`). 기본은 subagent 한도 + 5분 = 65분이라 원칙 3 (안쪽 < 바깥쪽) 을 지킨다 (D14, 구현됨 2026-12-17).
- 실측 (2026-12-16, 단계 1, 기록 수: 설치본 실행 폴더 23개 · 작업 61개 (bash 55 · subagent 6, 작업 시작 2026-11-12 ~ 11-22), 저장소 실행 폴더 5개 · 상태 기록이 있는 작업 0개): 기존 `agent/jobs` 기록을 읽기만 했다 (LLM · 새 실행 없음). 명령 글 · 출력은 옮기지 않고 유형별 개수 · 분포만 냈다. 증거: 이 줄과 진행판 `job-lifecycle/1`.
  - 분류: 작업 이름(명령)을 소문자로 바꾸고 `/dev/null` 을 뺀 뒤 앞 규칙부터 — 서버(`serve` · `server` · `dev` · `watch` · `start` · `spring-boot:run` …) → 시험(`test` · `tests` · `pytest` · `jest` · `e2e` …) → 내려받기(`curl` · `wget` · `clone` · `npm install` …) → 빌드(`build` · `mvn` · `gradle` · `cargo` · `tsc` · `make` …) → 기타. 분위수는 nearest-rank. 기준: 걸린 시간이 있는 기록이 유형마다 10개 이상이면 값의 근거로 쓴다.

  | 유형 | 건수 (상태) | 걸린 시간 중앙값 · 90% · 최대 | 로그 크기 중앙값 · 90% · 최대 | 근거 |
  | --- | --- | --- | --- | --- |
  | background 빌드 (모두 Maven) | 31 (done 30 · stopped 1) | 35.9초 · 1.6분 · 26.1분 | 12.4KB · 26.3KB · 43.0KB | 충분 |
  | background 시험 | 14 (done 14) | 36.9초 · 51.1초 · 58.2초 | 1.6KB · 3.2KB · 3.9KB | 충분 |
  | background 서버 (모두 Spring Boot) | 10 (stopped 5 · done 3 · running 1 · failed 1) | 끝난 9건: 47.5초 · 1427분 · 1427분 (23.8시간) | 21.3KB · 59.6KB · 62.8KB | 부족 (9건). 서버라 시간 한도 근거로 쓰지 않음 |
  | background 내려받기 · 기타 | 0 | – | – | 없음 |
  | subagent | 6 (failed 6) | 1.0초 · 1.1초 · 1.1초 | 2.8KB · 5.0KB · 5.0KB | 없음: 모두 시작 직후 실패, 실제 작업 시간이 아님 |
  | foreground `bash` | 기록 없음 (pi 기본 도구는 기록을 남기지 않음) | – | – | 없음 |

  - 슬롯 대기 (`createdAt` → `startedAt`): bash 모두 0초, subagent 최대 2.2초.
  - 누수 후보: 설치본 실행 폴더 23개 중 15개(65%)가 `closed:false` 이고 모두 1시간 넘게 갱신이 없다 (그중 작업이 있던 폴더 7개). 끝난 기록 없이 `running` 으로 남은 작업 1개 (서버). 그 15개의 pi pid 는 지금 살아 있지 않다 (`process.kill(pid, 0)`, 신원은 확인하지 않음). 그 작업의 자식 프로세스가 지금 남아 있는지는 보지 않았다. 저장소: 실행 폴더 5개 중 `closed:false` 3개 (작업 없음), `state.json` 없이 `.pid` 만 있는 폴더 1개 (F13), 상태 기록이 가리키지 않는 로그 4개 (최대 2.2KB).
  - 읽은 것 (값은 그대로 둔다): 유한 작업의 최대는 빌드 26.1분 · 시험 58초라 총 60분 한도(D2)는 이 기록의 어느 유한 작업도 끊지 않았을 것이다. 서버는 23.8시간까지 돌았다: 인자(D3) 없이 background 에 총 시간 한도를 두지 않는 위 규칙의 근거다. 로그 최대 62.8KB 는 20 MB 상한(D9)에 한참 못 미친다 (큰 출력 작업이 기록에 없어 상한 값의 근거는 아님). 서버 3건은 0.2분 안에 `done` 으로 끝났다 (작업 안에서 서버를 따로 띄웠는지는 보지 않음, D8 확인 거리).
  - 한계: 한 PC · 한 사용자 · Maven/Spring 프로젝트 위주의 11일 기록이다. foreground `bash` (D1) · subagent · 내려받기 값은 재지 않은 시작값 그대로다.

## 6. 설정 (단계 B, 이름 · 값은 후보)

| 환경변수 (후보) | 뜻 | 초안 기본값 |
| --- | --- | --- |
| `OXY_BASH_TIMEOUT` · `OXY_BASH_TIMEOUT_MAX` | foreground `bash` 기본 제한 · 모델이 올릴 수 있는 상한 (초) | 120 · 600 |
| `OXY_JOBS_IDLE_NOTICE` | background 무출력 알림 (분) | 10 |
| `OXY_JOBS_MAX_MINUTES` | background 유한 작업 총 시간 (분, 0 이면 없음) | 60 |
| `OXY_SUBAGENT_IDLE_NOTICE` · `OXY_SUBAGENT_MAX_MINUTES` | subagent 진행 없음 알림 · 총 시간 (분) | 15 · 60 |
| `OXY_JOBS_LOG_MAX_MB` | 작업 로그 상한 | 20 |
| `OXY_JOBS_SWEEP_SEC` | 주기 점검 간격 (Tweak 에는 두지 않음) | 30 |
| `OXY_JOBS_WAIT_MS` (있던 값) | 비대화형 본 대화가 남은 작업을 기다리는 최대 시간 (밀리초, Tweak 에는 두지 않음) | 기본: subagent 총 시간 + 5분 = 65분 (D14, 구현됨 2026-12-17) |

- Tweak 실행 제한 행(`installer/tweak.mjs:283-291` 의 `LIMITS`)과 문구는 `docs/tui-spec.md` §14 (승인 2026-12-17): `OXY_BASH_TIMEOUT` · `OXY_SUBAGENT_MAX_MINUTES` 두 행만. 줄 입력 번호가 바뀌므로 `tests/installer-sandbox.sh` 를 먼저 고친다 (`project-constraints.md`).
- 시험에서 기다리지 않도록 같은 값의 밀리초 변수(`*_MS`)를 시험 전용으로 둘지는 구현에서 정한다.

## 7. 확인한 것과 확인 필요

| # | 질문 | 답 · 상태 |
| --- | --- | --- |
| Q1 | extension 이 기본 `bash` 의 인자를 바꿔 기본 제한을 넣을 수 있는가 | 확인함 (읽기): `tool_call` 의 `event.input` 은 바꿀 수 있고 다시 검사하지 않는다 ("Mutate it in place to patch tool arguments before execution", `vendor/pi/…/dist/core/extensions/types.d.ts:998-1001`). `oxy-bash-guard.ts:246` 가 이미 `tool_call` 로 bash 를 검사한다. 도구를 감싸거나 바꿀 필요 없음. 실제로 바뀐 값으로 실행되는지는 단계 5 의 E2E 로 확인 |
| Q2 | 제한이 지나 pi 가 `taskkill /T` 로 끝낼 때 MSYS 손자가 남는가 | 확인함 (단계 5, 2026-12-16): 남는다 (표식 sleep 기본 · 상한 · 낮은 값 모두 1개). D13 으로 막음: `bash` 도구를 pi 의 공식 경로(`docs/extensions.md` "Overriding Built-in Tools", `createBashToolDefinition` · `createLocalBashOperations`)로 다시 등록하고, 실행 층(`operations.exec`)에서만 MSYS pid 를 기록해 시간 초과 · 중단 때 그 그룹을 끝낸다. 모델 · 다른 extension · 대화 기록이 보는 명령은 그대로. 고친 뒤 0개, 중단도 0개 |
| Q3 | 기존 LLM 시간 · 재시도 설정 | 확인함 (읽기): F16. Tweak 에 LLM 재시도 행은 없고, 재시도 횟수는 연결 편집(`installer/install.mjs:914` `screenRetries`)에서 `request.retries` 로 정한다 |
| Q4 | MCP 서버를 띄우는 곳과 dbhub · usql 의 조회 제한 | 확인함 (단계 10, 코드 읽기, 2026-12-16): pi 가 `agent/mcp.json` 으로 dbhub 를 띄운다 (F17). dbhub `query_timeout` — Postgres: `statement_timeout` + `pg_cancel_backend` 로 DB 에서 취소, MySQL: `max_execution_time` (읽기 SELECT 만), MariaDB: 연결마다 `queryTimeout`, SQL Server · Oracle: 요청 제한만 (DB 취소는 확인 못 함), SQLite: 적용 안 됨. E2E DB 는 SQLite 라 실측 못 함 (Postgres · MySQL 없음). usql 은 bash 로 부르므로 §5 의 foreground · background 규칙을 따른다 |
| Q5 | 생성 시각 조회 방법 · 비용 · 정밀도 | 확인 필요. `Get-CimInstance Win32_Process` 의 `CreationDate` (정밀, 약 1–2초) 와 `ps -W` 의 `STIME` (초 단위, 하루 넘으면 날짜만). 권장은 `Get-CimInstance` 를 pid 여럿에 한 번. 단계 2 에서 시간 · 오차를 잰다 |
| Q6 | 본 대화 pi 가 죽으면 자식 pi 가 `stdout` 쓰기 실패(EPIPE)로 끝나는가 | 확인함 (단계 4, 2026-12-16): EPIPE 가 아니라 libuv 의 job(부모가 죽으면 구성원을 끝냄)으로 약 1초 안에 `exit` 이벤트 없이 끝난다. 자식의 MSYS bash 작업은 job 에서 빠져나가 남는다. 분리(`detached`)한 자식은 살아남는다 (node 만으로 따로 확인) |
| Q7 | Windows Terminal 탭 · psmux pane 을 닫으면 pi 가 `session_shutdown` 없이 끝나는가 (F15) | 확인 필요 (승인 필요: 사용자 화면을 여는 캡처). 그렇다면 D10 |
| Q8 | `wt split-pane` 으로 연 창을 닫을 방법 | 핸들이 없다. 끝남 표식 `logs/<id>.done` 과 pane 스크립트가 스스로 끝나는 것으로 닫는다 (§4). 확인함 2026-12-17, 단위: Git Bash 실제 스크립트; 실제 WT 분할 창 닫힘 캡처는 없음 |
| Q9 | 비 Windows 에서의 중지 (F18) | 이 배포판의 대상은 Windows 11 이다. 비 Windows 는 시험(CI)에서만 쓰인다. D11 |
| Q10 | 값의 근거 | 확인함 (단계 1, 2026-12-16): §5 실측. 빌드 · 시험만 근거가 되고 (10건 이상), 서버 · subagent · 내려받기 · foreground `bash` 는 기록이 없거나 부족하다 |

## 8. 구현 순서와 확인 방법

공통: extension 을 바꾸는 단계의 자동 검증은 `docs/dev-process.md` §6 의 `agent/extensions/**` 줄 (단위 `./bin/just.exe unit` + E2E `bash tests/e2e-mock.sh` + `./bin/just.exe typecheck` + `./bin/just.exe contract`) + 위생 `bash tests/repo-hygiene.sh`. 새 검사는 고치기 전 코드에서 실패하는 것을 먼저 보인다.
시뮬레이션의 `sleep` 은 E2E 처럼 실행마다 다른 표식을 쓰고, 세기 · 정리를 그 표식과 기록된 pid 로만 한다 (`docs/dev-process.md` §4 공유 자원). E2E · `scenario-eval` 과 동시에 돌리지 않는다.

단계 A
1. 시간 분포 수집 (§5 값의 근거, Q10) — harness-engineer. 저장소와 설치본 `agent/jobs` 의 실행 폴더를 읽기만 한다. 명령 글은 보고하지 않고 유형(빌드 · 시험 · 서버 · 내려받기 · 기타)별 건수와 걸린 시간 분포(중앙값 · 90% · 최대)만 낸다. 실측: 표를 이 명세 §5 아래에 `실측 (날짜, 기록 수): …` 로. 구현이 아니라 결정 근거이므로 명세가 `초안` 일 때 할 수 있다 (부모가 넘김). 했음 (2026-12-16): §5 실측.
2. 프로세스 신원 (§3.1) — cli-harness-implementer. 자동 검증: 단위 (새 시험: 살아 있지만 기록 시각보다 늦게 만든 프로세스의 pid → 다른 프로세스, 지금 코드의 `pidAlive` 판정으로는 살아 있다고 나와 실패해야 함 · 네 곳이 같은 함수를 씀 · 조회 실패 시 지우지 않는 쪽). 실측: Q5 의 조회 시간 · 오차.
3. 비정상 종료 뒤 회수 (§3.2) — 하네스: harness-engineer (`tests/rpc-jobs.mjs` 를 바탕으로 한 시뮬레이션), 코드: cli-harness-implementer. 확인: pi(RPC)를 띄워 표식 `sleep` 의 background 작업을 시작 → 기록된 pi pid 만 `taskkill /F` (트리 아님) → 표식 sleep 이 살아 있음을 확인 → 새 pi 세션 시작 → 표식 sleep 0개, 실행 폴더는 회수 뒤에만 정리, 다른 실행의 표식 sleep 은 그대로. 비대화형(`-p`) 본 대화로도 한 번 (F13). 고치기 전 코드에서 "표식 sleep 0개" 가 실패해야 함. 자동 검증: 단위 + E2E (시뮬레이션을 E2E 에 넣을지 따로 둘지는 harness-engineer 가 보고).
4. subagent 의 남은 작업 (§3.3, D12 로 바뀜) — 같은 담당. 확인: subagent 가 표식 `sleep` 을 background 로 띄운 뒤 본 대화 pi 만 `taskkill /F` → 자식 pi 는 몇 초 안에 없음 (OS), 표식 sleep 은 남음 → 새 세션의 회수 뒤 표식 sleep 0개 · `sub/` 기록 닫힘. 대화형 · `-p` 둘 다 (`OXY_E2E_ONLY=orphan`, `tests/rpc-orphan.mjs`). Q6 결과를 기록.
5. foreground `bash` 기본 제한 (§5 첫 행, D1 이 정해진 뒤) — cli-harness-implementer. 확인: mock 이 `sleep <표식>` foreground 호출을 내고 `OXY_BASH_TIMEOUT` 을 짧게 → 결과에 시간 초과 · background 안내, 표식 sleep 0개 (Q2), 모델이 상한보다 큰 값을 주면 상한으로 줄어듦. 결과 문구는 모델이 읽으므로 실제 모델 확인은 단계 9 와 함께 [승인 필요: 과금 LLM].

단계 B (단계 A 완료 뒤, D4)
- 나눔 (부모, 2026-12-16): 화면 · 과금 승인 없이 할 수 있는 6a (주기 점검 · 알림 · 총 시간 한도, 알림은 대화에 한 줄) · 7a (로그 상한) 를 먼저 하고, 승인이 필요한 6b (Job Monitor 배지) · 7b (옆 pane · 옆 창) 는 진행판에 따로 둔다. 의심 알림(무출력 · 멈춤 · 진행 없음)은 모델을 깨우지 않고 다음 요청에 실려 간다 (`deliverAs: "nextTurn"`), 시간 한도 중지만 완료 알림처럼 깨운다 (작은 예산).
6. 주기 점검 · 멈춤 알림 · 총 시간 한도 (§4 §5) — cli-harness-implementer. 확인: 단위 (가짜 시계: 무출력 알림 · 총 시간 끝냄 · 대기 시간 빼기 · 알림은 한 번만) + E2E (짧은 한도로 background 1개 끝냄, 알림 메시지가 모델 요청에 들어감).
7. 옆 pane 닫기 · 로그 상한 (§4) — cli-harness-implementer. 확인: 단위 (psmux `-L oxytest-<pid>`: 작업이 끝나면 기록한 pane 만 닫힘) · 로그 상한 단위 시험. 실측: 대화형 pi + mock, mintty 80×24 에서 옆 pane 이 작업과 함께 닫힘 [승인 필요: 사용자 화면].
8. Tweak 실행 제한 행 (§6) — `docs/tui-spec.md` §14 (승인 2026-12-17) 의 구현 순서대로. cli-harness-implementer (`installer/tweak.mjs`), `oxy-tui` 는 바꾸지 않음. 자동 검증: 단위 + `bash tests/installer-sandbox.sh` (줄 입력 번호를 먼저 고쳐 같은 커밋). 실측: `.claude/skills/oxygen-tui/references/verification.md` 의 캡처 (mintty 80×24 · WT) [승인 필요: 사용자 화면].
9. `background` 의 `service` · `timeout` 인자 (D3) — skill-evaluator. before / after 측정 (P · N · G), 서비스 명령에 `service: true` 를 쓰는지 · 유한 작업에 쓰지 않는지 [승인 필요: 과금 LLM, 요청 수 · 토큰을 미리 알림].
10. LLM · MCP 값 (§5, D6 · D7) — cli-harness-implementer. 확인: 단위 (`render-config` 가 `httpIdleTimeoutMs` 를 씀, `dbhubToml` 이 `query_timeout` 을, `mcp.json` 이 `timeout` 을 씀, 안쪽 < 바깥쪽) + `bash tests/installer-sandbox.sh`. 실측: E2E DB(`tests/e2e-db-setup.mjs`)에서 긴 조회가 `query_timeout` 에 끊김 (Q4).
11. 비대화형 작업 대기 (§5, D14) — cli-harness-implementer (`agent/extensions/oxy-jobs/index.ts:363` 과 머리 주석 `:13`, `docs/guide.md:315` 의 `기본 30분`). 대기 기본은 `sweep.ts` 의 subagent 한도(`agentMaxMs`: `OXY_SUBAGENT_MAX_MS`, 없으면 `OXY_SUBAGENT_MAX_MINUTES` 분, 기본 60)와 같은 값에서 한 곳으로 구해 + 5분, `OXY_JOBS_WAIT_MS` 가 있으면 그 값. 단계 8 과 파일이 겹치지 않아 따로 둔다: 6b · 7b 가 `index.ts` 를 고치는 동안에는 넘기지 않는다. 자동 검증: 단위 (새 시험: 기본 65분 · `OXY_SUBAGENT_MAX_MINUTES=120` 이면 125분 · `OXY_JOBS_WAIT_MS` 가 먼저 · 대기 > subagent 한도 — 고치기 전 30분이라 실패) + `docs/dev-process.md` §6 의 `agent/extensions/**` 줄 (E2E · 타입 · 계약) + 위생. 화면 변화 없음, 승인 지점 없음.

완료 조건: 모든 단계 + 마무리 실측 — 대화형 pi + mock 에서 background 작업과 subagent 를 띄운 채 창을 닫고 (Q7) 새 세션을 열어 남은 프로세스 0개 · 회수 알림 한 줄 [승인 필요: 사용자 화면], 설치본 반영은 따로 [승인 필요: 실제 설치본].

## 9. 범위 밖

- Windows Job Object (OS 가 트리 정리를 보장): 생각했고 고르지 않았다. Node 에서 쓰려면 네이티브 코드나 외부 npm 패키지가 필요하다 (외부 npm 금지, 저장소에 바이너리 금지). `oxy-tui`(Rust)는 화면만 그리고 읽으므로(`project-constraints.md` §Workspaces) 프로세스 관리를 맡길 수 없다. pi 가 띄운 프로세스는 pi 가 Job 에 넣지 않으므로 extension 쪽 Job 으로는 기본 `bash` 도구도 덮지 못한다.
- Claude Code 세션의 셸 · 에이전트.
- 이름 · 패턴으로 남은 프로세스를 찾아 끝내는 것 (§2 원칙 1).
- 사용자가 pi 밖에서 띄운 프로세스.

## 10. 정한 것 (사용자, 2026-12-16: 모두 권장안, 머리의 결정된 사항)

- D1 foreground `bash` 기본 제한 — (a) 기본 120초, 모델은 600초까지 (b) 기본 없음, 모델이 준 값만 600초 상한으로 자름 (c) 지금처럼 없음.
  권장 (a): 행이 가장 자주 생기는 곳이 기본 도구이고 지금은 아무 제한이 없다 (F14). 값은 단계 1 분포로 고친다.
- D2 총 시간 한도의 기본 — (a) 켬 (background 유한 60분 · subagent 60분) (b) 끔: 알림만 하고 Tweak 에서 켬.
  권장 (a): 멈춘 작업이 슬롯을 영원히 쥐는 것(F9)을 막는다. 단 background 는 D3 이 생기기 전까지 한도를 두지 않는다 (§5).
- D3 `background` 에 `service` · `timeout` 인자 — (a) 더함 (단계 9, 과금 측정 승인) (b) 더하지 않음: background 는 무출력 알림만, 총 시간 한도 없음.
  권장 (a), 측정 전까지는 (b) 처럼 동작: 서버와 유한 작업을 가려야 유한 작업에만 한도를 둘 수 있다.
- D4 단계 나눔 — (a) A 먼저(화면 변화 없음), B 는 A 완료 뒤 캡처와 함께 (b) 한 번에.
  권장 (a): A 는 화면 · 모델이 읽는 글을 바꾸지 않아 승인 지점이 없다.
- D5 신원 판정 — (a) 기록 시각과 생성 시각 비교, 생성 시각은 의심될 때만 조회 (§3.1) (b) 띄울 때마다 생성 시각을 조회해 기록.
  권장 (a): 띄울 때 비용이 없고(조회 약 1초), 판정 결과는 같다.
- D6 LLM 첫 토큰 · 스트림 제한 — (a) pi 의 `httpIdleTimeoutMs` 하나를 쓰고 값은 지금 기본 300초 (`render-config` 가 명시적으로 씀) (b) 첫 토큰 · 스트림 끊김을 extension 이 따로 잼 (c) 손대지 않음.
  권장 (a): pi 1.5.0 에 이미 있고 둘을 나눌 근거(측정)가 없다. vLLM 대기열이 길 때 헤더가 늦게 오는지는 단계 1 · 실측으로 본다.
- D7 MCP 제한 — (a) `dbhub.toml` 에 `query_timeout = 50` (승인 때 55, 2026-12-17 사용자 승인으로 50 — 머리말 참고), `mcp.json` dbhub 에 `timeout = 60` 을 고정으로 씀 (연결별 조정은 나중) (b) 연결 편집에서 연결마다 (c) 손대지 않음.
  권장 (a): 화면 변화 없이 안쪽 < 바깥쪽을 지킨다.
- D8 작업이 끝났는데 남은 손자 — (a) 보고만 (b) 끝냄.
  권장 (a): 일부러 띄운 서버가 있다 (§2 원칙 2).
- D9 작업 로그 상한 — (a) 작업마다 20 MB, 넘으면 앞을 잘라 뒤 10 MB 남김 (b) 없음 (지금).
  권장 (a). 값은 단계 1 에서 로그 크기 분포를 함께 보고 고친다.
- D10 창을 닫을 때 (Q7 이 "shutdown 없이 끝남" 이면) — (a) `oxy-jobs` 가 Windows `SIGHUP` 에서 바로 `stopAll` (MSYS 그룹 kill 만, `Get-CimInstance` 없이) (b) 다음 세션의 회수(§3.2)에만 맡김.
  권장: Q7 실측 뒤 정한다. Windows 는 창을 닫은 뒤 약 10초 안에 프로세스를 끝내므로 (a) 는 빠른 경로만 쓸 수 있다.
- D11 비 Windows 중지 (F18) — (a) 범위 밖, 지금대로 (b) 프로세스 그룹으로 띄워 그룹 전체를 끝냄.
  권장 (a): 대상 환경이 아니고 시험은 Windows 에서 돈다.
- 범위 밖 확인: Windows Job Object 를 쓰지 않는 것 (§9) 을 사용자가 확인한다. 확인함 (2026-12-16).
- D14 비대화형 작업 대기 (`OXY_JOBS_WAIT_MS`, 사용자 2026-12-17, 머리의 결정된 사항) — 정함 (a) "대기를 65분으로 늘림 (Recommended)": 기본을 subagent 총 시간 한도 + 5분으로 (기본 60분이면 65분, Tweak `subagent 실행 시간 제한` 을 따라감), `OXY_JOBS_WAIT_MS` 를 직접 주면 그 값.
  이유: 지금 기본 30분은 subagent 한도 60분보다 짧아, `pi -p` 가 subagent 를 기다리다 먼저 포기한다 (원칙 3 이 거꾸로). 구현은 단계 11.
  알려진 한계 (기록, 고르지 않은 것 아님): 대기는 남은 작업 전체에 하나다. bash 작업(서버 등, 총 시간 한도 없음 D3)만 남아도 65분을 기다린다 (지금 30분). subagent 한도는 슬롯 대기 뒤부터 세므로 슬롯을 5분 넘게 기다린 subagent 는 대기보다 늦게 끝날 수 있다.

## 11. 정할 것

- 없음. D10 은 "Q7 실측 뒤 정함" 으로 정했다: Q7 결과가 나오면 (a) · (b) 를 사용자에게 묻는다. 그 전까지 동작은 (b) 와 같아 앞 단계에 영향이 없다.
