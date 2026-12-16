# 진행판

명세마다 지금 상태 · 막힌 이유 · 다음 할 일을 한곳에서 본다. 상태 이름과 전이 조건은 [개발 과정 명세](dev-process.md) §2, 고치는 사람은 §3 (부모만).

명세 상태: `초안` · `승인` · `구현` · `검증` · `완료` · `보류`. 단계 상태: `예정` · `구현` · `검증` · `완료`.
검사: `./runtime/node/node.exe tests/board-check.mjs` (`just hygiene` · `just test` 에 들어 있다).

## 명세

| ID | 명세 | 상태 | 대기 | 다음 (담당) | 승인 | 커밋 | 설치본 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `monitor` | `docs/monitor-spec.md` 모니터 pane · 하단 바 | 검증 | 부모: `monitor/4` 캡처 기록 | 기록이 있으면 §5 에 적고 `완료`, 없으면 tuicap 캡처 (cli-oxy-tui-implementer) | 2026-11-12 | fc5fee7 b141f3c a3a689b ca8dd05 3a8d810 e6d8475 46a5128 b2b1033 f2b2878 | 기록 없음 |
| `llm-conn` | `docs/tui-spec.md` §11 LLM 연결 · 작업 수준 | 구현 | – | `llm-conn/3` 회귀 테스트 먼저 (부모) | 기록 없음 | a78dcae b2b1033 | 2026-11-12 (연결 편집으로 `dropParams` 보정) |
| `anthropic-ws` | `docs/tui-spec.md` §11 "Anthropic 워크스페이스" | 검증 | 사용자: 실제 조직 키 · 설치본 반영 승인 | 키가 생기면 `anthropic-ws/1` `anthropic-ws/2` 실측 (부모) | 2026-11-12 | c424194 | 2026-11-13 (`oxygen-pi-20261113.zip`) |
| `flow-session` | `docs/flow-spec.md` oxy-flow 세션 단위 기록 (사후 명세) | 검증 | 사용자: 과금 실측 요청 (`flow-session/3`) | 요청이 오면 `/3` 설치본의 하이쿠 키로 (부모) | 2026-11-12 | acd4aac | 2026-11-13 (`oxygen-pi-20261113.zip`) |
| `monitor-tui` | `docs/monitor-tui-spec.md` 모니터 화면 개편 (Ratatui) · 실시간 활동 | 완료 | – | 없음 (flow · jobs 화면은 `flow-view` · `jobs-view` 가 이어 바꿨다) | 2026-11-12 | 96de47e d5e23e7 2de77ce d096c67 f9ce774 5271186 | 2026-11-13 (`oxygen-pi-20261113.zip`) |
| `flow-view` | `docs/flow-view-spec.md` flow 모니터 구성 개편 (Current · Next · Overall) · Tokyo Night | 완료 | – | 없음 | 2026-11-13 | f8b4b5c 4ce6514 | 2026-11-13 (`oxygen-pi-20261113.zip`, oxy-tui 0.3.0) |
| `jobs-view` | `docs/jobs-view-spec.md` Job Monitor 구성 개편 (Main · Sub Context, subagent 의 셸) | 완료 | – | 없음. 후속: 업데이트가 WT 프로필을 다시 쓰지 않음 (아래 메모) | 2026-11-13 | f8b4b5c 4ce6514 | 2026-11-13 (`oxygen-pi-20261113.zip`, oxy-tui 0.3.0) |
| `tui-fix` | `docs/tui-spec.md` §10 업데이트가 등록 항목을 다시 씀 · §6 값 열의 경로 | 검증 | 사용자: 커밋 · 다음 번들에 반영 | 커밋 후 다음 번들 · 설치본 업데이트 때 반영 (부모) | 2026-11-13 | – | 안 됨 |
| `skill-combo` | `docs/skill-combo-spec.md` 여러 skill 상황 시험 · CI 계획 | 보류 | 사용자: CI 적용 시점 (지금은 로컬에서만) | CI 를 적용하기로 하면 `ci/github-workflows/` 를 `.github/workflows/` 로 (부모) | 2026-11-13 | af5bdfa 2b5bbe3 4708a58 | 해당 없음 |
| `skill-eval` | `tests/skill-eval/README.md` · `.claude/agents/skill-evaluator.md` 확정 사항 | 검증 | 부모: 다음 실제 Haiku 세션 기록으로 개선 확인 | 2026-11-14 Claude Haiku 5.5 측정 · 반영 (선택 P · N · G 66→70/72, habit suite: http skill 2/4→4/4 · hurl 2/4→4/4 · curl 17→5). 2026-11-20 `gitlab-workflow` 본문 `glab api --jq` 수정 측정: 선택 #11 · #12 · #14 3/3 (기준선과 같음), 사용 3/3 (고치기 전 본문 0/3), `tests/skill-eval/results-claude-usage.json`. 남은 것: hurl 재실행 시 폼 POST 중복 경고 · edit 전 read 강화 (사용자 결정). Groq `skill-eval/1` 은 13/28 에서 보류 (skill-evaluator) | 2026-11-14 | eed08b1 751a808 b2b1033 2b59f43 | 2026-11-15 |
| `agents` | `.claude/agents/skill-evaluator.md` · `.claude/agents/harness-engineer.md` · `.claude/skills/oxygen-tui/SKILL.md` 보고 · 검증 | 검증 | – | 다음 위임 한 번에서 새 보고 항목이 지켜지는지 확인 (부모) | 2026-11-12 | 안 됨 | 해당 없음 |
| `dev-process` | `docs/dev-process.md` · 이 진행판 · `.claude/rules/project-constraints.md` | 검증 | – | 다음 위임 한 번을 이 진행판으로 기록해 보고 `완료` (부모) | 2026-11-12 | 안 됨 | 해당 없음 |
| `pi-tui` | `docs/pi-tui-spec.md` oxygen-pi-tui (pi 헤더 · 메시지창 · 입력창 · 푸터, 도구 출력 구조화, D2Coding) | 검증 | 사용자: 웰컴 카드 · 화면 캡처 확인. 9단계(실제 LLM)는 사용자가 보류 | 사용자 확인 뒤 `완료` (부모) | 2026-11-13 | eb18916 725d786 | 2026-11-13 (저장소 폴더로 업데이트, oxy-tui 0.4.0) |
| `ui-unify` | `docs/ui-unify-spec.md` 하단 바 · 모니터 디자인 일체화 · Oxygen 테마 (Tokyo Night 대체) | 검증 | 사용자: 릴리스 반영 뒤 화면 확인 | 확인되면 `완료` (부모) | 2026-11-13 | eb18916 725d786 | 2026-11-13 (oxy-tui 0.4.0) |
| `flow-rollback` | `docs/flow-rollback-spec.md` Completed Flow · Task 단위 롤백 · 그림자 저장소 (Before Commit Task 대체) | 검증 | 사용자: 모니터 pane 에서 r · u 화면 확인 | 확인되면 `완료` (부모). 실제 Haiku 로 4단계 확인함 | 2026-11-14 | cfec477 16ee6b8 6500822 09d1780 4593e19 | 2026-11-14 |
| `rate-limit` | `docs/rate-limit-spec.md` 연결별 RPM · TPM 한도 대기 (프로세스 공유, 푸터 · Flow Monitor 표시) | 검증 | 사용자: 실제 vLLM 에서 한도를 걸어 화면 확인 | 확인되면 `완료` (부모) | 2026-11-14 | 67e8b3c dc4d55d 3ebf058 0a79c01 | 2026-11-14 |
| `upgrade-check` | `docs/upgrade-check-spec.md` 구성요소 업데이트 검증 (영향 표 · pi 계약 · 타입 · 도구 확인 · `just upgrade-check`) | 완료 | – | 없음 (ast-grep 0.51.3 은 사용자 결정으로 유지, 2026-11-20) | 2026-11-20 | 0cf12e7 | 해당 없음 |
| `pi-upgrade` | `docs/upgrade-check-spec.md` §8 pi 단독 업데이트의 빈틈 (Node 요구 버전 · 도구 이름 검사, 설치본 npm 폴더 바꿔 넣기) | 완료 | – | 없음 | 2026-12-14 | a6ce653 | 해당 없음 |
| `job-lifecycle` | `docs/job-lifecycle-spec.md` 작업 수명 관리 (비정상 종료 뒤 남은 셸 · subagent 회수, 작업 유형별 시간 제한) | 구현 | – | 단계 A 커밋 (47963f7). 단계 B: `/6` · `/7` (6a · 7a) · `/10` 완료 (리뷰 WARNING 0 HIGH → 지적 고침, 2026-12-17 커밋). 다음: `/6b` · `/7b` · `/8` 은 화면 승인, `/9` 는 과금 승인 대기. 미승인 승인 지점: 단계 5 · 9 실제 모델 (과금 LLM, 크레딧 없음) · 단계 7 · 8 · 마무리 실측의 사용자 화면 캡처 · 설치본 반영 | 2026-12-16 | 안 됨 | 안 됨 |

## 단계

| 단계 | 내용 | 상태 | 자동 검증 | 실측 | 증거 |
| --- | --- | --- | --- | --- | --- |
| `monitor/1` | oxy-jobs 상태 파일 · 요청 (§3) | 완료 | 단위 · `tests/rpc-jobs.mjs` (커밋 당시, 결과 줄 기록 없음) | 확인 방법이 자동 검증 | fc5fee7 |
| `monitor/2` | oxy-flow 계획 · `flow_plan` (§4) | 완료 | 단위 (커밋 당시) | Groq qwen3.8-27b 가 계획을 쓰고 커밋 뒤 done 으로 바꿈 | b141f3c `docs/monitor-spec.md` §4 |
| `monitor/3` | pane 관리 (§1) | 완료 | 단위 (psmux `-L oxytest-<pid>`) | psmux `list-panes` 로 위치 · 크기, 세션이 남지 않음 | a3a689b `docs/monitor-spec.md` §1 §6 |
| `monitor/4` | 모니터 jobs · flow 화면 (§5) | 검증 | 단위 (view 23 · 30 · 60칸) | 부족: §7 이 요구한 mintty 80×24 캡처의 날짜 · 경로가 없음 (§5 에 mintty 관찰만) | ca8dd05 |
| `monitor/5` | 하단 바 · 클릭 (§2) | 완료 | 단위 | mintty 창 클릭, WT 실제 커서 클릭 (2026-11-12) | 3a8d810 f2b2878 `docs/monitor-spec.md` §2 |
| `monitor/r` | 마무리: `-p` 세션 넘기기 · 손자 프로세스 · eval 복구 · WT 마우스 | 완료 | E2E (`-p -c` 50% 이상, subagent 중지 후 손자 sleep 없음) | WT 실제 클릭 | e6d8475 46a5128 b2b1033 f2b2878 |
| `llm-conn/1` | 연결 여러 개 · 작업 수준 · DPAPI 키 | 완료 | 단위 · E2E · 설치 흐름 (커밋 당시) | `oxy-claude` 등록 · 요청 형식, DPAPI 복호화 시간 (2026-11-12) | a78dcae `docs/tui-spec.md` §11 |
| `llm-conn/2` | 설치본 반영 후 상태 점검 | 검증 | 해당 없음 (실측만) | 실패 (2026-11-12): 설치본 `verify.sh` FAIL, Groq 가 `top_k` 거부. 원인: 구현 결함. 설치본은 Tweak 연결 편집으로 `dropParams` 4개 저장 (부모). 보정 뒤 `verify.sh` 다시 실행한 기록 없음 | a78dcae |
| `llm-conn/3` | 예전 `oxy.env` 를 옮길 때(`migrateLegacy`) 확장 파라미터 판정 | 예정 | 회귀 테스트 후보: mock 의 `MOCK_STRICT_PARAMS=top_k` 로 예전 `oxy.env` 를 옮긴 연결이 `dropParams` 를 갖는지 (고치기 전 실패 확인) | – | – |
| `anthropic-ws/1` | `workspaceId` · 모든 요청의 헤더 · 오류 판정 (라이브러리 · oxy-llm) | 검증 | 단위 · E2E (커밋 당시, 부모 보고) | 안 함: 실제 조직 키 (대기, 저장소의 Claude 키는 401) | c424194 |
| `anthropic-ws/2` | 상태 점검 PASS · FAIL 줄 | 검증 | E2E (커밋 당시, 부모 보고) | 안 함: 실제 조직 키 (대기) | c424194 |
| `anthropic-ws/3` | 화면: 설치 LLM 단계 · Tweak 추가 · 편집 (결정 2건 반영) | 완료 | 단위 59 · Rust 18 · 설치 흐름 59 (tui-implementer 보고) | 캡처 `01-install-ws-list` · `14-install-review-summary` 를 부모가 확인 (2026-11-12) | c424194 `docs/tui-spec.md` §11 |
| `flow-session/1` | 작업 기록을 세션 단위로 (§1) | 검증 | 단위 · E2E (커밋 당시). 2026-11-12 harness-engineer 가 `just test` 로 다시 실행: 통과 (`dev-process/1` 행) | 대화형 pi 1.5.0 + mock LLM: 새로 시작 → 빈 기록, `/resume` → 되살림. 실제 LLM 아님 | acd4aac `docs/flow-spec.md` §1 |
| `flow-session/2` | 설치본 반영 | 완료 | 해당 없음 (실측만) | 2026-11-13 `oxygen-pi-20261113.zip` 으로 업데이트 (사용자 승인), `verify.sh` `FAIL 0` (`monitor-tui/6` 과 같은 업데이트) | acd4aac 5271186 |
| `flow-session/3` | 실제 Claude Haiku 로 compaction (D4 로 `monitor` 에서 옮김) | 예정 | E2E (mock compaction) | 안 함: 과금. 설치본의 하이쿠 키는 유효 (2026-11-13 `llm-check` PASS, 저장소의 키는 401) | – |
| `flow-session/4` | 보관 기록 최근 50개만 유지 (§1, F1) | 완료 | 단위 `# tests 60` `# pass 60` `# fail 0` (기준 `HEAD 4b3fb08 + 미커밋`, 2026-11-12 부모) | 자동 검증으로 대신 (명세 §2 4) | `docs/flow-spec.md` §1 |
| `monitor-tui/1` | 실시간 활동 내보내기 `live.json` (§2) | 완료 | 단위 `# tests 62` `# pass 62` `# fail 0` · E2E `E2E 통과` (`liveTool` · `liveIdle`), 기준 `HEAD fba92fc + 미커밋` (2026-11-13 부모) | 대화형 pi 1.5.0 + mock, psmux 100×30: tool → thinking → idle, 최근 이벤트 · `closed` (2026-11-13) | `docs/monitor-tui-spec.md` §2 |
| `monitor-tui/2` | 보기 모델 (§3) | 완료 | 단위 `# tests 64` `# pass 64` `# fail 0` (23 · 35칸 × 11 · 24줄), 기준 `HEAD 96de47e + 미커밋` (2026-11-13 부모) | 자동 검증으로 대신 (명세 §6 2) | `docs/monitor-tui-spec.md` §4 |
| `monitor-tui/3` | `oxy-tui` 모니터 모드 (§3 §4, tui-implementer) | 완료 | `just tui-test` `33 passed; 0 failed` · 단위 `# pass 66` `# fail 0` (부모가 다시 실행, 기준 `HEAD d5e23e7 + 미커밋`, 2026-11-13) | mintty 80×24 · 120×30 · WT 캡처, 설치 화면 경로 (2026-11-13) | `docs/monitor-tui-spec.md` §4 |
| `monitor-tui/4` | `monitor.ts` 연결 · 예전 화면 대체 (§4) | 완료 | 단위 `# tests 67` `# pass 67` `# fail 0` · E2E `E2E 통과` (새 검사 `liveHeartbeat`: 고치기 전 FAIL · 고친 뒤 PASS), 기준 `HEAD 2de77ce + 미커밋` (2026-11-13 부모) | 대화형 pi + mock, mintty 120×30 · 80×24 실시간 갱신, pi-tui 대체 화면 (2026-11-13) | `docs/monitor-tui-spec.md` §4 |
| `monitor-tui/5` | 실제 LLM 실측 (하이쿠, 사용자 요청) | 완료 | 단위 `# pass 68` `# fail 0` (새 시험 `writeAtomic` 동시 읽기: 고치기 전 FAIL · 고친 뒤 PASS) · E2E `E2E 통과`, 기준 `HEAD d096c67 + 미커밋` (2026-11-13 부모) | 대화형 pi + claude-haiku-5-5, mintty 120×30 · 80×24: 계획 · 편집 · background · 커밋을 모니터가 따라감, 고친 뒤 실패 도구 0 (2026-11-13) | `docs/monitor-tui-spec.md` §4 |
| `monitor-tui/6` | `oxy-tui` 릴리스 · 번들 · 설치본 (승인 필요) | 완료 | 릴리스 워크플로 `oxy-tui-v0.2.0` 성공 (cargo test 33 통과), sha256 `ef141d11…547d47` 를 `manifest/tools.lock.tsv` 에 고정, 받은 exe 로 단위 `# pass 68` `# fail 0` (2026-11-13 부모) | 설치본 업데이트 후 `verify.sh` `PASS 47 / WARN 1 / FAIL 0` (WARN 은 SQLcl 미설치), 설치본 pi 에서 `/monitor flow` 가 oxy-tui 0.2.0 으로 열림 (2026-11-13) | 5271186 `docs/monitor-tui-spec.md` |
| `flow-view/1` | 걸린 시간 기록 (§3) | 완료 | 단위 `# pass 69` `# fail 0` (새 시험 "oxy-flow 걸린 시간") · E2E `E2E 통과` (새 검사 "flow 계획: 걸린 시간 기록"), 기준 `HEAD 4c0d4e8 + 미커밋` (2026-11-13 부모) | 자동 검증으로 대신 (명세 §5 1) | `docs/flow-view-spec.md` §3 |
| `flow-view/2` | 보기 모델 (§2) | 완료 | 단위 `# pass 69` `# fail 0` (flow 보기 모델 · 키 처리 시험을 새 구성으로, 23 · 35칸 × 11 · 15 · 24줄), 예시 모델 `tests/fixtures/monitor` 다시 만듦, 기준 `HEAD 4c0d4e8 + 미커밋` (2026-11-13 부모) | 자동 검증으로 대신 (명세 §5 2). 지금 exe(0.2.0)로 그린 글자 화면 확인 | `docs/flow-view-spec.md` §2 |
| `flow-view/3` | `oxy-tui` 그리기 · 모니터 팔레트 (tui-implementer) | 완료 | `just tui-test` `37 passed; 0 failed` · 단위 `# pass 70` `# fail 0` (부모가 다시 실행, 기준 `HEAD 4c0d4e8 + 미커밋`, 2026-11-13) | mintty 80×24 · 120×30 (기본 · tokyo-night) · WT 캡처, `◀` 1칸 확인 (2026-11-13) | `docs/flow-view-spec.md` §5 |
| `flow-view/4` | Tokyo Night 반입 · 적용 | 완료 | 단위 `# pass 70` · E2E `E2E 통과` · `tests/installer-sandbox.sh` 통과 (새 검사 WT 색 구성), 기준 `HEAD 4c0d4e8 + 미커밋` (2026-11-13 부모) | fetch 로 테마를 받아 configure 가 `theme: tokyo-night` 를 씀, 실제 pi 가 tokyo-night 로 뜸 (5단계와 함께, 2026-11-13) | `docs/flow-view-spec.md` §5 |
| `flow-view/5` | 실제 LLM 실측 (하이쿠) | 완료 | 해당 없음 (실측만) | 대화형 pi + claude-haiku-5-5, mintty 120×30 · 80×24: 2단 계획 · background · 커밋을 Current · Next · Overall 이 따라감, 걸린 시간, 실패 도구 0 (2026-11-13) | `docs/flow-view-spec.md` §5 |
| `flow-view/6` | `oxy-tui` 릴리스 · 번들 · 설치본 (승인 필요) | 완료 | 릴리스 워크플로 `oxy-tui-v0.3.0` 성공, sha256 `20e22ba9…228fbf` 를 `manifest/tools.lock.tsv` 에 고정, 받은 exe 로 단위 `# pass 72` `# fail 0` (2026-11-13 부모) | 설치본 업데이트 후 `verify.sh` `PASS 47 / WARN 1 / FAIL 0` (WARN 은 SQLcl 미설치), 설치본 pi 의 테마 tokyo-night, `/monitor flow` · `/monitor jobs` 가 Flow Monitor · Job Monitor 로 열림, WT 프로필은 업데이트가 다시 쓰지 않아 부모가 설치본 코드로 다시 씀 (2026-11-13) | 4ce6514 `docs/flow-view-spec.md` |
| `jobs-view/1` | subagent 의 셸 내보내기 (§3) | 완료 | 단위 `# pass 71` (새 시험 subagent 의 실행 폴더) · E2E `E2E 통과` (새 검사 subState · subStop · subDone), 기준 `HEAD 4c0d4e8 + 미커밋` (2026-11-13 부모) | 자동 검증으로 대신 (명세 §4 1), 실제 LLM 은 4단계 | `docs/jobs-view-spec.md` §3 |
| `jobs-view/2` | 보기 모델 · 키 처리 (§2) | 완료 | 단위 `# pass 71` `# fail 0` (Job Monitor 보기 모델 · 키 처리 시험을 새 구성으로), 예시 모델 `jobs-sub` · `jobs-popup` 추가, 기준 `HEAD 4c0d4e8 + 미커밋` (2026-11-13 부모) | 지금 exe(0.3.0 로컬)로 그린 글자 화면 확인, 빈 영역 `-` 가운데 | `docs/jobs-view-spec.md` §2 |
| `jobs-view/3` | 화면 프로그램: 팝업 · 배지 · ←→ (tui-implementer) | 완료 | `just tui-test` `45 passed; 0 failed` · 단위 `# pass 72` · `tests/installer-sandbox.sh` 통과 (부모가 다시 실행, 기준 `HEAD 4c0d4e8 + 미커밋`, 2026-11-13) | mintty 80×24 · 120×30 (tokyo-night · 기본) · WT 팝업 캡처 (2026-11-13) | `docs/jobs-view-spec.md` §4 |
| `jobs-view/4` | 실제 LLM 실측 (하이쿠) | 완료 | 해당 없음 (실측만) | 대화형 pi + claude-haiku-5-5, mintty 120×30: worker 의 셸 표시 · subagent 화면 · 팝업으로 그 셸만 중지 · 빈 영역 `-`, 모니터 pane 이 닫히던 결함을 찾아 고침 (2026-11-13) | `docs/jobs-view-spec.md` §4 |
| `jobs-view/5` | 릴리스 · 번들 · 설치본 (`flow-view/6` 과 함께, 승인 필요) | 완료 | 릴리스 워크플로 `oxy-tui-v0.3.0` 성공, sha256 `20e22ba9…228fbf` 를 `manifest/tools.lock.tsv` 에 고정, 받은 exe 로 단위 `# pass 72` `# fail 0` (2026-11-13 부모) | 설치본 업데이트 후 `verify.sh` `PASS 47 / WARN 1 / FAIL 0` (WARN 은 SQLcl 미설치), 설치본 pi 의 테마 tokyo-night, `/monitor flow` · `/monitor jobs` 가 Flow Monitor · Job Monitor 로 열림, WT 프로필은 업데이트가 다시 쓰지 않아 부모가 설치본 코드로 다시 씀 (2026-11-13) | 4ce6514 `docs/jobs-view-spec.md` |
| `tui-fix/1` | 업데이트가 등록된 WT 프로필 · 바로가기를 다시 씀 (§10) | 완료 | `tests/installer-sandbox.sh` 통과 (새 검사 6개: 낡게 만든 WT 조각 · 바로가기가 업데이트로 돌아옴, 등록하지 않은 바로가기는 만들지 않음, 기록된 셸) · 단위 `# pass 72` (부모가 다시 실행, 2026-11-13) | mintty 80×24 업데이트 화면 캡처 (작업 줄 두 개, tui-implementer 2026-11-13) | `docs/tui-spec.md` §10 |
| `tui-fix/2` | 점검 화면 `번들 구성요소` 줄: 설명을 경로 앞에 (§6) | 완료 | `tests/installer-sandbox.sh` 통과 (2026-11-13) | mintty 80×24 점검 화면 캡처: `필수 5개 확인 · C:\Users\…\workspace\oxygen-pi-system` (2026-11-13) | `docs/tui-spec.md` §6 |
| `skill-combo/1` | combo 시나리오 · 기록 (§2 §3) | 완료 | LLM 없이 판정 검사: 손대지 않은 자료 4 FAIL · 정답 4 PASS (2026-11-13 부모) | claude-haiku-5-5 두 번 (`combo-r1` · `combo-r2`), 합격 1/4 · 1/4, SKILL.md 읽음 0 (2026-11-13) | `docs/skill-combo-spec.md` §5 |
| `skill-combo/2` | `report.mjs --gate` · `run.mjs --key-env` · `--hide` (§4) | 완료 | 단위 `CI 판정` 시험 (`gate.mjs`), 기준 `HEAD af5bdfa + 미커밋` (2026-11-13 부모) | Python 을 숨긴 하이쿠 `hide-r1`: 합격 2/4 → `baseline-combo.json`. `--key-env` 는 CI 첫 실행에서 확인 (2026-11-13) | `docs/skill-combo-spec.md` §5 |
| `skill-combo/3` | `ci.yml` (mock 시험) | 완료 | GitHub Actions run 43363974266 성공: 구성요소 받기 · 위생 · 단위 · E2E · Rust (2026-11-13). 첫 실행에서 E2E 의 skill 읽기 검사가 선택 구성요소(SQLcl) skill 에 기대어 실패 → find-code 로 바꿈 | 해당 없음 (CI) | 40e3126 (2026-11-13 보류: `ci/github-workflows/` 로 옮김) |
| `skill-combo/4` | `skill-eval.yml` (하이쿠) | 예정 | workflow 작성 (2b5bbe3) 뒤 CI 보류로 `ci/github-workflows/` 로 옮김, 한 번도 실행하지 않음 | – | – |
| `skill-combo/5` | skill 튜닝 (C0, skill-evaluator) · 측정 결함 수정 | 완료 | 단위 frontmatter 시험 · `CI 판정` 시험, `just unit` 통과 (2026-11-13) | 하이쿠: before 합격 2/4 → after 3/4 → 측정 결함 수정 뒤 `v2` 4/4 · 4/4, 기본 suite 8/8 유지 (2026-11-13) | `docs/skill-combo-spec.md` §5 |
| `skill-eval/1` | before 기준선 28문장 | 구현 | 해당 없음 (실측만) | 13 / 28 (Groq qwen/qwen3.8-27b, 한도로 중단). 13개 통과, #6 은 모델 오류 | 751a808 `tests/skill-eval/README.md` |
| `skill-eval/2` | after 후보 측정 | 예정 | – | – | – |
| `skill-eval/3` | 반영 (P · N · G 어느 것도 나빠지지 않을 때) + SKILL.md frontmatter 단위 테스트 | 예정 | – | – | – |
| `agents/1` | 세 정의의 검증 명령 · 보고 항목 (A10 ~ A12) | 검증 | 위생 · 진행판 검사 통과 (2026-11-12) | – | `.claude/agents/harness-engineer.md` |
| `dev-process/1` | §8 적용 (A1 ~ A15) | 검증 | `just test` (2026-11-12, 작업 트리 = `HEAD acd4aac` + 미커밋): 결과는 메모 | 새 E2E 표식이 다른 실행의 sleep 을 죽이지 않음 (메모) | `docs/dev-process.md` §8 |
| `pi-tui/1` | 골격 · 사실 확인 F1–F4 (§1 §2), 이 PC 에 D2Coding (승인됨) | 완료 | 단위 `# tests 76` `# pass 76` `# fail 0` (새 시험 2개: 배치 · 기호/색/설정), 기준 `HEAD 6d54d6e + 미커밋` (2026-11-13 부모) | 시험용 extension 으로 F1–F4 확인, mintty 80×24 D2Coding PNG (psmux 안), `/oxygen-pi-tui off` 저장 확인. WT 는 8단계 (2026-11-13) | `docs/pi-tui-spec.md` §1 |
| `pi-tui/2` | 입력창 · 푸터 (§5 §6) | 완료 | 단위 `# tests 77` `# pass 77` `# fail 0` (새 시험: 테두리 폭 · 줄이는 순서 · 50/85% · 상태 순서 · 긴 폴더), 기준 `HEAD 6d54d6e + 미커밋` (2026-11-13 부모) | mock pi: psmux 밖 · 안 80×24, 56×24, 작업 중 · bash 모드 · 백그라운드 작업, mintty D2Coding PNG 2장. 실측으로 푸터 규칙 2개 고침 (긴 폴더, 바는 psmux 밖에도 있음) (2026-11-13) | `docs/pi-tui-spec.md` §5 §6 |
| `pi-tui/3` | 도구 줄 공통 틀 · bash/read/edit/write 요약 (§4 §7.4) | 완료 | 단위 `# tests 78` `# pass 78` `# fail 0` (새 시험: 첫 줄 · 접힘 · bash 결과 글 · read 범위 · diff), 기준 `HEAD 6d54d6e + 미커밋` (2026-11-13 부모) | mock `tui-tools` 접힘 · 펼침, mintty D2Coding PNG (2026-11-13) | `docs/pi-tui-spec.md` §4 |
| `pi-tui/4` | `grep` 구조화 (§7.1) | 완료 | 단위 `# tests 79` (새 시험: 결과 글 · 겹친 문맥 · 강조 · 접힘/펼침 · 좁은 경로), 기준 `HEAD 6d54d6e + 미커밋` (2026-11-13 부모) | mock `tui-grep` 80×24 · 56×24 · 펼침, mintty D2Coding PNG 2장. 실측으로 긴 경로가 시간을 가리는 문제 고침 (2026-11-13) | `docs/pi-tui-spec.md` §7.1 |
| `pi-tui/5` | `bash` 안의 `fd` · `rg` (§7.2 §7.3) | 완료 | 단위 `# tests 80` `# pass 80` `# fail 0` (새 시험: 명령 알아보기 17가지 · 폴더 묶음 · rg 출력 · 결과 없음), 기준 `HEAD 6d54d6e + 미커밋` (2026-11-13 부모) | mock `tui-search` 80×24 · 펼침, mintty D2Coding PNG. 실측으로 `cd <긴 경로>` 줄임 · 한글 회색 없앰 (2026-11-13) | `docs/pi-tui-spec.md` §7.2 §7.3 |
| `pi-tui/6` | 헤더(웰컴 카드) · 작업 표시 · 생각 라벨 (§3 §4) | 검증 | 단위 `# tests 81` `# pass 81` `# fail 0` (웰컴 카드: 30–160칸 폭 · 배너 64칸부터 · 오른쪽 열 100칸부터 · ASCII), 기준 `HEAD 6d54d6e + 미커밋` (2026-11-13 부모) | mock pi mintty 80×24 · 56×24 D2Coding PNG. 사용자가 2줄 헤더를 웰컴 카드로 바꾸라고 함 → 다시 구현. 사용자 확인 대기 · 생각 라벨은 9단계 (2026-11-13) | `docs/pi-tui-spec.md` §3 |
| `pi-tui/7` | 글꼴 반입 (§8) | 완료 | `fetch-bundle.sh --only=d2coding` sha256 확인 · 세 파일, `package-bundle.sh --check` 통과, `tests/repo-hygiene.sh` 통과, 단위 `# pass 81` (2026-11-13 부모) | 해당 없음 (반입만) | `docs/pi-tui-spec.md` §8 |
| `pi-tui/8` | 글꼴 설치 · 터미널 적용 (§8, `docs/tui-spec.md` §12) | 완료 | 단위 `# tests 83` `# pass 83` `# fail 0` (부모가 다시 실행) · `just tui-test` `45 passed` · `tests/installer-sandbox.sh` PASS 73 (tui-implementer, 새 검사 8건) · 위생 통과, 기준 `HEAD 6d54d6e + 미커밋` (2026-11-13) | mintty 80×24 sandbox 설치 · 업데이트 · 업데이트 실패(`!`) · 제거 진행 캡처 (tui-implementer). 설치본 업데이트 2회 (2026-11-13): `글꼴 설치 (D2Coding)  이미 있음` (이 PC 는 1단계에서 직접 깐 글꼴이라 기록 없음), WT 프로필 `Oxygen / font=D2Coding`, `!` 노란색은 oxy-tui 0.4.0 | `docs/tui-spec.md` §12 |
| `pi-tui/9` | 실제 LLM 확인 (승인 필요: 과금 LLM) | 예정 | 사용자가 보류 (2026-11-13: "9단계는 나중에 생각하고") | – | – |
| `upgrade-check/1` | 영향 표 데이터 · lock 행 누락 테스트 (§2) | 완료 | 단위 `tests/unit-upgrade.test.mjs` (HEAD 47ae34e + 미커밋). jq 행을 지운 표에서 `영향 표에 없음: jq` | 확인 방법이 자동 검증 | `tests/upgrade-check/map.tsv` `tests/upgrade-check/map.mjs` |
| `upgrade-check/2` | pi 계약 검사 · E2E prompt-trim 검사 (§3 C1) | 완료 | `just contract` `pi 계약 검사 통과` · E2E `E2E 통과` (PASS 77) (HEAD 47ae34e + 미커밋) | 바꾼 복사본에서 `FAIL` 4 · 종료코드 1 (2026-11-20) | `tests/upgrade-check/pi-contract.mjs` `docs/upgrade-check-spec.md` §3 |
| `upgrade-check/3` | 타입 검사 `just typecheck` (§3 C2, D1) | 완료 | `타입 검사 통과` (typescript 7.0.2) · 단위 `# pass 108` `# fail 0` (HEAD 47ae34e + 미커밋) | 틀린 사용 파일에서 TS2769 · TS2551 (2026-11-20). 처음 오류 12개는 extension 타입 선언을 고쳐 없앰 | `tests/upgrade-check/tsconfig.json` `docs/upgrade-check-spec.md` §3 |
| `upgrade-check/4` | 도구 확인 (§3 C3) | 완료 | `bash tests/upgrade-check/tools.sh` 16개 도구 (HEAD 47ae34e + 미커밋): 처음 `FAIL glab: api --jq` → skill 수정 뒤 `도구 확인 통과` | 진짜 결함 1건: `gitlab-workflow` 의 `glab api --jq` (2026-11-20) | `tests/upgrade-check/tools.sh` `tests/upgrade-check/tool-usage.mjs` |
| `upgrade-check/5` | `just upgrade-check` · 통과 기록 · 번들링 막기 · 문서 (§4, D2 · D3) | 완료 | 단위 `# pass 15` (`tests/unit-upgrade.test.mjs`) · 위생 · 진행판 통과. `package-bundle.sh --check` 가 기록 없음으로 막고 `--force` 로 넘김 (2026-11-20) | 전체 실행 8개 검사 PASS (lock b60621db089c780f) · D4 ast-grep 0.51.3 시험: gate 막음 → `just upgrade-check` PASS → `package --check` 통과 (2026-11-20, `docs/upgrade-check-spec.md` §5) | `tests/upgrade-check/run.mjs` |
| `pi-upgrade/1` | Node 요구 버전 검사 (§8.2 C4, D2) | 완료 | `just contract` `pi 계약 검사 통과` · 단위 `# pass 19` `# fail 0` · `타입 검사 통과` · 위생 (HEAD 691af3d + 미커밋, 2026-12-14 부모) | engines `>=99.0.0` 임시 복사본에서 `FAIL` · 종료코드 1 (2026-12-14) | `tests/upgrade-check/pi-contract.mjs` `docs/upgrade-check-spec.md` §8.2 |
| `pi-upgrade/2` | 도구 이름 검사 (§8.3 C5) | 완료 | `just contract` `PASS 도구 이름 8개` · 단위 `# pass 19` `# fail 0` (HEAD 691af3d + 미커밋, 2026-12-14 부모) | `scout.md` 에 `search_web` 을 넣은 임시 폴더에서 `FAIL` · 종료코드 1 (2026-12-14) | `tests/upgrade-check/pi-contract.mjs` `docs/upgrade-check-spec.md` §8.3 |
| `pi-upgrade/3` | 설치본 업데이트에서 npm 패키지 폴더 바꿔 넣기 (§8.4, D1) | 완료 | 단위 `tests/unit-tui.test.mjs` `# pass 31` `# fail 0` (고치기 전 FAIL 확인) · `타입 검사 통과` · 위생 (HEAD 691af3d + 미커밋, 2026-12-14 부모). 설치 흐름 `설치 TUI 테스트 통과` (`just upgrade-check pi`, HEAD 7065150 + 미커밋, 2026-12-15 부모) | `PASS 업데이트: vendor/pi 를 바꿔 넣음 (예전 패키지 폴더 없음 · pi 실행)`. 고치기 전 FAIL 은 단위로만 (설치 흐름은 메모리 부족으로 중단) (2026-12-15) | `installer/system.mjs` `docs/upgrade-check-spec.md` §8.4 |
| `job-lifecycle/1` | 유형별 작업 시간 분포 수집 (§8 1, 결정 근거, 읽기만) | 완료 | 해당 없음 (실측만) | 기존 기록만 읽음 (2026-12-16, harness-engineer): 설치본 실행 폴더 23 · 작업 61, 저장소 5 · 0. 근거가 된 유형은 빌드 31건 (중앙값 35.9초 · 90% 1.6분 · 최대 26.1분) · 시험 14건 (최대 58.2초). 서버 9건 · subagent 6건 (모두 시작 직후 실패) · foreground bash 기록 없음 → 그 값은 시작값 그대로. `closed:false` 15/23 | `docs/job-lifecycle-spec.md` §5 |
| `job-lifecycle/2` | 프로세스 신원 판정 (§3.1) | 완료 | 단위 `# pass 123` `# fail 0` (새 시험 3개, 고치기 전 `expected: false, actual: true` FAIL 확인) · `E2E 통과` · `타입 검사 통과` · `pi 계약 검사 통과` · 위생 (HEAD a6ce653 + 미커밋, 2026-12-16 cli-harness-implementer, 부모가 `unit-extensions` `# pass 73` · 타입 다시 확인) | Q5: `Get-CimInstance` 한 번 약 0.9초 (pid 여럿 묶어도 0.93초), CIM 생성 시각과 node 시작 시각 차 61ms → 오차 2초로 충분 (2026-12-16) | `agent/extensions/_lib/proc.ts` (판정 4곳: `pruneRuns` · flow 락 · 모니터 · `oxy-rate`) |
| `job-lifecycle/3` | 비정상 종료 뒤 회수 · 충돌 시뮬레이션 (§3.2) | 완료 | 단위 `# pass 124` `# fail 0` · `E2E 통과` (82 PASS, 새 `회수:` 5개) · `타입 검사 통과` · `pi 계약 검사 통과` · 위생 (HEAD a6ce653 + 미커밋, 2026-12-16 cli-harness-implementer, 부모가 단위 · 타입 다시 확인) | 시뮬레이션 `OXY_E2E_ONLY=reclaim bash tests/e2e-mock.sh` (`tests/rpc-reclaim.mjs`): pi 만 `taskkill /F /PID` → 표식 sleep 남음 → 새 세션이 약 7초 뒤 회수 0개, 살아 있는 다른 실행은 그대로, `-p` 도 같음. 고치기 전 `"leaked":true,"reclaimed":false` FAIL 3 (2026-12-16). 하네스도 구현 담당이 씀 (부모 배정) | `agent/extensions/oxy-jobs/reclaim.ts` · `reclaim.json` |
| `job-lifecycle/4` | subagent 의 남은 작업 (§3.3, D12: 분리하지 않고 OS 종료 + 다음 세션 회수 · exit 훅) | 완료 | 단위 `# pass 124` `# fail 0` · `E2E 통과` (새 `subagent 회수` 4개) · `타입 검사 통과` · `pi 계약 검사 통과` · 위생 (HEAD a6ce653 + 미커밋, 2026-12-16 cli-harness-implementer, 부모가 단위 · 타입 다시 확인) | 시뮬레이션 `OXY_E2E_ONLY=orphan` (65초): 본 대화 pi 만 `taskkill /F /PID` → 자식 pi 즉시 없음, 표식 sleep 남음 → 새 세션 회수 약 7초 뒤 0개, `sub/` 기록 닫힘, 대화형 · `-p` 같음. Q6 확인 (libuv job). 분리 안은 고치기 전 FAIL 2 → 통과까지 확인했으나 사용자가 고르지 않음 (D12). exit 훅은 자동 시험 없음 (2026-12-16) | `agent/extensions/oxy-jobs/index.ts` exit 훅 · `tests/rpc-orphan.mjs` |
| `job-lifecycle/5` | foreground bash 기본 시간 제한 (§5, D1) · 손자 정리 (Q2, D13) | 완료 | 단위 `# pass 128` `# fail 0` (새 시험, 고치기 전 모듈 없음 FAIL) · `E2E 통과` (92 PASS) · `타입 검사 통과` · `pi 계약 검사 통과` (새 `bash 도구 다시 등록` 줄) · 위생 (HEAD a6ce653 + 미커밋, 2026-12-16 cli-harness-implementer, 부모가 단위 · 타입 · 계약 다시 확인) | mock E2E: 기본 → 3초 · 상한 9999 → 4초 · 낮은 값 2 → 2초에 끝남 + background 안내, 대화 기록에 넣은 `timeout` 없음, 표식 sleep 0개 (기본 · 상한 · 낮은 값), RPC 중단도 0개. 고침 파일을 빼면 1개씩 남아 FAIL (음성 대조). 한글 · 공백 경로의 pid 파일 접두사 동작 (부모, Git Bash). 안내 문구의 실제 모델 확인은 단계 9 (과금, 미승인) (2026-12-16) | `agent/extensions/oxy-bash-timeout.ts` · `oxy-bash-override.ts` · `_lib/fgbash.ts` |
| `job-lifecycle/6` | 6a 주기 점검 · 멈춤 알림 · 총 시간 한도 (§4 §5, 화면 변화 없는 부분) | 완료 | 단위 `# pass 152` `# fail 0` (새 시험 14개, 고치기 전 `ERR_MODULE_NOT_FOUND sweep.ts` FAIL) · `E2E 통과` (97 PASS, 새 `job_limits_section` 5개) · `타입 검사 통과` · `pi 계약 검사 통과` · 위생 (HEAD d5ebdd2 + 미커밋, 2026-12-16 cli-harness-implementer, 부모가 단위 · 타입 다시 확인) | mock E2E (`OXY_E2E_ONLY=joblimits`, 짧은 `_MS` 값): subagent 가 한도에서 `stopped` · 이유 `time limit` · 알림 한 번 · 표식 sleep 0개 · 작업 로그에 중지 줄, 조용한 background 는 알림 한 번만 받고 끝까지 돎. 의심 알림은 모델을 깨우지 않음 (`nextTurn`, 부모 결정: 작은 예산). 시간 한도 중지는 따로 알리지 않고 완료 알림에 이유 문장을 실음 (한 메시지, 모델 턴 한 번). -p 에서 모아 둔 알림은 내보낼 때 끝난 작업의 것을 버림 (E2E 음성 · 양성 한 쌍, 단위: 알림 길 · 점검 타이머 · 회수 알림 · 남은 프로세스 보고). 대화형 전달은 `createNotifier` 단위 시험으로 (index.ts 는 pi 패키지 없이 불러지지 않음). 알림 문구 실제 모델 확인 · 화면에 보이는 알림 줄 캡처는 안 함 (2026-12-16) | `agent/extensions/oxy-jobs/sweep.ts` `agent/extensions/oxy-jobs/index.ts` |
| `job-lifecycle/6b` | Job Monitor 멈춤 의심 배지 (§4) | 예정 | – | – | [승인 필요: 사용자 화면 캡처] |
| `job-lifecycle/7` | 7a 작업 로그 상한 (§4, D9) | 완료 | 단위 (로그 상한: 크기 · 첫 줄 · 꼬리 유지) · 위 6 과 같은 실행 (HEAD d5ebdd2 + 미커밋, 2026-12-16) | 단위로만: 상한을 넘으면 뒤 절반 + 첫 줄 `[oxy-jobs] log cut …`, 이후 쓰기 · `background output` 꼬리 그대로. 임시 파일에 쓰고 바꿔 넣으며 실패하면 원래 로그 유지 · 상한만큼 더 쌓인 뒤 재시도 (실패 주입 시험), 줄바꿈 없는 한글도 깨지지 않음 (U+FFFD 없음). 로그 쓰기를 `WriteStream` 에서 fd 동기 쓰기로 바꿈 (2026-12-16) | `agent/extensions/oxy-jobs/manager.ts` |
| `job-lifecycle/7b` | 옆 pane · 옆 창 닫기 (§4, F10) | 예정 | – | – | [승인 필요: 사용자 화면] |
| `job-lifecycle/8` | Tweak 실행 제한 행 (§6, tui-spec 절 승인 뒤) | 예정 | – | – | – |
| `job-lifecycle/9` | background 의 service · timeout 인자 (D3, 승인 필요: 과금 LLM, 2026-12-16 미승인: API 크레딧 없음) | 예정 | – | – | – |
| `job-lifecycle/10` | LLM · MCP 시간 값 (§5, D6 · D7) | 완료 | 단위 `# pass 145` `# fail 0` (새 시험 2개, 고치기 전 `expected: 300000` · `expected: 2` FAIL; 부모가 dbhub 여유 5초 조건을 더해 55 에서 FAIL 확인 후 50, D7 값 변경은 사용자 2026-12-17 승인) · `타입 검사 통과` · `pi 계약 검사 통과` · 위생 · 설치 흐름 `설치 TUI 테스트 통과` (query_timeout 55 일 때, HEAD d5ebdd2 + 미커밋, 2026-12-16 cli-harness-implementer) | `agent/templates/settings.json` `httpIdleTimeoutMs` 300000 · `dbhub.toml` 연결마다 `query_timeout = 50` · `mcp.json` dbhub `timeout` 60. 긴 조회가 끊기는 실측은 못 함 (E2E DB 가 SQLite, Q4). 기존 설치본은 연결을 다시 저장할 때 반영 (2026-12-16) | `installer/connections.mjs` · `agent/templates/settings.json` |

## 메모

`monitor`
- 실제 Claude compaction 확인은 D4 에 따라 `flow-session/3` 으로 옮겼다. 남은 것은 `monitor/4` 의 캡처 기록뿐이다 (이미 본 캡처가 있으면 날짜 · 창 크기 · 경로만 §5 에 적으면 된다).
- `설치본` 열: 2026-11-12 번들 업데이트에 이 커밋들이 들어갔는지 기록이 없다 (부모 확인).

`llm-conn`
- §11 에 사용자 승인 표시(`결정된 사항 (사용자, 날짜)`)가 없다. 승인은 대화에서만 있었다.
- `llm-conn/2` 원인 (부모, 2026-11-12): 예전 `oxy.env` 에서 `llm.json` 으로 옮긴 vllm 연결(주소는 Groq)에 `dropParams` 가 없어 Groq 가 `top_k` 를 거부했다. `migrateLegacy` 가 확장 파라미터를 판정하지 않는 구현 결함이다.
  완료된 단계 뒤의 회귀이므로 T9: `llm-conn/3` 의 회귀 테스트를 먼저 더하고 지금 코드에서 실패하는 것을 확인한 뒤 고친다. 화면과 무관한 코드라 위임 규칙상 부모가 맡는다.

`anthropic-ws`
- 결정 2건은 사용자가 권장안대로 승인했고(2026-11-12) `docs/tui-spec.md` 의 그 절에 `결정된 사항` 으로 적었다.
- 화면 프로그램의 새 릴리스는 필요 없다: 배포된 `oxy-tui` v0.1.0 exe 가 이미 `InputSpec.error` 를 읽는다 (tui-implementer 보고, Rust 변경은 주석 · 테스트뿐). 단계 `anthropic-ws/4` 는 지웠다.

`flow-session`
- 사후 명세 `docs/flow-spec.md` 를 썼다. 2026-11-12 사용자가 승인하고 F1 ~ F3 을 권장안 (a) 로 정했다 (T2). 구현이 이미 있어 T3b 로 `검증` 에 옮겼다: `dev-process/1` 의 `just test` 통과 + 부모의 단위 60 통과.
- F1 (보관 기록 50개)은 `flow-session/4` 로 구현했다 (`pruneArchive`). 커밋 메시지 "Keep only the latest 50 archived flow logs".
- 다시 연 세션의 첫 요청에 계획 · `Next` 가 들어가는지 검사를 E2E 에 되살렸다 (`dev-process/1`, A9 (c)).

`skill-eval`
- 사용자 요청이 있을 때만 재개한다. `tests/skill-eval/README.md` 의 진행 표를 `results.json`(before 13개)과 맞췄다.
- 이어서 잴 때 측정 모델이 before 13개와 같아야 한다 (Groq `qwen/qwen3.8-27b`). `results.json` 에는 모델이 적혀 있지 않다.

`job-lifecycle`
- 2026-12-16 초안 (harness-engineer). 미커밋 파일: `docs/job-lifecycle-spec.md` (새로), 이 진행판의 `job-lifecycle` 행 · 단계 행.
- `job-lifecycle/1` 은 구현이 아니라 §10 결정의 근거라 명세가 `초안` 일 때 넘길 수 있다. 설치본 기록은 읽기만 하고 명령 글은 보고하지 않는다.
- 2026-12-16 T2 · T3: 사용자 "권장안대로 진행할게, 단계 1은 기존 내역이 있다면 수집하고 없으면 지금은 API 크레딧 문제로 연결 방법이 없으니 바로 구현에 착수해줘" (부모가 전한 원문). D1 ~ D11 권장안, D10 은 Q7 실측 뒤, §9 범위 밖 확인 — 명세 머리의 결정된 사항. 같은 날 `job-lifecycle/2` 를 넘겨 명세는 `승인` 을 거쳐 `구현` 이다.
- 미승인 (그때 따로 묻는다): 단계 5 · 9 의 실제 모델 확인 (과금 LLM, 크레딧 없음 — 그때까지 background 는 D3 (b) 처럼 동작), 단계 7 · 8 · 마무리 실측의 사용자 화면 캡처, 설치본 반영.
- 미커밋 파일: `docs/job-lifecycle-spec.md` (새로), 이 진행판의 `job-lifecycle` 행 · 단계 행 · 메모 · 회고 줄, `job-lifecycle/2` 의 코드 · 시험 (cli-harness-implementer 보고로 채움).

`agents` · `dev-process`
- `완료` 조건: 다음 위임 한 번에서 부모가 `.claude/rules/project-constraints.md` 와 `docs/dev-process.md` §4 로 넘기고, 에이전트가 새 보고 항목(결과 줄 · 기준 · 확인한 것과 추측 · 뺀 검사)으로 돌려주고, 부모가 이 진행판에 옮긴 것을 확인했을 때.
- `dev-process/1` 의 `just test` 결과 (2026-11-12, `bash -c 'cd /c/… && source ./env.sh && just test'`, 종료코드 0, 4분 54초): `저장소 위생 검사 통과` · `진행판 검사 통과 (WARN 2)` · 단위 `# tests 59` `# pass 59` `# fail 0` · `[oxy] E2E 통과` (E2E PASS 65, FAIL 0).
- A9 증거: E2E 와 `just test` 전에 다른 실행처럼 보이는 `sleep 41 500` · `sleep 41.5 500` 을 띄워 두었고, 끝난 뒤에도 살아 있었다. 같은 두 프로세스에 예전 정리 명령(시스템 전체의 `*41*` 종료)을 돌리자 둘 다 죽었다. 새 세기 조건은 이 실행의 표식으로 남은 sleep 은 1 로 세고, 표식의 앞부분만 같은 값은 0 으로 센다.

- 2026-11-13 `pi-tui` · `ui-unify`: 커밋 원칙 — 함께 검증한 상태만 커밋한다. 여러 명세가 같은 파일(시험 · installer · manifest)에 얽혀 중간 상태를 따로 검증하지 않았으면 한 커밋으로 두고 메시지에 영역을 나눠 적는다. 릴리스 경계(버전 올림 · sha 고정 · 설치본 기록)는 따로 커밋한다. eb18916 (기능 + 0.4.0), 725d786 (sha `807ad314…9deef` 고정, 릴리스 run 43404402213). 설치본 업데이트: 저장소 폴더를 번들로 써서 줄 입력 모드(`3 1 2 ""`)로, `verify` PASS 48 / WARN 1 (SQLcl) / FAIL 0. 업데이트 끝의 점검이 저장된 연결(vLLM · Claude Haiku)에 짧은 요청을 한 번씩 보낸다 (과금 1회).
- 2026-11-13 cab8243: (1) psmux 서버 · 세션 못 박기 — `$TMUX` 의 서버에 닿지 못하면 psmux 가 기본 서버의 다른 세션에 pane 을 만들던 버그 (사용자 세션의 모니터가 개발 PC 캡처 세션에 쌓임, 재현함). `_lib/psmux.ts` · 런처의 `OXY_MUX_SESSION` (`docs/monitor-spec.md` §6). (2) oxy-flow 작업 저장소 — pi 를 시작한 폴더가 아니라 실제로 고치는 저장소의 커밋을 따라감 (`docs/flow-spec.md` §1-2). (3) 도구 줄 3줄 · `Jobs done!` · Ctrl+K 접기 (`docs/pi-tui-spec.md` §4). 단위 86/86, mock E2E 통과. 설치본 업데이트 (사용자 승인, 열려 있던 `oxy` 세션 종료 포함): `verify` PASS 48 / WARN 1 (SQLcl) / FAIL 0. 줄 입력 모드의 업데이트 답은 `3`, `1`, Enter(구성요소 그대로), 세션이 있으면 `1`(세션 종료), Enter — 처음 시도는 답 순서가 어긋나 업데이트 취소로 끝났다 (바뀐 것 없음).
- 2026-11-13 JAVA_HOME: `env.sh` 가 JAVA_HOME 이 없거나 java 가 없는 폴더면 `java -XshowSettings:properties` 의 `java.home` 으로 정하고 `.cache/java-home` 에 둔다 (oxy.env 에 정한 값이 먼저). 이 PC 의 `which java` 는 Oracle `javapath` 바로가기라 `dirname` 으로 구하면 틀린다 — 사용자 작업에서 모델이 그렇게 구해 Maven 이 실패했다. 실측: 없음 · 틀린 값 · 캐시 · 다른 틀린 값 모두 `C:/Program Files/Java/jdk-25.0.5.0.2`, env.sh 시간 차이 없음(캐시). `verify.sh` 에 `JAVA_HOME` 줄.

## 회고

- 2026-11-12 `monitor/5`: WT 클릭이 안 된 원인이 ConPTY 의 순서였다 (raw 모드 전 마우스 요청을 버림). → 명세 확정(§2)과 함정 목록 5. 테스트: 단위 테스트가 시퀀스를 확인한다. pi 버전을 올리면 다시 실측.
- 2026-11-12 `monitor/r`: 두 에이전트가 동시에 테스트를 돌려 `sleep` 수 검사와 설치 폴더 삭제 대기가 오탐했다. → 공유 자원 표(§4)와 A9 (a): E2E 가 실행마다 다른 표식으로 sleep 을 세고 정리한다 (예전에는 끝날 때 시스템 전체의 `*41*` sleep 을 죽였다).
- 2026-11-12 `flow-session/1`: E2E 가 시스템 프롬프트에도 있는 문구를 찾아 오탐, 초 단위 id 충돌로 단위 테스트가 가끔만 실패. → 함정 13 · 14, A9 (b): flow 검사는 시스템 프롬프트를 뺀 메시지(`CONV`)에서 찾는다. id 는 무작위 꼬리로 고쳤다.
- 2026-11-12 `llm-conn/2`: 업데이트 후 상태 점검 FAIL 을 실제 설치본에서야 발견. 원인은 `migrateLegacy`. → 회귀 테스트 후보 `llm-conn/3` (아직 만들지 않음).
- 2026-11-12 (여러 단계): Git Bash 의 `source env.sh` 가 설치본을 읽음, 로그 경로 `NUL` 이 실제 파일이 되어 키가 든 요청 헤더가 남음, python 으로 고친 파일이 CRLF. → `tests/repo-hygiene.sh` (A5). `env.sh:2` 주석 1건을 고쳤다 (A6).
- 2026-11-12 (부모): 근거 없이 추측을 사실처럼 말함 (Groq 라고 안내했는데 Claude, 워크스페이스 키 추측이 틀림). → 보고 항목 "확인한 것과 추측", skill-evaluator 의 판정 모델 확인 규칙, 함정 16. 검사로는 만들 수 없다.
- 2026-11-12 (harness-engineer): Claude Code Bash 도구의 맨 위 셸에서 `source ./env.sh` 후 `just` 를 찾지 못함 (pwd 가 `C:/…`). → 함정 2, 에이전트 정의의 검증 명령을 `./bin/just.exe` 로.
- 2026-11-12 `dev-process/1`: 인자 없는 `cat > 파일` 을 실수로 남겨 명령이 입력을 기다리며 멈췄다 (한 번). → 만들지 않음: 한 번뿐이고 피해가 없었다.
- 2026-11-13 `monitor-tui/3`: 설치 점검 화면의 `번들 구성요소  C:\…\oxygen-pi-sys… (필수 5개 확인)` 줄은 경로 뒤에 괄호 설명이 붙어 `fit` 의 경로 줄임이 적용되지 않고 끝이 잘린다. 후속: `install.mjs` 문구에서 괄호 설명을 경로 앞으로 (tui-spec 범위, 아직 진행판 단계 없음).
- 2026-11-13 `monitor-tui/4`: 실측에서 `live.json` 의 `updatedAt` 이 이벤트 없는 동안 갱신되지 않아 긴 도구에서 "pi 상태를 알 수 없습니다". 1단계 E2E 는 3초 도구라 놓쳤다. → E2E 를 8초 도구로 바꾸고 갱신 검사를 더했다 (회고: 시간 경계가 있는 동작은 그 경계를 넘는 시험을 둔다).
- 2026-11-13 `jobs-view/4`: subagent 가 끝날 때 본 대화의 모니터 pane 이 닫혔다. 모니터 pane 기능(`monitor`) 때부터 있던 결함인데, 그동안의 실측에 subagent 가 없어 드러나지 않았다. 또 같은 날 전체 E2E 가 한 번 임시 폴더(`requests.jsonl`)가 사라져 중간에 멈췄고 다시 돌리면 통과했다 (원인 미확인). → 회고: 실측 시나리오에는 그 기능과 함께 쓰이는 다른 기능(subagent · background · 모니터)을 한 번은 함께 넣는다.
- 2026-11-13 `flow-view/6`: 설치 TUI 의 업데이트는 파일 복사와 설정 파일만 다시 만들고 PATH · WT 프로필 · 바로가기는 다시 쓰지 않는다. 그래서 WT 프로필의 Tokyo Night 색 구성(`flow-view` T3)이 업데이트로는 기존 설치본에 들어가지 않았다 (이 PC 는 부모가 설치본의 `addTerminalProfile` 로 다시 씀, 기존 파일은 scratchpad `wt-fragment.bak.json`). 후속: 업데이트가 등록된 WT 프로필을 다시 쓰도록 (`docs/tui-spec.md` 의 업데이트 단계, cli-harness-implementer).
- 2026-11-13 `jobs-view/1`: E2E `liveHeartbeat` 가 한 번 실패, 다시 돌리면 통과. 원인: 8초 도구에서 상태를 늦게 읽으면 다음 5초 갱신 전에 도구가 끝난다 → 도구를 12초로. 같은 날 단위 시험의 `FLOW.md` 걸린 시간 `(0:00)` 도 커밋이 1초를 넘으면 실패 → `m:ss` 형태만 본다 (회고: 시간 값을 정확히 맞추는 시험은 경계보다 넉넉한 여유를 둔다).
- 2026-11-13 `monitor-tui/5`: 실제 LLM 실측에서 모니터가 `flow.json` 을 읽는 순간 oxy-flow 의 쓰기(이름 바꾸기)가 Windows EPERM 으로 실패. mock E2E 는 모니터 pane 을 띄우지 않아 놓쳤다. → 공용 `writeAtomic` 으로 다시 시도, 동시 읽기 단위 시험 추가 (회고: 다른 프로세스가 읽는 파일을 쓰는 코드는 동시 읽기 시험을 둔다).
- 2026-11-20 `upgrade-check/5`: 여유 메모리 1.1GB 에서 전체 실행의 Rust · E2E · 설치 흐름이 0초 · 빈 출력으로 FAIL (프로세스가 뜨지 못함), 이유가 로그에 없었다. → `tests/upgrade-check/run.mjs` 가 실행 오류 · 신호를 결과 줄로 남긴다. 전체 실행은 약 15분이라 메모리 여유를 보고 돌린다.
- 2026-11-20 `upgrade-check/4`: 새 도구 확인이 처음 실행에서 진짜 결함(`glab api --jq`, glab 1.128.0 에 없음)을 찾았다. skill 문서의 예시도 도구 버전과 함께 낡는다. → skill 의 코드 블록 옵션을 `--help` 와 맞춰 보는 검사가 `just upgrade-check` 에 들어감.
- 2026-12-16 `job-lifecycle/1`: 기존 기록의 유형 분류에서 `dev` 낱말이 `/dev/null` 에 맞아 서버로 잘못 센 것이 1건 (집계 전에 빼고 다시 셈). subagent 기록 6건은 모두 시작 직후 실패라 시간 근거가 없었다. → 만들지 않음: 한 번 쓰는 집계이고 결과에는 고친 뒤의 값만 적었다.
