# 설치·설정 TUI 명세

설치 TUI(`install.cmd`)와 설정 TUI(`tweak.cmd`, Tweak), fetch 의 구성요소 선택 화면이 따르는 규칙이다.
화면을 바꿀 때는 이 문서를 먼저 고치고, 끝난 뒤 [검증](#9-검증)의 방법으로 실제 터미널에서 확인한다.

## 1. 구조

| 부분 | 위치 | 하는 일 |
| --- | --- | --- |
| 로직 | `installer/install.mjs` · `tweak.mjs` · `select-components.mjs` | 무엇을 물을지, 답으로 무엇을 할지. 화면 문구도 여기에 있다 |
| 공용 입력 | `installer/tui.mjs` 의 `UI` | `select` · `multiselect` · `input` · `confirm` · `confirmTyped` · `task` · `busy` · `notice` · `pause` · `outside` |
| 화면 프로그램 | `installer/oxy-tui` (Rust, Ratatui) → `bin/oxy-tui.exe` | 그리기와 키 입력만 한다. 무엇을 보일지는 모른다 |

- Node 가 이름 있는 파이프(`\\.\pipe\oxy-tui-<pid>-<난수>`)를 열고 exe 를 실행한다. 지시와 답은 JSON 한 줄씩이다.
  지시의 종류와 필드는 `installer/oxy-tui/src/protocol.rs` 머리말과 `model.rs` 가 기준이다.
- 두 가지 방식으로 동작하고, 두 방식에서 같은 결정을 모두 내릴 수 있어야 한다.
  - **원격 모드**: 진짜 터미널(TTY)이고 `bin/oxy-tui.exe` 가 있을 때. exe 가 대체 화면에 그린다.
  - **줄 입력 모드**: 파이프 입력, `TERM=dumb`, exe 없음, `OXY_TUI=line`. 번호를 입력한다. 회귀 테스트(`tests/installer-sandbox.sh`)가 이 방식으로 돈다.
    선택지의 순서나 개수를 바꾸면 테스트의 입력 번호도 함께 고친다.
- 설치 TUI 는 단계 흐름(점검 → 폴더 → 구성요소 → LLM → 모델 → GitLab → PATH·바로가기 → 확인)이다.
  PATH·바로가기 단계는 화면 세 개(등록 항목 → 터미널 셸 → 멀티플렉서)이고, 위치 표시는 셋 모두 `7/8 바로가기` 다.
  Tweak 은 허브다: 항목을 하나 선택해 그것만 변경하고 바로 저장한다. Tweak 을 단계 흐름으로 만들지 않는다.
  허브의 PATH·바로가기는 하위 메뉴(등록 항목 · 터미널 셸 · 멀티플렉서)를 열고, 하위 항목 하나를 변경하면 바로 저장한다.
- 출력이 길어 스크롤백에 남아야 하는 것(상태 점검 `verify.sh`)은 `ui.outside` 로 화면 밖(본 화면)에서 실행하고 돌아온다.

## 2. 배너

`O` + (위에 `2`, 아래 작은 `xy`) + `GEN` + `PI`. `O`·`GEN` 은 초록 그러데이션, `PI` 는 pi 의 보라색이고 글자마다 그림자가 있다.
그림은 `installer/oxy-tui/src/banner.rs` 하나에만 있다. **확정된 그림이므로 모양을 바꾸지 않는다.**

| 창 | 배너 |
| --- | --- |
| 폭 64칸 이상 · 높이 24줄 이상 | 큰 배너 6줄 (폭 59칸) |
| 그보다 작은 창 | 한 줄 `O²xyGEN PI  v0.1.0` |

중간 크기는 두지 않는다. 버전은 1행 오른쪽 끝, 폭 100칸 이상이면 마지막 줄 오른쪽 끝에 부제를 둔다.

## 3. 창 크기별 배치

기준 창은 Git Bash 기본 창(mintty) **80×24** 다.

| 창 | 배치 |
| --- | --- |
| 30줄 미만 (기준 창 포함) | 큰 배너 아래를 **테두리 없는 단일 열**로 그린다. 위치는 배너 오른쪽(버전 아래)에 둔다 |
| 30줄 이상 · 100칸 미만 | 설치 단계 · 입력 · 진행 화면은 테두리 블록 하나. 메뉴는 목록 아래에 상세 패널 |
| 30줄 이상 · 100칸 이상 | 설치 화면은 왼쪽에 단계 목록 패널. 메뉴는 목록 왼쪽 · 상세 패널 오른쪽 |
| 72칸 미만 또는 16줄 미만 | 단일 열. 도움말과 확인도 팝업 없이 같은 열에 그린다 |

단일 열의 순서는 위에서 아래로 고정이다:
배너 · [직전 결과 한 줄] · 헤더 · 빈 줄 · 맥락과 요약 · 빈 줄 · 선택지(묶음 사이 빈 줄) · 빈 줄 · 설명 · 빈 줄 · 키 안내(맨 아랫줄).

자리가 모자라면 다음 순서로 줄인다 (`view_a.rs` 의 `assemble`):
키 안내 아래 빈 줄 → 설명 2줄을 1줄로 → 설명과 키 안내 사이 빈 줄 → 선택지 위 빈 줄 → 맥락 접기(`?` 로 펼친다) → 묶음 사이 빈 줄 → 헤더 아래 빈 줄 → 목록 스크롤(`▲ n개 더`).
반대로 줄이 남으면 헤더 아래, 선택지 위 순서로 빈 줄이 들어간다. 묶음 사이 빈 줄은 되도록 지킨다.

- 위치 표시: 설치는 `3/8 구성요소` (배너 오른쪽에는 짧은 이름), 단계를 모두 지난 뒤에는 상태 낱말(`설치 중` · `설치 완료` · `업데이트 중` · `제거 완료`), Tweak 은 경로의 마지막 조각.
- 목록은 `레이블 + 값` 두 열이다. 레이블 열의 폭은 그 목록에서 가장 긴 레이블에 맞춘다.
- 설명(포커스한 항목을 선택하면 일어나는 일)은 한 줄에 한 문장이다. 설명이 하나도 없는 목록에는 설명 줄을 두지 않는다.
- 관련 정보(`info`: 이름–값)는 상세 패널에 보이고, 자리가 없으면 `?` 도움말에서 본다.
- 말줄임은 `…`(1칸). **경로는 가운데를 줄인다** (`C:\Users\kim\…\Programs\oxygen-pi`). 줄 끝에 붙은 경로도 같다 (`SQLite · C:/Users/kim/…/data/app.db`, `text.rs` 의 `fit`). 요약표의 값은 자르지 않고 줄바꿈한다.
- 위험한 확인(제거, 연결 삭제, 등록 해제, 비밀번호 삭제)만 팝업으로 그린다. 팝업 아래에는 직전 화면이 어둡게 깔린다. 일반 확인은 목록이다.
- 팝업의 요약이 창보다 길면 경로를 가운데 말줄임 한 줄로 줄인다. 버튼은 항상 보여야 한다.

## 4. 색

채도 낮은 초록(세이지) 팔레트 하나를 24비트 색으로 쓴다 (`theme.rs`).

- 강조색은 하나다: 포커스한 행, 현재 단계, 입력 칸 테두리.
- 문장과 값은 터미널의 기본 글자색, 레이블과 키는 굵게. 회색은 테두리 · 버전 · 경로 · 선택할 수 없는 레이블에만 쓴다 (mintty 에서 어두운 회색 한글은 읽히지 않는다).
- 경고는 노랑, 오류는 빨강이고 기호(`!` `×`)에만 칠한다.
- `NO_COLOR` 가 있으면 색을 모두 끄고 굵기와 기호만 남긴다. 모든 상태는 색 없이도 기호로 구분된다. `OXY_TUI_THEME=light` 는 밝은 배경용 팔레트다.
- 줄 입력 모드는 16색만 쓰고, `NO_COLOR` · `TERM=dumb` · 출력이 TTY 가 아닐 때 끈다.

## 5. 기호

mintty 와 Windows Terminal 양쪽에서 **1칸으로 그려지는 글자만** 쓴다. `✔` `✖` `↑↓` 는 그림 글자(2칸)로 그려져 옆 글자를 덮으므로 쓰지 않는다.

| 기호 | 뜻 |
| --- | --- |
| `❯` | 포커스한 행, 현재 단계 |
| `[✓]` `[ ]` | 선택됨 / 선택 안 됨 |
| `[■]` | 필수 또는 설치됨 (해제할 수 없다) |
| `[·]` | 선택할 수 없음 (이유는 값 열과 설명에) |
| `✓` `×` `!` | 됨 / 실패 / 주의 |
| `(추천)` `(현재)` | 추천 항목 / 지금 값 |
| `▲▼` `←→` | 키 안내의 방향키, `▲ n개 더` |
| `◀` | flow 모니터의 지금 할 일 (`◀ Current Task`). mintty · Windows Terminal 에서 1칸 확인 (2026-11-13, `docs/flow-view-spec.md`) |
| `…` | 말줄임, 레이블 끝에서는 "다음 화면이 있다" |
| `◐ ◓ ◑ ◒` | 진행 중 (150ms 마다 바뀐다. D2Coding 1칸) |

## 6. 문구

화면 문구는 한국어, 명령 · 경로 · 식별자 · 도구 이름은 원문이다.

- 합니다체. 실제 한국어 소프트웨어가 쓰는 말만 쓴다. 지어낸 말(`고르다`, `시험하다`, `띄운 모델`, `뺌`, `다시 밟음`)을 쓰지 않는다: 선택 · 테스트 · 실행 · 제외.
- 조사는 영문 낱말에 붙여 쓴다 (`pi가`, `PATH에`). `은(는)` `을(를)` 처럼 조사를 병기하지 않는다. 문장을 바꿔 피한다.
- 기호로 문장을 잇지 않는다: ` · ` 는 한 줄에 두 번까지, `›` `→` `—` 는 쓰지 않는다.
- **헤더**: 선택 화면은 한 문장(`어떤 설정을 변경할까요?`, `변경할 값을 선택하세요`), 입력 화면은 입력할 값의 이름(`LLM 서버 주소`, `API 키`, `포트`). 표시 폭 60칸 이내.
- **선택지 레이블**: 선택하면 일어나는 일을 쓴다. `예` / `아니요` 만으로 된 선택지는 두지 않는다 (`업데이트 시작` / `업데이트 취소`).
- **구성요소와 스킬**: 레이블은 도구 이름 그대로(`ast-grep`, `sql-querying`), 값 열에 하는 일 한 줄. 확장 기능과 실행 제한은 한국어 기능 이름을 레이블로 쓰고 내부 이름은 관련 정보에 둔다.
- **설명**: 문장으로 쓴다. `바뀌는 것:` `되돌리기:` 같은 속성 이름을 달지 않는다. 한 줄(74칸)에 들어가는 문장으로 쓰고, 둘이면 배열로 나눠 준다.
- **선택할 수 없는 항목**은 목록에서 빼지 않는다. 값 열에 상태(`반입 안 됨`, `사용 불가`), 설명에 이유 한 문장과 할 일 한 문장.
- **오류**: 제목 · 원인 · 해결 방법 순서. 해결 방법이 마지막 줄이다. 입력 검증 오류는 한 줄에 들어가게 쓴다.
- **결과**: 저장하면 확인 없이 바로 저장하고 한 줄로 알린다 (`GitLab 연결 설정을 저장했습니다. pi를 다시 시작하면 적용됩니다.`).
- **값 열의 경로**: 경로와 설명을 함께 쓰면 설명을 앞에, 경로를 끝에 둔다. 그래야 좁은 창에서 경로의 가운데를 줄이고 설명은 남는다 (`필수 5개 확인 · C:\…\oxygen-pi-system`). 예전 `C:\…\oxygen-pi-sys… (필수 5개 확인)` 처럼 끝이 잘리지 않게 (2026-11-13, `monitor-tui/3` 에서 발견).
- **위험한 행동**: 대상과 수량을 구체적으로 보인다 (삭제할 폴더, 파일 수와 크기, 함께 해제되는 등록, 백업 위치).
  설치 폴더 삭제는 팝업 뒤에 폴더 이름을 직접 입력해야 진행한다.
- **Enter 의 뜻**: 설치 단계에서는 `다음`, Tweak 에서 누르면 바로 저장되는 화면은 `저장`, 그 밖에는 `선택` · `확인`. 키 안내는 `▲▼ 이동   Enter 선택   Esc 이전   ? 도움말` 형식 하나다.
- 비밀값(API 키, 비밀번호)은 입력을 가리고, 화면과 로그에 다시 보이지 않는다.

용어는 하나로 쓴다.

| 쓰는 말 | 쓰지 않는 말 |
| --- | --- |
| 구성요소 | 도구(목록 이름으로), 바이너리 |
| 스킬 | 도구 사용법 |
| 확장 기능 | 보조 기능, extension |
| 실행 제한 | 작업 한도 |
| 상태 점검 | 동작 시험 |
| 다시 설정 | 설정 다시 하기 |
| PATH·바로가기 | 실행 등록 |
| 요청 설정 | 요청 조정 |
| 연결 테스트 | 연결 시험 |
| 이전 (Esc) | 뒤로 |
| 반입 (폐쇄망으로 가져옴) · 번들 (가져온 묶음) | 번들링하다 → 번들을 만들다 |
| 터미널 셸 | 셸 종류, 쉘 |
| 명령 프롬프트 (`cmd.exe`) | cmd 창, 커맨드 창 |
| 멀티플렉서 (헤더에서는 터미널 멀티플렉서) | 먹스, mux (명령 `oxy mux` 는 원문) |
| 세션 (psmux 세션) | 작업 공간 |

## 7. 종료와 복구

- **Ctrl+C**: 바로 끝내고, 무엇이 반쯤 된 상태인지 본 화면에 한 줄로 알린다. 설치는 다시 실행하면 이어서 진행한다.
- 끝날 때는 대체 화면에서 나온 뒤 결과(완료 안내, 오류의 원인과 해결 방법)를 본 화면에 남긴다.
- exe 는 정상 종료 · 오류 · panic · Node 와의 연결 끊김 어느 경우에도 raw mode 와 대체 화면에서 나온다.
- Node 가 강제 종료되면 exe 도 함께 죽어 스스로 복구할 수 없다. 이때를 위한 안전망이 래퍼에 있다:
  `install.cmd` · `tweak.cmd` · `*.sh` 가 표식 파일 경로를 `OXY_TUI_MARK` 로 주고, exe 는 대체 화면에 들어가 있는 동안에만 그 파일을 둔다.
  Node 가 끝난 뒤 표식이 남아 있으면 래퍼가 `installer/restore-terminal.mjs` 로 터미널을 되돌린다.
  표식이 없을 때는 아무것도 찍지 않는다 (대체 화면이 아닌데 나가는 시퀀스를 보내면 커서가 저장된 자리로 돌아가 이전 출력을 덮는다).
  `node installer/tweak.mjs` 처럼 래퍼 없이 실행하면 이 안전망은 없다.

## 8. 화면 프로그램 빌드와 배포

- 저장소에는 exe 를 넣지 않는다. `manifest/tools.lock.tsv` 의 `oxy-tui` 행(`role=harness`)에 버전 · 주소 · sha256 을 고정하고 `scripts/fetch-bundle.sh` 가 받아 `bin/oxy-tui.exe` 에 둔다.
- 릴리스는 `.github/workflows/oxy-tui-release.yml` 이 만든다 (태그 `oxy-tui-v<version>`). C 런타임을 exe 안에 넣어 폐쇄망 PC 에 VC 런타임이 없어도 실행된다.
- 직접 빌드: Rust(stable, msvc)가 있는 PC 에서 `just tui-build`. 단위 테스트는 `just tui-test`.
- exe 가 없으면 설치·설정 TUI 는 줄 입력 모드로 동작한다. 기능은 같다.

## 9. 검증

화면을 고친 뒤에는 가짜 터미널이 아니라 실제 터미널의 렌더링으로 확인한다.

| 무엇을 | 어떻게 |
| --- | --- |
| Node 쪽 (지시 내용, 줄 입력 문법, 금지 문구) | `./runtime/node/node.exe --test tests/unit-tui.test.mjs` |
| exe 쪽 (글자 폭, 배너, 통신 규약) | `just tui-test` |
| 줄 입력 모드의 전체 흐름 | `bash tests/installer-sandbox.sh` (sandbox + mock vLLM, 몇 분) |
| 실제 화면 | `tests/tui-capture/tuicap.sh` 로 psmux 세션에 띄우고 텍스트(`text`)와 PNG(`mintty` · `wt`)로 캡처 |
| 예시 값으로 화면만 | `bin/oxy-tui.exe demo <hub\|manage\|components\|input\|confirm\|task>` |
| 직접 써 보기 | `just install-demo` (mock vLLM + sandbox) |

캡처할 때의 약속:

- 설치 TUI 는 `--sandbox <폴더>` 와 mock vLLM 으로만 실행한다. Tweak 의 저장은 sandbox 에 설치된 복사본에서만 한다.
- mintty 는 세션에 붙으면 pane 이 한 줄 줄어든다. 24줄을 찍으려면 세션을 25줄로 시작한다.
- Windows Terminal 은 설정에 따라 요청한 크기와 다르게 열린다. 실제 pane 크기를 확인해서 적는다.
- 글자와 Enter 를 한 번에 보내면 붙여넣기로 판정되어 Enter 가 무시된다. Enter 는 따로 보낸다.
- 텍스트 캡처는 줄마다 표시 폭이 창 폭 이내인지, 말줄임(`…`)으로 끝난 줄이 의도한 것인지 확인한다.
- 캡처가 끝나면 세션과 붙인 창을 `stop` 으로 정리한다.

## 10. 터미널 셸과 멀티플렉서

PATH·바로가기에서 정하는 두 값이다. 서로 독립이다. 값은 `agent/oxy.env` 에 기록한다 (업데이트해도 유지).

| 값 | 바꾸는 것 | 바꾸지 않는 것 |
| --- | --- | --- |
| 터미널 셸 `OXY_TERMINAL_SHELL` (`git-bash` 기본 · `cmd` · `powershell`) | Windows Terminal `Oxygen Pi` 프로필과 바탕화면 바로가기가 여는 셸, 그 셸에 하네스를 적용하는 방법 | pi 의 bash 도구(`shellPath`, 항상 Git Bash), psmux pane 의 셸(`agent/psmux.conf`, 항상 Git Bash), `oxy` 런처의 동작 |
| 멀티플렉서 `OXY_MUX` (`none` 기본 · `psmux` · 이후 추가분) | `oxy` 를 대화형으로 실행할 때 pi 를 멀티플렉서 세션 안에서 실행할지 | 프로필 · 바로가기(셸만 연다), `oxy -p` 같은 비대화형 실행 |

### 화면

- 설치: 등록 항목(지금 화면) → 터미널 셸 → 멀티플렉서. Esc 는 앞 화면으로, 등록 항목에서의 Esc 는 이전 단계로 간다.
  세 화면은 등록 항목 선택과 관계없이 항상 나온다 (줄 입력 모드의 입력 개수가 바뀌지 않게).
- 프로필과 바로가기를 하나도 선택하지 않았으면 셸 화면의 맥락에 `! 프로필과 바로가기를 선택하지 않아 지금은 적용되지 않습니다.` 를 더한다. 선택한 값은 그대로 기록한다.
- Tweak: 하위 메뉴 `등록 항목` · `터미널 셸` · `멀티플렉서` (줄 입력 모드에는 `← 이전` 을 더한다). 각 화면의 Enter 는 `저장`.
  등록 해제 확인은 지금처럼 팝업이다. 셸을 저장하면 등록된 프로필과 바로가기를 새 셸로 다시 만든다.
- 처음 포커스: 신규 설치는 `Git Bash (추천)` 과 `사용 안 함`, 다시 설정과 Tweak 은 `(현재)`.
- 셸 선택지는 Git Bash · 명령 프롬프트 · PowerShell 세 개로 고정이다. PowerShell 은 `pwsh.exe` 가 있으면 그것을, 없으면 `powershell.exe` 를 쓰고 값 열에 실행 파일 이름을 보인다.
- 멀티플렉서 선택지는 `사용 안 함` + 멀티플렉서 정의 표의 순서다. 설치되지 않은 것도 목록에 남기고 값 열에 상태를 둔다:
  설치 단계에서 구성요소를 선택하지 않았으면 `설치 안 됨`, 번들에 없으면 `반입 안 됨`.
- 지금 값이 선택할 수 없게 되면(psmux 제거 등) 포커스는 `사용 안 함` 에 두고, 그대로 진행하면 `none` 으로 기록한다.
- 확인 단계 요약에는 `터미널` 행 하나를 더한다 (`Git Bash · 멀티플렉서 psmux`).
- 완료 화면 시작하기: 멀티플렉서를 쓰면 `멀티플렉서   oxy가 psmux 세션에서 pi 실행 (바로 실행: oxy --no-mux)` 행을 더한다.
- 저장 결과: `터미널 셸 설정을 저장했습니다. 새로 연 터미널부터 적용됩니다.` · `멀티플렉서 설정을 저장했습니다. 다음에 oxy를 실행할 때부터 적용됩니다.`
- 업데이트는 파일 복사 · 설정 파일 다시 생성 뒤에 **등록된** Windows Terminal 프로필과 바탕화면 바로가기를 이 번들의 내용으로 다시 쓴다 (작업 줄 `Windows Terminal 프로필 갱신` · `바탕화면 바로가기 갱신`, 셸은 기록된 `OXY_TERMINAL_SHELL`). 등록하지 않은 것은 새로 만들지 않고, PATH 는 설치 폴더가 같으므로 그대로 둔다.
  이유: 프로필의 내용(예: Tokyo Night 색 구성, `docs/flow-view-spec.md` §4)이 번들과 함께 바뀌는데, 업데이트가 다시 쓰지 않아 기존 설치본에 들어가지 않았다 (2026-11-13 실측). 결정: 2026-11-13 사용자가 TUI 개선을 서브 에이전트에 맡김.
- 업데이트(파일 복사)와 제거 전에 하네스의 psmux 서버(`-L oxy`)에 세션이 있으면 팝업으로 세션 수를 보이고 확인을 받은 뒤 종료한다 (실행 중인 `psmux.exe` 는 덮어쓰거나 지울 수 없다). 처음 포커스는 취소 쪽이다.

### 셸별 실행 방법 (프로필의 commandline, 바로가기의 대상과 인수)

| 셸 | 실행 | 하네스 적용 |
| --- | --- | --- |
| Git Bash | `"<bash.exe>" --login -i -c "source '<설치>/env.sh' && cd ~ && exec bash -i"` | `env.sh` 전체 |
| Git Bash 바로가기 (Windows Terminal 없이, §12) | `"<Git>\usr\bin\mintty.exe" -o Font=D2Coding -i "<Git 아이콘>" /usr/bin/bash --login -i -c "source '<설치>/env.sh' && cd ~ && exec bash -i"`. 글꼴이 없으면 `-o Font=…` 를 빼고, mintty 가 없으면 위 줄 | 같다 |
| 명령 프롬프트 | `%SystemRoot%\System32\cmd.exe /k "set "OXY_HOME=<설치>" & set "PATH=<설치>;%PATH%""` | 설치 폴더만 PATH 앞에. `oxy` → `oxy.cmd` → Git Bash 로 `env.sh` |
| PowerShell | `<pwsh.exe 또는 powershell.exe> -NoLogo -NoExit -Command "$env:OXY_HOME='<설치>'; $env:Path='<설치>;'+$env:Path"` | 같다. `-Command` 라서 실행 정책(ps1 차단)의 영향을 받지 않는다 |

바탕화면 바로가기는 Windows Terminal 프로필을 선택했고 `wt.exe` 가 있으면 `wt.exe -p "Oxygen Pi"`, 아니면 위 표의 실행 파일을 대상으로 한다. 시작 폴더는 모두 `%USERPROFILE%`.
Windows Terminal 은 commandline 의 `%VAR%` 를 스스로 전개한다 (WT 프로세스의 값). 그래서 cmd 프로필의 `%PATH%` 는 cmd 가 아니라 WT 가 채운다.
cmd · PowerShell 프로필에는 아이콘을 지정하지 않는다 (Windows Terminal 기본 아이콘). `oxy.cmd` 는 `agent/oxy.env` 의 `OXY_GIT_BASH` 로 Git Bash 를 찾고, 없으면 `%ProgramFiles%\Git\bin\bash.exe` 를 쓴다.

### oxy 의 판정 (위에서부터 처음 맞는 것)

1. 첫 인자가 `mux` → 이번만 멀티플렉서로 실행한다 (`OXY_MUX` 가 `none` 이면 psmux). 실행할 수 없으면 오류로 끝낸다.
2. 첫 인자가 `--no-mux` → 그 인자를 빼고 이번만 바로 실행한다.
3. `OXY_MUX` 가 `none` 이거나 비어 있음 → 바로 실행.
4. 이미 멀티플렉서 세션 안(psmux: `$TMUX`) → 바로 실행.
5. 대화형이 아님 → 바로 실행: stdin 이나 stdout 이 TTY 가 아님, 인자에 `-p` `--print` `--mode` `--export` `--list-models` `-h` `--help` `-v` `--version` 이 있음, 첫 인자가 pi 하위 명령(`install` `remove` `uninstall` `update` `list` `config` `auth` `mcp`)임.
6. 멀티플렉서를 실행할 수 없음(실행 파일 없음, 어댑터 없음, 알 수 없는 값) → 표준 오류에 두 줄을 남기고 바로 실행한다:
   `[oxy] psmux가 설치되지 않아 지금 창에서 pi를 실행합니다.` / `[oxy] tweak.cmd의 PATH·바로가기에서 멀티플렉서를 변경하세요.`
7. 그 밖 → 지금 폴더의 세션 `oxy-<폴더 이름>-<경로 해시 4자리>` 에서 실행한다 (있으면 다시 연결. 같은 폴더의 두 번째 창도 같은 세션에 붙는다).

### 멀티플렉서 정의

- 화면: `installer/components.mjs` 의 `MULTIPLEXERS` 표. 한 행이 `{ id, component, label, hint, detail, info }` 다. `component` 는 `CATALOG` 의 구성요소 이름이고, 그 구성요소가 없으면 선택할 수 없다.
- 실행: `scripts/mux/<id>.sh` 어댑터. `oxy` 가 source 하며 함수 세 개를 둔다:
  `oxy_mux_ready`(실행할 수 있는지), `oxy_mux_inside`(세션 안인지), `oxy_mux_exec <세션 이름> <Windows 경로> <명령>`. `OXY_MUX` 값은 `^[a-z0-9-]+$` 일 때만 어댑터 경로로 쓴다.
- 멀티플렉서를 더할 때: `tools.lock` 행 + `CATALOG` 행 + `MULTIPLEXERS` 한 행 + 어댑터 파일 하나. 단위 테스트가 표의 모든 id 에 어댑터와 구성요소가 있는지 확인한다.
- 어떤 멀티플렉서를 선택해도 pi 의 bash 도구와 `terminal-session-control` 스킬은 하네스의 psmux(`-L oxy`, pane 셸 Git Bash)를 쓴다.

## 11. LLM 연결과 작업 수준

진행 상태: [진행판](dev-board.md) 의 `llm-conn` 행.

LLM 연결은 여러 개를 함께 등록해 쓴다 (사내 vLLM 여러 대, 외부망 개발·테스트용 OpenAI 호환 서비스, Anthropic Claude).
연결마다 등록한 모델을 **기본 모델**(대화하는 pi)과 **작업 수준**(subagent 에게 맡기는 일의 수준)에 배정한다.
본 모델은 일을 맡길 때 agent 와 작업 수준을 함께 정하고, 작업 수준이 연결 · 모델 · thinking(effort)을 정한다.
작업에 맞는 모델과 추론 강도를 일마다 정해 맡기는 것이 oxy-jobs 가 pi 기본 subagent 와 다른 점이다.

### 저장 위치

| 파일 | 내용 |
| --- | --- |
| `agent/llm.json` (새로, git · 번들 제외) | 연결 목록, 기본 모델, 작업 수준. 비밀값은 없다 |
| `agent/secrets.json` | API 키. DB 비밀번호와 같은 DPAPI(CurrentUser) 암호문, 키 이름 `llm/<연결 id>` |
| `agent/oxy.env` | LLM 연결 값은 두지 않는다. 기존 `OXY_VLLM_*` · `OXY_MODEL_*` · `OXY_CONTEXT_WINDOW` · `OXY_VLLM_DROP_PARAMS` · `OXY_PROVIDER_RETRIES` · `OXY_MAX_OUTPUT_TOKENS` 는 처음 한 번 `llm.json` 연결 `vllm` 으로 옮기고(키는 `secrets.json` 으로) oxy.env 에서 지운다 |

`llm.json` 형식 (version 1):

```jsonc
{
  "version": 1,
  "connections": [{
    "id": "site", "kind": "vllm", "name": "사내 vLLM",
    "baseUrl": "http://vllm.example.internal:8000/v1",   // 표에 기본 주소가 있는 종류는 생략 가능
    "maxConcurrent": 2,                                  // 이 연결에 동시에 보내는 subagent 수 (vLLM KV 캐시 · API 사용량 한도)
    "request": { "retries": 0, "dropParams": ["repetition_penalty"] },   // 종류에 있는 항목만
    "models": [{ "id": "qwen3.6-coder-30b", "family": "qwen-coder", "contextWindow": 131072, "maxOutput": 16384 }]
  }],
  "main": { "connection": "site", "model": "qwen3.6-coder-30b", "thinking": "off" },
  "levels": [
    { "id": "light",  "label": "가벼운 작업", "use": "file search, reading, short reports",   "connection": "site", "model": "qwen3.6-coder-30b", "thinking": "off" },
    { "id": "normal", "label": "보통 작업",   "use": "defined code changes, test runs",       "connection": "site", "model": "qwen3.6-coder-30b", "thinking": "off" },
    { "id": "deep",   "label": "깊은 작업",   "use": "reviews, design decisions, hard bugs",   "connection": "site", "model": "qwen3.8-27b",       "thinking": "high" }
  ]
}
```

- 연결 id 는 DB 연결과 같은 규칙(`^[a-z][a-z0-9_-]{0,30}$`)이고, pi 의 provider id 는 `oxy-<연결 id>` 다.
- 작업 수준의 `use` 는 본 모델이 수준을 정할 때 읽는 설명이다 (subagent 도구 설명에 들어간다). 수준은 더하거나 지울 수 있다. 기본 세 개는 설치할 때 모두 기본 모델로 만든다.
- thinking 값은 그 모델이 지원하는 수준 안에서만 고를 수 있다 (vLLM 계열 프리셋, pi 내장 정보). 지원하지 않는 값이 남아 있으면 pi 가 가장 가까운 수준으로 낮춘다.

### 연결 종류 정의

`scripts/llm-connections.mjs` 의 `LLM_KINDS` 표. 설치 TUI · Tweak · pi extension · 상태 점검이 같은 표를 쓴다.
화면 문구 · 기본값 · 추천값은 표에 두고, 화면 코드와 extension 에는 종류 이름으로 나누는 분기를 두지 않는다.

| 필드 | 뜻 | vllm | openai | anthropic |
| --- | --- | --- | --- | --- |
| `label` · `hint` · `detail` | 화면 | `사내 vLLM` | `OpenAI 호환 서비스` (`외부망 테스트용`) | `Anthropic Claude` (`외부망 테스트용`) |
| `api` | 요청 형식 | `openai-completions` | `openai-completions` | `anthropic-messages` |
| `catalog` | 모델 정보 출처 | 계열 프리셋 | 계열 프리셋 (`generic` · `gpt-oss`) | pi 내장 카탈로그 (`vendor/pi/.../providers/data/anthropic.json`) |
| `baseUrl` | 기본 주소 (없으면 입력 필수) | 없음 | 없음 | `https://api.anthropic.com` |
| `listModels` | 모델 목록과 최대 길이를 가져오는 방법 | `GET <주소>/models` | 같음 | `GET <주소>/v1/models` (`x-api-key`) |
| `probe` | 연결할 때 테스트하는 확장 파라미터 | `top_k` 등 4개 | 없음 | 없음 |
| `request` | 요청 설정 항목 | 재시도 · 제외 파라미터 | 재시도 | 재시도 |
| `rateLimitHeader` | 분당 토큰 한도 응답 헤더 (있으면 맞춤 설정 제안) | 없음 | `x-ratelimit-limit-tokens` | `anthropic-ratelimit-input-tokens-limit` |
| `thinkingDefault` | thinking 선택 화면의 (추천) | `off` | `off` | `low` |
| `maxConcurrent` | 동시 요청 수 기본값 | 2 | 1 | 2 |
| `workspace` | 워크스페이스 ID(`anthropic-workspace-id` 헤더)를 쓰는지 (아래 Anthropic 워크스페이스) | 아니오 | 아니오 | 예 |

종류를 더할 때: 표 한 행, 모델 목록 · 점검 형식이 다르면 함수 하나. 단위 테스트가 모든 행의 필드와 함수를 확인한다.

### pi 에 적용하는 방법 (extension `oxy-llm`, 새로)

- extension 의 비동기 초기화에서 `llm.json` 을 읽고, 키를 **한 번만** 복호화해 연결마다 `pi.registerProvider("oxy-<id>", …)` 로 등록한다.
  - 키는 pi 프로세스의 메모리에만 있다. 환경변수 · `models.json` · 명령줄에 남지 않으므로 bash 도구로 실행한 명령이 키를 읽을 수 없다.
  - `models.json` 의 `!command` 는 요청할 때마다 실행되고 캐시되지 않으므로(pi 문서) 쓰지 않는다 (요청마다 PowerShell 복호화 약 0.5초).
  - 키의 `$` 와 앞의 `!` 는 pi 의 치환 규칙대로 `$$` · `$!` 로 바꿔 넘긴다.
  - 실측 (2026-11-12, pi 1.5.0): `oxy-claude` 로 등록한 Claude 모델이 `--list-models` 에 131.1K · 16.4K 로 보이고, 요청에 키가 그대로 실리며 `thinking: adaptive` · `effort: low` · `max_tokens: 16384` 로 나갔다.
- 모델 정보: 계열 프리셋(지금 `render-config.mjs` 의 `MODEL_FAMILIES`)이나 pi 내장 카탈로그를 바탕으로, 연결에 입력한 컨텍스트 길이와 응답 최대 길이를 덮어쓴다 (pi 내장값 1M · 128K 를 그대로 쓰지 않는다).
- `settings.json`: `defaultProvider` · `defaultModel` · `defaultThinkingLevel` 은 `main`, `enabledModels` 는 모든 연결의 모델 (`/model` 로 오간다). configure 가 `llm.json` 으로 만든다.
  - pi 에서 저장한 기본값을 지킨다 (2026-11-13, 사용자: "ctrl + s를 이용해 haiku를 기본 모델로 설정했음에도 이렇게 다시 돌아간거였어"). render 는 마지막으로 넣은 `main` 을 `agent/.oxy-llm-default.json` 에 적어 두고, 다음 render 때 `settings.json` 의 값이 그것과 다르고(pi `/model` Ctrl+S 로 바꿈) `llm.json` 의 `main` 은 그대로이며 등록된 연결의 모델이면 그 값을 둔다. Tweak 에서 기본 모델을 바꾸면 Tweak 값이 이긴다. 모델과 thinking 은 따로 본다. 기록 파일이 없던 설치본도 pi 의 값을 지킨다. 단위: `renderConfig: pi 에서 Ctrl+S 로 저장한 기본 모델을…`.
- subagent 의 자식 pi 에는 부모가 띄울 때만 키를 `OXY_LLM_INHERIT_KEYS` 로 넘기고, 자식의 extension 이 받자마자 `process.env` 에서 지운다 (자식이 실행하는 bash · MCP 서버에 남지 않는다. E2E 로 확인).
  처음 설계는 자식도 직접 복호화하는 것이었지만, 새 프로세스의 첫 DPAPI 복호화가 약 2초 걸려(같은 프로세스의 두 번째부터 0.4초, 2026-11-12 실측) subagent 마다 2초가 붙어서 바꿨다.
  같은 Windows 사용자는 어차피 secrets.json 을 복호화할 수 있으므로 노출 범위는 늘지 않는다.
- 복호화는 `installer/secrets.mjs` 의 `getSecrets` (PowerShell 한 번, .NET `ProtectedData`). `ConvertTo-SecureString` 은 보안 모듈을 불러오느라 1~2초 더 걸려 쓰지 않는다. 암호문 형식은 DB 비밀번호와 같다.
- `pi.registerProvider` 는 provider 단위 `compat` 를 모델에 적용하지 않으므로(실측: `max_completion_tokens` · `store` 가 나감) 종류의 compat 를 모델마다 합쳐 넣는다.
- 키를 복호화하지 못하면(다른 Windows 사용자, secrets.json 손상) 그 연결만 등록하지 않고, 대화형이면 알림으로 원인과 해결 방법(Tweak 에서 키 다시 입력)을 보인다.

### subagent 와 작업 수준 (oxy-jobs)

- `subagent` 도구에 `level` 을 더한다 (`tasks[]` 의 항목마다도). 값은 작업 수준 id, 설명은 각 수준의 `use`. 도구 설명: 일을 할 수 있는 가장 낮은 수준을 고른다.
- 자식의 연결 · 모델 · thinking 은 다음 순서로 처음 정해진 것: 도구의 `level` → agent 파일 frontmatter 의 `level` → frontmatter 의 `provider`·`model`·`thinking` → 부모의 지금 모델과 thinking.
  기본 agent 의 `level`: scout = `light`, worker = `normal`, reviewer = `deep`.
- 동시 실행 제한은 연결마다 (`maxConcurrent`, 없으면 `OXY_LLM_MAX_CONCURRENT` · 종류의 기본값). 사내 vLLM 이 꽉 차도 다른 연결로 가는 작업은 기다리지 않는다.
  Tweak 의 실행 제한에 있는 `subagent 동시 실행 수`(`OXY_LLM_MAX_CONCURRENT`)는 연결 편집의 `동시 요청 수` 로 옮긴다.
- 작업 목록 · 모니터(§3 상태 파일)에는 작업마다 수준 · 연결 · 모델 · thinking 을 보인다.

### 화면: 설치

- LLM 단계: `연결 종류를 선택하세요`(표의 순서, 사내 vLLM 이 (추천)) → 연결 이름(기본값은 종류 id) → 서버 주소(기본 주소가 있으면 미리 채움) → API 키(가림) →
  모델 목록 가져오기 → 확장 파라미터 테스트(`probe` 가 있는 종류만) → 사용량 제한 맞춤 설정 제안(헤더가 있을 때만). 위치 표시는 그대로 `4/8 LLM`.
- 모델 단계: 이 연결에서 쓸 모델 선택(여러 개) → 모델마다 컨텍스트 길이 · 응답 최대 길이 → 모델 계열(계열이 있는 종류만) → 기본 모델 → 기본 thinking 수준.
  - 컨텍스트 길이의 처음 값은 서버가 알려 준 최대 입력 길이다. 설명: `사내 vLLM과 같은 조건으로 테스트하려면 사내 컨텍스트 길이를 입력하세요.`
  - thinking 화면은 지원하는 수준이 둘 이상일 때만 나온다. 처음 포커스는 지금 값, 신규 설치는 표의 `thinkingDefault` (추천).
  - 작업 수준 세 개는 기본 모델로 만든다 (확인 단계 요약에 그렇게 보이고, 바꾸는 곳은 Tweak).
- 설치에서는 연결 하나만 등록한다. 다른 연결은 Tweak 에서 더한다 (설치 단계 흐름을 늘리지 않는다).
- 작업 수준이 기본 모델(`llm.json` 의 `main`)과 같으면 "기본 모델" 이라는 뜻으로 보고, subagent 는 지금 대화의 모델을 쓴다 (thinking 은 수준의 것). 다른 모델로 따로 지정한 수준은 그대로 (`resolveLevelFor`, 2026-11-14). 이유: pi 에서 Ctrl+S 로 기본 모델을 Haiku 로 바꿔도 수준은 설치 때의 vllm/qwen 그대로라, subagent 가 그 연결(분당 입력 7,000 · 출력 1,000 토큰인 Groq 테스트 계정)로 가서 첫 요청(약 8.7 ~ 9.3K 토큰)부터 413 · 429 로 실패했다.
- 확인 단계 요약: `LLM 연결` 행(`사내 vLLM · site · API 키 저장됨`), `모델` 행(`qwen3.6-coder-30b · 128K · thinking off`), `작업 수준` 행(`세 수준 모두 기본 모델`).
- 줄 입력 모드: LLM 단계 입력이 둘(종류, 이름), 모델 단계 입력이 늘어난다. `tests/installer-sandbox.sh` 의 입력 번호를 함께 고친다.

### 화면: Tweak (허브 원칙 그대로)

LLM 연결 하위 메뉴는 DB 연결과 같은 구성이다. 한 항목을 선택해 그것만 바꾸고 바로 저장한다.

| 하위 항목 | 화면 | 저장 |
| --- | --- | --- |
| 연결 목록의 각 연결 | `편집…` · `연결 테스트` · `삭제…` (DB 연결과 같음). 편집은 그 연결의 주소 · 키 · 모델 · 요청 설정을 다시 입력하고, 현재 값이 기본값이다 | 편집 마지막 화면의 Enter 가 `저장` (DB 연결 편집과 같음) |
| `+ 새 연결 추가…` | 설치 LLM 단계 + 모델 단계와 같은 화면 (기본 모델 · thinking 화면은 빼고) | 마지막 화면의 Enter 가 `저장` |
| 기본 모델 | 등록된 모든 연결의 모델 목록(값 열에 연결 이름 · 컨텍스트) → thinking 수준 | 각 화면에서 바로 저장 |
| 작업 수준 | 수준 목록(값 열에 `연결/모델 · thinking`) + `+ 수준 추가…`. 수준 하나를 선택하면 모델 → thinking (→ 이름 · 설명) | 각 화면에서 바로 저장 |

- API 키: 저장된 키가 있으면 `저장된 키 유지`(현재) · `새 키 입력…` · `저장된 키 삭제`(확인 팝업). DB 비밀번호와 같은 문구 구조다. 키는 화면 · 로그 · llm.json 에 보이지 않는다.
- 연결 삭제: 기본 모델이나 작업 수준이 그 연결을 쓰고 있으면 삭제할 수 없다. 이유(`기본 모델과 작업 수준 2개가 이 연결을 사용합니다`)와 할 일(`먼저 다른 연결의 모델로 바꾸세요`)을 보인다.
- 저장 결과: `LLM 연결 설정을 저장했습니다. pi를 다시 시작하면 적용됩니다.`

### Anthropic 워크스페이스 (조직 API 키)

진행 상태: [진행판](dev-board.md) 의 `anthropic-ws` 행.

요청 (사용자, 2026-11-12): 조직 API 키는 `anthropic-workspace-id` 헤더가 필요하다.
결정된 사항 (사용자, 2026-11-12: "워크스페이스 결정은 권장안대로 반영하고 커밋해줘")
- 설치 확인 단계 요약의 워크스페이스는 `LLM 연결` 행 끝이 아니라 따로 한 행으로 둔다.
- 워크스페이스 선택 화면의 설명은 74칸 안에 들어가게 두 문장으로 나눈다.

공식 문서([인증 · 워크스페이스 선택](https://platform.claude.com/docs/ko/manage-claude/authentication#select-a-workspace), 2026-11-12 확인):
특정 워크스페이스용으로 만든 키는 워크스페이스 ID 없이 쓰고, **워크스페이스가 지정되지 않은 키는 모든 요청에 `anthropic-workspace-id` 헤더**가 있어야 한다.
헤더가 없으면 HTTP 400 `This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header …`,
잘못된 형식이면 400 `anthropic-workspace-id header must be a valid workspace ID.`, 없거나 권한이 없는 워크스페이스면 404 `Workspace <id> not found.`.
ID 는 Claude Console 의 Settings → Workspaces 화면 **ID** 열에 있고 `wrkspc_` 로 시작한다.
워크스페이스가 지정되지 않은 개인 · 서비스 계정 키는 Admin API 의 워크스페이스 목록(`GET /v1/organizations/workspaces?include_default=true`)을 부를 수 있다 (키 사용자의 권한에 따라 거부될 수 있다).

- `llm.json`: anthropic 연결에 선택 값 `"workspaceId": "wrkspc_…"`. 비밀값이 아니므로 llm.json 에 둔다. 종류 표의 `workspace: true` 인 종류만 쓴다 (지금은 anthropic).
- 값이 있으면 **모든 요청**에 `anthropic-workspace-id` 헤더를 붙인다: pi provider 등록(`headers`), 모델 목록, tool calling 점검, 상태 점검.
- 화면 (설치 LLM 단계 · Tweak 의 `+ 새 연결 추가…` · `편집…` 공통). API 키 다음, 모델 목록을 가져올 때:
  1. 모델 목록이 위의 400(워크스페이스 미지정)으로 실패하면 `워크스페이스를 선택하세요` 화면을 보인다.
     - 설명 두 줄: `이 API 키는 워크스페이스가 지정되지 않았습니다.` / `요청마다 워크스페이스 ID를 보내야 합니다.` (한 문장이면 74칸을 넘는다)
     - 워크스페이스 목록 조회가 되면 목록(`이름` · 값 열에 ID, 기본 워크스페이스는 이름 `기본 워크스페이스`)과 맨 아래 `직접 입력…`. 보관(archived)된 것은 뺀다.
     - 목록 조회가 안 되면 바로 입력 화면 `워크스페이스 ID` (설명 `Claude Console의 Settings → Workspaces 화면 ID 열에서 확인할 수 있습니다.`, 예 `wrkspc_01Jw…`).
       `wrkspc_` 로 시작하지 않으면 입력 화면에서 `워크스페이스 ID는 wrkspc_로 시작합니다.` 오류.
  2. 고른 ID 로 모델 목록을 다시 가져온다. 404 면 `이 키로 사용할 수 없는 워크스페이스입니다.` 와 함께 1 로 돌아간다.
  3. 키가 워크스페이스용이면(첫 요청이 성공) 이 화면은 나오지 않고 `workspaceId` 를 두지 않는다.
- `편집…`: 저장된 `workspaceId` 가 있으면 그 값으로 먼저 요청한다. 성공하면 화면 없이 유지, 실패하면(400 · 404) 1 의 화면을 보인다 (처음 포커스는 저장된 값).
  키를 워크스페이스용 키로 바꾸면 저장된 ID 로도 성공할 수 있으므로, ID 를 지우는 길은 1 의 목록 맨 아래 `사용 안 함`(저장된 값이 있을 때만)이다.
- Tweak 연결 목록의 오른쪽 상세와 설치 확인 단계 요약: `워크스페이스  wrkspc_…` 행 (값이 있을 때만, `LLM 연결` 행 바로 아래).
  `LLM 연결` 행 끝에 붙이면 80칸에서 줄이 넘어가고 ` · ` 를 세 번 잇게 되어 따로 둔다 (2026-11-12 캡처로 확인).
- 상태 점검: 묶음 제목 아래 첫 줄에 워크스페이스가 있으면 `PASS 워크스페이스 wrkspc_…`. 400(미지정)으로 실패하면
  FAIL `이 API 키는 워크스페이스가 지정되지 않았습니다` + `→ tweak.cmd의 LLM 연결에서 이 연결을 편집해 워크스페이스를 선택하세요`.

구현 순서와 확인 방법
1. `workspaceId` · 모든 요청의 헤더 · 오류 판정 (`scripts/llm-connections.mjs`, oxy-llm) — 자동 검증: 단위 + E2E / 실측: 실제 조직 키 [승인 필요: 과금 LLM]
2. 상태 점검의 PASS · FAIL 줄 (`scripts/llm-check.mjs`) — 자동 검증: E2E / 실측: 실제 조직 키로 `verify.sh`
3. 화면: 설치 LLM 단계 · Tweak 추가 · 편집 — 자동 검증: 단위 + `just tui-test` + `tests/installer-sandbox.sh` / 실측: `tests/tui-capture/tuicap.sh` mintty 80×24 캡처

완료 조건: 모든 단계 + 실제 조직 키로 모델 목록 · 대화 · 상태 점검, 설치본 반영 뒤 `verify.sh` [승인 필요: 실제 설치본].

정할 것
- 없음.

### 상태 점검 (`verify.sh` 의 LLM 절)

- 연결마다 한 묶음: `7. LLM 연결: site (사내 vLLM)`. 키를 복호화할 수 있는지 → 모델 목록에 등록한 모델이 있는지 → 짧은 요청 하나로 tool call 이 구조화되어 오는지.
- vLLM 전용 안내(`--enable-auto-tool-choice` 등)와 샘플링 파라미터 거부 확인은 `probe` 가 있는 종류만 한다.
- 기본 모델과 작업 수준이 가리키는 연결 · 모델이 모두 있는지 확인한다.

## 12. 터미널 글꼴 D2Coding

`docs/pi-tui-spec.md` §8 의 설치 쪽이다. 글꼴 고르기 화면은 두지 않는다 (pi 테마와 같이 하네스 자료로 늘 설치, 사용자 결정 2026-11-13 "D2Coding 폰트를 패킹해서 사용"). 진행 상태: [진행판](dev-board.md) 의 `pi-tui/8` 행.
승인 (사용자, 2026-11-13: "변경되면 보여주고 8단계 진행하자").

### 작업 줄

| 흐름 | 위치 | 작업 줄 | 결과 글 |
| --- | --- | --- | --- |
| 설치 · 다시 설정 | 등록 항목 작업(`PATH 등록` · `Windows Terminal 프로필 등록` · `바탕화면 바로가기 등록`) **앞** | `글꼴 설치 (D2Coding)` | `새로 설치` · `이미 있음` · `번들에 없어 건너뜀` |
| 업데이트 | `설정 파일 다시 생성` 뒤, `Windows Terminal 프로필 갱신` **앞** | `글꼴 설치 (D2Coding)` | 위와 같다. 우리가 깐 글꼴의 버전이 번들과 다르면 `새 버전으로 바꿈` |
| 제거 | `바탕화면 바로가기 해제` 뒤, `설치 기록 삭제` 앞 | `글꼴 제거 (D2Coding)` | 우리가 깐 경우만 줄이 나온다. `지움` · 사용 중이라 파일을 지우지 못하면 `사용 중이라 파일을 남김` (등록은 지운다) |

- 등록 항목보다 앞에 두는 이유: Windows Terminal 프로필 · 바로가기가 글꼴 이름을 가리키므로 글꼴이 먼저 있어야 한다.
- 실패해도 설치를 멈추지 않는다: 작업 줄은 노란색 `!` 와 이유(`글꼴을 등록하지 못했습니다: <이유>`)를 보이고 다음 작업으로 간다. 이유는 줄 끝에 놓고, 74칸을 넘으면 다음 줄에 들여써서 잇는다. 터미널은 지금 글꼴로 동작한다.
- 확인 단계 요약 · 완료 화면에는 줄을 더하지 않는다 (pi 테마와 같다).
- `--sandbox` 에서는 sandbox 폴더에 복사 기록만 남기고 레지스트리 · 시스템 글꼴 목록을 건드리지 않는다.

### 동작 (system.mjs, 부모 구현)

- 이미 있음 판정: 글꼴 이름이 정확히 `D2Coding` 인 글꼴이 시스템(`HKLM\…\Fonts`) 이나 사용자(`HKCU\…\Fonts`) 에 등록되어 있으면 그것을 쓴다. `D2Coding ligature` · `D2Codingligature Nerd Font` 처럼 이름이 다른 글꼴은 해당하지 않는다 (이 PC 실측, `docs/pi-tui-spec.md` §1).
- 새로 설치: 번들의 두 TTF 를 `%LOCALAPPDATA%\Microsoft\Windows\Fonts\` 에 복사하고 `HKCU\Software\Microsoft\Windows NT\CurrentVersion\Fonts` 에 `D2Coding (TrueType)` · `D2Coding Bold (TrueType)` 를 쓴 뒤 `AddFontResource` + `WM_FONTCHANGE` 로 알린다. 설치 기록(`reg.font`)에 `{ version, files }` 를 남긴다.
- 제거: `reg.font` 가 있을 때만 레지스트리 값과 파일을 지운다. 사용 중인 파일을 다음 로그인 때 지우게 예약하는 것은 관리자 권한이 필요해서 하지 않는다 (구현 중 바꿈, 2026-11-13).
- 구현 (1, 부모, 2026-11-13): `installer/system.mjs` 의 `FONT_FACE` · `FONT_FILES` · `fontBundle()` · `fontRegistered()` · `installFont(prev) → { text, record }` · `removeFont(record) → 결과 글`, `minttyExe()`, `addTerminalProfile` 의 `font`, `addShortcut` 의 mintty. 단위 `tests/unit-tui.test.mjs` "글꼴 D2Coding". 이 PC 실측(읽기만): `fontRegistered()` = `user`, `fontBundle().version` = `1.4.0`, mintty `C:\Program Files\Git\usr\bin\mintty.exe`. `verify.sh` → `PASS D2Coding 글꼴 (사용자 글꼴)`.

### Windows Terminal 프로필 · 바로가기 (§10 표를 바꾼다)

- `Oxygen Pi` 프로필에 `"font": { "face": "D2Coding" }` 를 더한다 (글꼴이 있을 때만. 글자 크기는 정하지 않는다).
- Windows Terminal 을 쓰지 않는 Git Bash 바로가기는 콘솔 창 대신 mintty 로 연다 (`docs/pi-tui-spec.md` D7 (b)):
  `"<Git>\usr\bin\mintty.exe" -o Font=D2Coding -i "<Git 아이콘>" /usr/bin/bash --login -i -c "source '<설치>/env.sh' && cd ~ && exec bash -i"`.
  mintty 가 없으면 지금처럼 `bash.exe` 를 연다. `~/.minttyrc` 는 건드리지 않는다. 명령 프롬프트 · PowerShell 바로가기는 바꾸지 않는다.
- 업데이트의 `Windows Terminal 프로필 갱신` · `바탕화면 바로가기 갱신` 이 위 내용을 그대로 다시 쓴다 (§10).

### 상태 점검

- `verify.sh` 에 한 줄: `D2Coding 글꼴` PASS (`사용자 글꼴` · `시스템 글꼴`) / 없으면 WARN `터미널은 지금 글꼴로 동작합니다. install.cmd 의 업데이트로 설치하세요.`

### 구현 순서와 확인 방법

1. `system.mjs` 글꼴 판정 · 설치 · 제거, 프로필 `font.face`, mintty 바로가기 (부모) — 자동 검증: 단위 (이미 있음 · 새로 설치 · 다른 이름 글꼴 · sandbox · 제거 판정), `bash tests/installer-sandbox.sh` (WT 조각의 `font.face`, 바로가기 대상).
2. 작업 줄 (tui-implementer) — 자동 검증: `just tui-test` · `bash tests/installer-sandbox.sh`. 실측: mintty 80×24 설치 · 업데이트 · 제거 진행 화면 캡처.
3. 설치본 업데이트 [승인 필요: 실제 설치본] — 실측: WT `Oxygen Pi` 프로필과 바로가기가 D2Coding 으로 열림, `verify.sh` 의 글꼴 줄.

### 정할 것

- 없음 (이 절의 승인만 남음)

## 13. 설치 폴더에서 업데이트와 패치 노트

요청 (사용자, 2026-11-16): README 의 `install.cmd` 지원 작업에 "업데이트"가 있는데 설치 폴더의 `install.cmd` 에서는 업데이트가 꺼져 있다 → "실제 업데이트 기능을 추가하고 기존안을 유지하자".
승인 (사용자, 2026-11-16: "추천안으로 갈게, 업데이트 시에는 패치 노트도 필요할 것 같으니 해당 버전의 패치 노트를 동봉하도록 해줘, 버전이 지난 패치노트는 레포지토리에서만 별도로 아카이빙하고"). D1~D3 은 모두 (a).
화면 · 흐름은 cli-harness-implementer (`installer/*.mjs`), 넘김 스크립트 · 압축 풀기 · 패치 노트 파일과 번들 검사는 부모가 구현한다.

지금: 업데이트는 새 번들 폴더의 `install.cmd` 에서만 된다. 설치 폴더에서 실행하면 메뉴의 `업데이트` 가 `사용 불가` 다 (`install.mjs` `sameBundle`).
막는 이유: 설치 폴더의 설치 화면이 실행되는 동안에는 그 폴더의 `runtime/node/node.exe` · `bin/oxy-tui.exe` 가 잠겨 있어 덮어쓸 수 없다.

### 흐름

1. 설치 관리 메뉴의 `업데이트` 를 설치 폴더에서도 켠다. 값 열: 설치 폴더에서 실행했으면 `새 번들 위치 입력`, 새 번들에서 실행했으면 지금처럼 `v0.1.0에서 v0.1.1으로`.
2. (설치 폴더에서 실행한 경우만) 입력 화면 `새 번들 위치`: 압축을 푼 번들 폴더 또는 `oxygen-pi-YYYYMMDD.zip` 파일 경로.
   - 처음 값: 사용자 `Downloads` 에 `oxygen-pi-*.zip` 이 있으면 가장 최근 것, 없으면 빈 칸.
   - 확인: 폴더면 `install.cmd` · `VERSION` · `installer/install.mjs` 가 있어야 하고 설치 폴더 자신이면 안 된다. zip 이면 파일이 있어야 한다. 아니면 그 자리에서 오류 줄 (`번들 폴더가 아닙니다: install.cmd 가 없습니다` 등).
3. zip 이면 작업 줄 두 개:
   - `무결성 확인`: 같은 폴더에 `<zip>.sha256` 이 있으면 비교한다. 다르면 오류로 멈추고 입력 화면으로 돌아간다. 없으면 D1.
   - `번들 압축 풀기`: Windows 내장 `tar.exe` 로 `%TEMP%\oxygen-pi-update-<시각>\` 에 푼다. 그 안의 번들 폴더(최상위 폴더 하나)를 새 번들로 쓴다.
4. 패치 노트 (아래 "패치 노트" 절)를 보인 뒤 확인 팝업 (지금 업데이트 확인과 같은 모양): 요약 `설치 폴더` · `새 번들` · `버전 v<현재>에서 v<새>로` · `유지`. 버튼 `업데이트 시작` / `업데이트 취소`. 새 번들의 버전이 같거나 낮으면 D2.
5. 넘기기: 설치 화면은 `%TEMP%\oxygen-pi-update-<시각>.cmd` (Git Bash 에서는 `.sh`) 넘김 스크립트를 쓰고 끝난다. 넘김 스크립트는 새 번들의 `install.cmd --update` 를 실행한다.
   - `install.cmd` · `install.sh` 는 설치 화면이 끝난 뒤 넘김 스크립트가 있으면 마지막 줄에서 제어를 넘긴다 (`call` · `source` 없이 넘겨 돌아오지 않는다: 업데이트가 설치 폴더의 `install.cmd` 자체를 바꾸기 때문).
6. 새 번들의 `install.cmd --update`: 등록된 설치가 있고 그 폴더가 이 번들과 다르면 메뉴를 건너뛰고 지금의 업데이트 흐름으로 바로 들어간다 (psmux 세션 확인 → 새 구성요소 선택 → 파일 복사 → 설정 파일 다시 생성 → 프로필 · 바로가기 갱신 → 글꼴 → 상태 점검 여부). 확인 팝업은 4에서 받았으므로 다시 묻지 않는다. 그 밖의 경우 `--update` 는 무시하고 평소처럼 시작한다.
7. 정리: D3.

- 줄 입력 모드에서도 같은 순서다 (입력 화면은 줄 입력, 확인은 번호).
- `파일 복사` 는 npm 패키지 폴더(`vendor/pi` · `vendor/dbhub`)를 덮어쓰지 않고 지운 뒤 새로 복사한다 (`docs/upgrade-check-spec.md` §8.4). 흐름 · 문구는 바뀌지 않는다.
- 업데이트를 취소하거나 오류로 멈추면 넘김 스크립트를 쓰지 않으므로 설치 폴더의 `install.cmd` 는 그대로 끝난다.
- README `설정 변경, 업데이트, 제거` 표의 `install.cmd` 행(`처음부터 다시 설정, 업데이트, 상태 점검, 제거`)은 이 절이 구현되면 사실이 된다. 구현 전에는 README 를 올리지 않는다.

### 패치 노트

- 저장소 루트의 `PATCH_NOTES.md` 는 `VERSION` 과 같은 버전 하나의 패치 노트다. 번들에 들어가고, 설치하면 설치 폴더에도 복사된다.
- 지난 버전의 패치 노트는 `docs/patch-notes/v<버전>.md` 에 보관한다. 이 폴더는 저장소에만 두고 번들에서 뺀다 (`package-bundle.sh` 제외 목록).
- 형식: 첫 줄 `# v<버전> (<날짜>)`, 그 아래 `## 새 기능` · `## 바뀐 점` · `## 고친 점` 가운데 해당하는 절과 한 줄짜리 목록. 사용자가 알아볼 동작만 적는다 (내부 구현 · 파일 이름은 쓰지 않는다).
- 버전을 올릴 때: 지금 `PATCH_NOTES.md` 를 `docs/patch-notes/v<지난 버전>.md` 로 옮기고, 새 `PATCH_NOTES.md` 를 쓴 뒤 `VERSION` 을 올린다.
- 검사: `package-bundle.sh` (와 `--check`) 는 `PATCH_NOTES.md` 가 없거나 첫 줄의 버전이 `VERSION` 과 다르면 번들을 만들지 않는다.
- 업데이트에서 보이기: 확인 팝업 바로 앞에서 새 번들의 `PATCH_NOTES.md` 를 상태 점검과 같은 방식(화면 밖 출력, `ui.outside`)으로 보인다. 제목 `v<새 버전> 패치 노트`, 본문은 마크다운 기호(`#` · `-`)를 뺀 글, 끝에 `계속`. 새 번들에서 직접 업데이트할 때와 설치 폴더에서 업데이트할 때 모두 보인다.
  - 여러 버전을 건너뛰어도 번들에는 새 버전의 노트 하나만 있으므로 그것만 보인다. 지난 노트는 저장소의 `docs/patch-notes/` 에서 본다.
  - 새 번들에 `PATCH_NOTES.md` 가 없으면(이 절 이전 번들) 보이지 않고 넘어간다.
- 확인 팝업 요약에 `패치 노트` 행: `v<새 버전> (<항목 수>개 항목)`. 완료 화면 다음에 할 일에 `패치 노트   <설치 폴더>\PATCH_NOTES.md` 행.

### 정한 것

- D1 `.sha256` 이 없는 zip: (a) 경고 줄 `! 무결성 확인   확인을 건너뜁니다: 무결성 파일(.sha256)이 없습니다` 를 보이고 계속 (작업 줄 경고의 `<경고>: <이유>` 형식) (권장: 직접 옮긴 zip 만 따로 다니는 경우가 흔하다) (b) 멈춘다.
- D2 새 번들의 버전이 같거나 낮을 때: (a) 확인 팝업 요약에 `같은 버전으로 다시 설치합니다` / `이전 버전으로 되돌립니다` 를 보이고 진행 (권장: 지금 업데이트도 이전 번들로 되돌리기를 안내한다) (b) 막는다.
- D3 압축을 푼 임시 폴더: (a) 다음에 `install.cmd` 를 실행할 때 하루 넘은 `%TEMP%\oxygen-pi-update-*` 를 지운다 (권장: 업데이트 중인 설치 화면은 자기 폴더를 지울 수 없다) (b) 남겨 두고 완료 화면에 경로를 보인다.
- D4 이 기능을 내보낼 버전과 첫 패치 노트의 내용: 부모가 초안을 쓰고 사용자가 정한다.

### 구현 순서와 확인 방법

1. 화면 없는 부분 (부모): `installer/update-bundle.mjs` (번들 판정 · zip 무결성 · 압축 풀기 · 버전 비교 · 패치 노트 읽기 · 넘김 스크립트 · 임시 폴더 정리), `install.cmd` · `install.sh` 의 넘김 (`OXY_UPDATE_HANDOFF`), `package-bundle.sh` 의 패치 노트 검사와 `docs/patch-notes` 제외, `PATCH_NOTES.md` · `docs/patch-notes/` — 자동 검증: 단위 (`tests/unit-tui.test.mjs` "설치 폴더에서 업데이트"), `package-bundle.sh --check`.
2. `install.mjs` 연결 (cli-harness-implementer): 메뉴 값 열, 입력 화면, zip 작업 줄, 패치 노트 보이기, 확인 팝업 요약, 넘김 스크립트 쓰기, `--update` 인자, 완료 화면 줄, 시작할 때 D3 정리 — 자동 검증: `just tui-test` · `bash tests/installer-sandbox.sh` 에 "설치 폴더에서 zip 으로 업데이트" · "폴더로 업데이트" · "무결성 불일치" · "`.sha256` 없음" 시나리오. 실측: mintty 80×24 메뉴 · 입력 · 패치 노트 · 확인 · 업데이트 진행 캡처.
3. README 커밋 (2 다음) · 설치본 업데이트 [승인 필요: 실제 설치본] — 실측: 설치 폴더의 `install.cmd` 에서 새 번들 zip 으로 업데이트, `verify.sh` FAIL 0.

## 14. Tweak 실행 제한

진행 상태: [진행판](dev-board.md) 의 `job-lifecycle` 행 (단계 `job-lifecycle/8`). 근거: `docs/job-lifecycle-spec.md` §2 원칙 5 · §5 · §6 · §8 단계 8.

요청 (사용자, 2026-12-16): 작업 유형별 시간 제한 — 값은 Tweak 실행 제한에서 바꾼다 (`docs/job-lifecycle-spec.md` §2 원칙 5, D1 ~ D13 승인).
결정된 사항 (사용자, 2026-12-17): 화면 단계(6b · 7b · 8)로 넘어간다.
결정된 사항 (사용자, 2026-12-17, 부모가 전한 AskUserQuestion 답의 레이블 원문): 이 절을 승인했다 (`docs/dev-process.md` §2 T2). D1 "2행만 (Recommended)", D2 "비슷한 항목 옆 (Recommended)", D3 "모든 행에 붙임 (Recommended)". D4 는 묻지 않았고 부모가 권장안 (a) 1440분으로 정했다 (사용자가 바꿀 수 있음). 아래 정한 것.

### 지금 (HEAD 27930cc)

- 허브의 7번째 `실행 제한` → 목록 `변경할 값을 선택하세요` (`installer/tweak.mjs` `LIMITS`) → 행 하나를 선택 → 입력 화면(헤더는 레이블, Enter 는 `저장`) → `agent/oxy.env` 에 그 키 한 줄만 쓰고(`mergeEnv`) 목록으로 돌아와 결과 줄을 보인다. 저장은 sandbox 에 설치한 복사본의 `agent/oxy.env` 에서만 확인한다 (§9).

| # | 레이블 | 값 열 (기본) | 설정 변수 | 범위 |
| --- | --- | --- | --- | --- |
| 1 | 명령 출력 최대 길이 | `12000자` | `OXY_TOOL_OUTPUT_MAX_CHARS` | 1 이상 |
| 2 | 파일 읽기 최대 길이 | `40000자` | `OXY_READ_MAX_CHARS` | 1 이상 |
| 3 | 반복 호출 허용 횟수 | `3회` | `OXY_REPEAT_LIMIT` | 1 이상 |
| 4 | 세션 자동 전환 기준 | `컨텍스트 50%` | `OXY_FLOW_ROLLOVER_PCT` | 1 이상 |
| 5 | 백그라운드 작업 동시 실행 수 | `4개` | `OXY_JOBS_MAX_CONCURRENT` | 1 이상 |
| 6 | 작업 기록 보관 개수 | `10개` | `OXY_FLOW_KEEP` | 1 ~ 100 (`docs/flow-rollback-spec.md` O6: 목록 맨 아래) |

- 값 열: 저장한 값이 없으면 `<기본> (기본값)`, 있으면 `<값> (기본값 <기본>)`. 줄 입력 모드에는 맨 아래 `← 이전` 이 더 있다.
- 검증 문구: 상한이 있으면 `1 이상 <상한> 이하의 정수를 입력하세요`, 없으면 `1 이상의 정수를 입력하세요`.
- 결과 줄: `✓ 저장했습니다: <레이블> = <값>` (기본값과 같으면 끝에 ` (기본값)`).
- 적용 시점: extension 은 pi 가 시작할 때 값을 읽고, `oxy` 는 실행할 때마다 `env.sh` 로 `oxy.env` 를 읽는다. 저장한 뒤에 시작한 pi 부터 적용된다.
- 0 은 "끔" 이 될 수 없다: extension 의 `envInt` (`agent/extensions/_lib/common.ts`) 는 0 이하 · 숫자가 아닌 값이면 기본값을 쓴다. Tweak 은 1 이상만 받는다.

### 새 행 (D1 · D2 · D4)

| 위치 | 레이블 | 값 열 (기본) | 단위 · 기본 | 범위 · 검증 문구 | 설정 변수 | 관련 정보 | 설명 (포커스 · 입력 화면 맥락) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2 (명령 출력 최대 길이 다음) | 명령 실행 시간 제한 | `120초 (기본값)` | 초 · 120 | 1 ~ 상한. 상한은 `OXY_BASH_TIMEOUT_MAX` 의 값, 없으면 600. `1 이상 600 이하의 정수를 입력하세요` | `OXY_BASH_TIMEOUT` | 적용 대상 `bash` · 최대 `600초` · 설정 변수 | `에이전트가 시간을 정하지 않은 명령은 이 시간이 지나면 중단합니다.` (65칸) |
| 7 (백그라운드 작업 동시 실행 수 다음) | subagent 실행 시간 제한 | `60분 (기본값)` | 분 · 60 | 1 ~ 1440. `1 이상 1440 이하의 정수를 입력하세요` | `OXY_SUBAGENT_MAX_MINUTES` | 적용 대상 `oxy-jobs` · 설정 변수 | `subagent가 이 시간 안에 끝나지 않으면 중단합니다.` (49칸) |

- 바뀐 뒤의 목록 (줄 입력 번호): 1 명령 출력 최대 길이 · 2 명령 실행 시간 제한 · 3 파일 읽기 최대 길이 · 4 반복 호출 허용 횟수 · 5 세션 자동 전환 기준 · 6 백그라운드 작업 동시 실행 수 · 7 subagent 실행 시간 제한 · 8 작업 기록 보관 개수 · 9 `← 이전`. 작업 기록 보관 개수는 맨 아래에 남는다 (O6).
- 레이블 열의 폭은 그대로 `백그라운드 작업 동시 실행 수` (28칸) 이다. 새 레이블은 19칸 · 23칸.
- `명령 실행 시간 제한` 의 값 열은 실제로 걸리는 값이다: 저장한 값(없으면 기본)이 상한보다 크면 (oxy.env 를 직접 고친 경우) `600초 (상한)` 을 보인다. extension 도 상한으로 줄인다 (`oxy-bash-timeout.ts` `Math.min(def, max)`).
- 모델이 `timeout` 을 직접 주면 그 값이 상한까지 쓰인다. 이 행은 모델이 주지 않은 명령에만 걸린다 (설명 문장이 그렇게 말한다).
- `subagent 실행 시간 제한` 은 subagent 가 시작한 뒤부터 센다 (슬롯 · vLLM 대기는 빼고, `docs/job-lifecycle-spec.md` §5). 넘으면 그 subagent 를 끝내고 `stopped` 와 이유를 남긴다.
- 비대화형(`pi -p`)이 끝나기 전에 남은 작업을 기다리는 시간은 이 값 + 5분을 따른다 (`docs/job-lifecycle-spec.md` D14). 이 행을 바꾸면 그 대기도 함께 바뀌고, Tweak 에는 따로 행이 없다.
- 문구는 모두 74칸 이내다 (`displayWidth` 로 잼). 회색 한글은 없다: 레이블 · 값 · 설명은 지금 행과 같은 색이다.

### Tweak 에 두지 않는 값 (oxy.env 로만)

| 설정 변수 | 기본 | 두지 않는 이유 |
| --- | --- | --- |
| `OXY_BASH_TIMEOUT_MAX` | 600초 | 모델이 직접 시간을 줄 때만 쓰이는 상한이다. 시간을 주지 않은 명령에 걸리는 값은 `명령 실행 시간 제한` 이다 (모델이 `timeout` 을 주는 빈도는 재지 않았다). 이 행의 입력 상한으로 쓴다 |
| `OXY_JOBS_IDLE_NOTICE` | 10분 | 알림만 하고 끝내지 않는다. 알림은 다음 요청에 실려 가 따로 비용이 들지 않는다 |
| `OXY_SUBAGENT_IDLE_NOTICE` | 15분 | 위와 같다 |
| `OXY_JOBS_LOG_MAX_MB` | 20 MB | 디스크 보호값이다. 기록된 작업 로그의 최대가 62.8KB 라 바꿀 일이 드물다 (`docs/job-lifecycle-spec.md` §5 실측) |
| `OXY_JOBS_SWEEP_SEC` | 30초 | `docs/job-lifecycle-spec.md` §6 에서 Tweak 밖으로 정했다 |
| `OXY_JOBS_MAX_MINUTES` | 60분 | 단계 9 (`background` 의 `service` · `timeout` 인자, 과금 측정 미승인) 전에는 읽는 코드가 없다 (HEAD 27930cc 에서 `agent/extensions` 검색 결과 없음). 행을 두면 아무것도 바꾸지 않는 값이 된다. 단계 9 가 승인되면 이 절에 행을 더하고 줄 입력 번호를 다시 고친다 |
| `*_MS` (`OXY_JOBS_SWEEP_MS` 등) | – | 시험 전용 |

### 화면 (mintty 80×24, 단일 열 · 모형)

`명령 실행 시간 제한` 을 300 으로 저장한 직후. 배너 · 위치는 2026-12-17 `bin/oxy-tui.exe demo hub` 텍스트 캡처를 따랐고, 목록 이하는 지금 규칙(§3)으로 그린 모형이다. 빈 줄의 정확한 자리는 `view_a.rs` `assemble` 이 정하고, 구현 뒤의 실제 캡처가 이 모형을 대신한다.

```
   ██████╗ ▀▀▄      ██████╗ ███████╗███╗   ██╗  ██████╗ ██╗             v0.1.0
  ██╔═══██╗▄▀      ██╔════╝ ██╔════╝████╗  ██║  ██╔══██╗██║          실행 제한
  ██║   ██║▀▀▀     ██║  ███╗█████╗  ██╔██╗ ██║  ██████╔╝██║
  ██║   ██║▄ ▄ ▄ ▄ ██║   ██║██╔══╝  ██║╚██╗██║  ██╔═══╝ ██║
  ╚██████╔╝▄▀▄ ▀▄▀ ╚██████╔╝███████╗██║ ╚████║  ██║     ██║
   ╚═════╝      ▄▀  ╚═════╝ ╚══════╝╚═╝  ╚═══╝  ╚═╝     ╚═╝
  ✓ 저장했습니다: 명령 실행 시간 제한 = 300초

  변경할 값을 선택하세요

    명령 출력 최대 길이            12000자 (기본값)
  ❯ 명령 실행 시간 제한            300초 (기본값 120)
    파일 읽기 최대 길이            40000자 (기본값)
    반복 호출 허용 횟수            3회 (기본값)
    세션 자동 전환 기준            컨텍스트 50% (기본값)
    백그라운드 작업 동시 실행 수   4개 (기본값)
    subagent 실행 시간 제한        60분 (기본값)
    작업 기록 보관 개수            10개 (기본값)

  에이전트가 시간을 정하지 않은 명령은 이 시간이 지나면 중단합니다.

  ▲▼ 이동   Enter 선택   Esc 이전   ? 도움말
```

- 22줄이다 (배너 6 · 결과 1 · 헤더 · 목록 8 · 설명 · 키 안내 · 빈 줄 4). 남는 2줄은 `assemble` 이 빈 줄로 채운다. 8행이 스크롤 없이 들어간다. 원격 모드에는 `← 이전` 이 없다.
- 입력 화면 (D3 (a)): 헤더 `명령 실행 시간 제한`, 맥락 두 줄 `기본값은 120초입니다.` / `에이전트가 시간을 정하지 않은 명령은 이 시간이 지나면 중단합니다.`, 처음 값은 저장한 값(없으면 120), Enter `저장`. 범위 밖이면 입력 화면에 `1 이상 600 이하의 정수를 입력하세요` 를 보이고 저장하지 않는다. 입력 칸 · 오류 줄의 모양은 지금 입력 화면 그대로다.
- `subagent 실행 시간 제한` 의 입력 화면: 맥락 `기본값은 60분입니다.` / `subagent가 이 시간 안에 끝나지 않으면 중단합니다.`, 오류 `1 이상 1440 이하의 정수를 입력하세요`.
- 모든 행의 입력 화면 맥락 (D3 (a)): 두 줄 배열. 첫 줄은 `기본값은 <값 열과 같은 형식의 기본>입니다.`, 둘째 줄은 그 행의 설명(`why`) 그대로. 지금 6행도 바뀐다 (지금은 `기본값은 12000입니다. <설명>` 한 문자열).

  | 행 | 첫 줄 |
  | --- | --- |
  | 명령 출력 최대 길이 | `기본값은 12000자입니다.` |
  | 명령 실행 시간 제한 | `기본값은 120초입니다.` |
  | 파일 읽기 최대 길이 | `기본값은 40000자입니다.` |
  | 반복 호출 허용 횟수 | `기본값은 3회입니다.` |
  | 세션 자동 전환 기준 | `기본값은 컨텍스트 50%입니다.` |
  | 백그라운드 작업 동시 실행 수 | `기본값은 4개입니다.` |
  | subagent 실행 시간 제한 | `기본값은 60분입니다.` |
  | 작업 기록 보관 개수 | `기본값은 10개입니다.` |

### 저장했을 때

- `agent/oxy.env` 에 `OXY_BASH_TIMEOUT=300` 한 줄만 쓴다. 다른 값 · 다른 파일은 그대로다 (`OXY_BASH_TIMEOUT_MAX` 도 쓰지 않는다).
- 목록으로 돌아와 결과 줄 `✓ 저장했습니다: 명령 실행 시간 제한 = 300초` (기본값과 같으면 ` (기본값)`). 지금 행들과 같은 형식이다. 적용 시점 문장(`pi를 다시 시작하면 적용됩니다.`)을 결과 줄에 붙이면 74칸을 넘는 행이 생겨 붙이지 않는다.
- 허브 `실행 제한` 행: 값 열은 그대로 (`출력 12,000자 · 백그라운드 작업 4개`), 설명은 `출력 길이, 반복 호출 횟수, 동시 실행 수, 실행 시간의 제한을 변경합니다.` (71칸), 관련 정보(`LIMITS` 전체)는 8행이 된다 (80×24 에서는 `?` 도움말에서 본다).

### 구현 순서와 확인 방법

1. 줄 입력 번호 먼저 (`tests/installer-sandbox.sh`, harness-engineer 또는 2 의 담당, 2 와 같은 커밋) — 3-2 의 입력 `… 7 1 9000 6 200 20 7 10` 을 `… 7 1 9000 8 200 20 2 900 300 9 10` 으로 (작업 기록 보관 개수 `6` → `8`, 명령 실행 시간 제한 `2` 에 범위 밖 900 · 300, `← 이전` `7` → `9`), 주석 142 · 153 행의 번호, 검사 두 개 추가 (`OXY_BASH_TIMEOUT=300` 만 저장 · `OXY_BASH_TIMEOUT_MAX` 없음, `1 이상 600 이하의 정수를 입력하세요` 출력). 자동 검증: 지금 코드에서 새 입력이 실패하는 것을 보인다 (지금 목록의 `8` 은 없는 번호).
   - 155 행 (최종): `INSTALLER="$I/installer/tweak.mjs" run "Tweak: 항목별 조정" "$I/runtime/node/node.exe" 3 gitlab2.example.internal 7 1 9000 8 200 20 2 900 300 9 10`
   - 142 행: `#   실행 제한 하위: 1 명령 출력 최대 길이 · 2 명령 실행 시간 제한 … 7 subagent 실행 시간 제한 · 8 작업 기록 보관 개수 · 9 ← 이전`
   - 153 행: `#      입력: 3 GitLab 연결 / 호스트 / 7 실행 제한 / 1 명령 출력 최대 길이 / 9000 / 8 작업 기록 보관 개수 / 200(범위 밖) · 20 / 2 명령 실행 시간 제한 / 900(범위 밖) · 300 / 9 ← 이전 / 10 종료`
2. `LIMITS` 행 · 상한 · 값 열 · 허브 설명 · 입력 맥락 (cli-harness-implementer, `installer/tweak.mjs`; `oxy-tui` 는 바꾸지 않음) — `LIMITS` 와 검증 함수를 `tweak.mjs` 밖의 모듈로 꺼내 단위 시험으로 부를 수 있게 한다 (`tweak.mjs` 는 불러오면 화면을 연다). 자동 검증: `./bin/just.exe unit` (새 시험: 새 두 행의 순서 · 변수 · 기본값이 extension 의 `envInt("<변수>", <기본>)` 과 같음 · 601 과 0 거절, 600 통과, `OXY_BASH_TIMEOUT_MAX=300` 이면 301 거절 · 1441 거절 · 8행 모두 입력 맥락이 두 줄이고 첫 줄이 위 표와 같음 (D3) — 고치기 전 실패), `bash tests/installer-sandbox.sh`, `./bin/just.exe tui-test` (Rust 는 그대로, 회귀 확인), `bash tests/repo-hygiene.sh`.
3. 화면 확인 (cli-harness-implementer) — sandbox 에 설치한 복사본의 `runtime/node/node.exe installer/tweak.mjs` 를 `tests/tui-capture/tuicap.sh` 로 (세션 이름은 에이전트마다 다르게, 끝나면 `stop`). 텍스트 캡처 80×24 (창을 열지 않음): 목록 (포커스를 새 두 행에), 입력 화면 · 범위 밖 오류, 결과 줄. 줄마다 표시 폭 80 이내 · `…` 로 끝나는 줄이 의도한 것인지. PNG: mintty 80×24 (세션 80×25 로 시작) · Windows Terminal (실제 pane 크기를 적음) [승인 필요: 사용자 화면].
4. 문서 — 했음 (2026-12-17, harness-engineer, 미커밋): `docs/guide.md` 의 실행 제한 줄 (8행), `docs/flow-rollback-spec.md` O6 의 줄 입력 번호 기록 (이 절 구현 뒤 `8 작업 기록 보관 개수 · 9 ← 이전`, "맨 아래" 는 그대로), `docs/job-lifecycle-spec.md` §2 원칙 5 ("끝내는 값은 Tweak, 알림 · 로그 · 점검 간격은 oxy.env"). `docs/guide.md` 는 1 · 2 와 같은 커밋에 넣는다 (먼저 커밋하면 없는 행을 안내한다).

완료 조건: 1 ~ 3 + 사용자가 확인한 mintty 80×24 캡처 (명세 §14 에 날짜 · 화면 이름 · 핵심 줄).

캡처 확인 (사용자 2026-12-17 "캡쳐 확인했어"): mintty 80×24 `실행 제한` 목록 — `❯ 명령 실행 시간 제한   300초 (기본값 120)` · `subagent 실행 시간 제한   60분 (기본값)` · `작업 기록 보관 개수` 맨 아래, 입력 화면 `명령 실행 시간 제한` — `기본값은 120초입니다.` · `× 1 이상 600 이하의 정수를 입력하세요`.

### 정한 것 (사용자 2026-12-17: D1 (a) · D2 (a) · D3 (a). D4 (a) 는 부모 결정)

- D1 Tweak 에 둘 값 — 정함 (a) (사용자 "2행만 (Recommended)"). 나머지는 위 "Tweak 에 두지 않는 값" 표대로 oxy.env 로만. 사용자는 이것이 `docs/job-lifecycle-spec.md` §2 원칙 5 를 좁힌다는 것을 보고 골랐다 (그 줄을 고침). 선택지: (a) 2행: `명령 실행 시간 제한` · `subagent 실행 시간 제한` (b) (a) + `명령 실행 시간 상한` (`OXY_BASH_TIMEOUT_MAX`, 3행. 기본 제한의 입력 범위가 이 값을 따르고, 상한을 기본보다 낮게 저장하는 것은 막아야 한다) (c) 구현된 6개 모두 (알림 2 · 로그 상한 포함, 12행).
  권장 (a): 작업을 끝내는 값 둘만 사용자가 바꿀 이유가 있다 (느린 빌드 · 긴 subagent). 알림은 끝내지 않고, 로그 상한은 기록상 바꿀 일이 없다. (a) 는 `docs/job-lifecycle-spec.md` §2 원칙 5 ("값은 Tweak 실행 제한에서 바꾼다")를 좁히므로 그 줄도 함께 고친다.
- D2 새 행의 위치 — 정함 (a) (사용자 "비슷한 항목 옆 (Recommended)"): 위치 2 · 7, 작업 기록 보관 개수는 맨 아래 (O6). 선택지: (a) 주제 옆: 명령 실행 시간 제한은 2 (명령 출력 최대 길이 다음), subagent 실행 시간 제한은 7 (백그라운드 작업 동시 실행 수 다음) (b) 둘 다 백그라운드 작업 동시 실행 수 다음 (6 · 7) (c) 맨 아래 (7 · 8).
  권장 (a): 명령 · 작업끼리 모이고, 작업 기록 보관 개수가 맨 아래에 남는다 (O6). 줄 입력 번호는 (a) · (b) 가 같고 (`6` → `8`, `7` → `9`), (c) 는 O6 의 "맨 아래" 를 바꾼다 (`7` → `9`).
- D3 입력 화면 맥락의 단위 — 정함 (a) (사용자 "모든 행에 붙임 (Recommended)"): 지금 6행의 맥락도 바뀐다 (위 화면 절의 표). 선택지: (a) 모든 행에서 맥락을 두 줄 배열로: 첫 줄 `기본값은 <단위를 붙인 기본>입니다.` (`120초`, `12000자`, `컨텍스트 50%`), 둘째 줄 설명 (b) 지금 그대로 `기본값은 120입니다. <설명>` 한 문자열.
  권장 (a): 초 · 분이 섞이면 단위 없는 기본값으로는 무엇을 입력할지 알 수 없다. 지금 6행의 맥락도 바뀐다. 지금 맥락은 한 문자열이라 세션 자동 전환 기준(82칸) · 작업 기록 보관 개수(106칸)가 줄바꿈된다. 두 줄로 나누면 앞의 것은 줄바꿈이 사라지고, 작업 기록 보관 개수의 설명은 그 자체가 87칸이라 계속 줄바꿈된다 (O6 실측: 입력 화면에서 두 줄로 다 보임. 고치지 않는다).
- D4 `subagent 실행 시간 제한` 의 상한 — 정함 (a) 1440분: 부모 결정 (권장안, 2026-12-17, 사용자에게 묻지 않음). 사용자가 바꿀 수 있고, 바꾸면 이 절 · 검증 문구 · 단위 시험을 함께 고친다. 선택지: (a) 1440분 (b) 상한 없음 (`1 이상의 정수를 입력하세요`).
  권장 (a): 0 으로 끌 수 없으므로(`envInt`) 하루를 사실상의 끔으로 두고, 잘못 친 큰 값을 막는다.
- 확인: `OXY_JOBS_MAX_MINUTES` 행은 단계 9 가 승인될 때까지 두지 않는다 (위 표).

### 정할 것

- 없음.

## 15. 인터넷 사용과 지침 파일

상태: 초안 (2026-12-23, harness-engineer). 사용자 승인 전에는 구현하지 않는다 (`docs/dev-process.md` §2 T2).
진행 상태: [진행판](dev-board.md) 의 `system-prompt` 행 (단계 `system-prompt/3b`). 근거: `docs/system-prompt-spec.md` §3 "프롬프트 스냅숏" · "인터넷 설정 (D5)", D4 · D5 (사용자 2026-12-22).

요청 (사용자, 2026-12-22): `agent/AGENTS.md` 를 스냅숏으로 관리하고 (D4), 인터넷 사용 여부를 설정으로 둔다 (D5, 기본은 폐쇄망). 화면은 이 문서의 절을 승인받아 따로 한다.
이유: 엔진(`/3a`)은 업데이트가 파일을 지키거나 바꾼 사실을 화면에 알리지 않는다. 예전 설치본은 첫 업데이트에서 고친 파일도 한 번 새 버전으로 바뀌므로, 알림 없이 내보내면 사용자는 내용이 바뀐 것을 모른다.

### 지금 (HEAD b2989f5 + 미커밋 3a, 2026-12-23)

- 업데이트: `copyFiles` 가 `파일 복사` 작업 안에서 `prompts.prepare` · `prompts.commit` 을 부르고 결과를 `state.promptResult`, 네트워크 줄의 결과를 `state.networkLine` 에 둔다. 두 값을 읽는 화면은 없다.
- 인터넷: `agent/oxy.env` 의 `OXY_NETWORK` 를 손으로 고치고 `just configure` 를 실행한다.
- 지침 파일: `installer/prompt-snapshots.mjs` 의 명령줄 (`list` · `diff` · `hold` · `release` · `restore`) 뿐이다. `just` 는 선택 구성요소라 없을 수 있다. 그때의 명령은 `runtime\node\node.exe installer\prompt-snapshots.mjs list` 다.
- 허브는 9행 + 줄 입력의 `10 종료`. 80×24 에서 24줄을 모두 쓴다 (아래 "허브 줄 수").

### 쓰는 말 (D1)

| 뜻 | 화면에 쓰는 말 | 쓰지 않는 말 |
| --- | --- | --- |
| `SYSTEM.md` · `AGENTS.md` · `agents/*.md` | 지침 파일 | 프롬프트 파일, 모델이 읽는 글 |
| 지금 버전이 설치한 내용 | 기본 지침 | 배포본, 배포한 그대로 |
| 스냅숏 (바꾸기 전에 남긴 파일) | 백업 | 스냅숏, 스냅샷 |
| 스냅숏에 넣어 둔 새 번들의 내용 (`incoming`) | 새 버전 | incoming |
| hold · release | 고정 · 고정 해제 | 붙잡기 · 놓기 |
| `OXY_NETWORK` | 인터넷 사용 (`사용함` · `사용 안 함`) | 네트워크, 폐쇄망 모드 |
| `AGENTS.md` 의 네트워크 줄 | 인터넷 안내 | 네트워크 줄 |

승인되면 명령줄의 한국어 출력과 `docs/guide.md` 의 두 절도 이 말로 바꾼다. 명령 이름(`hold` 등)과 폴더 이름(`prompt-snapshots`)은 그대로다.

### 업데이트 알림 (D4)

알릴 것이 있을 때만 두 곳에 보인다. 없으면 작업 줄도 완료 화면도 지금과 같다. 새 설치 · 다시 설정에는 없다.

1. 작업 줄: `파일 복사` 다음에 `✓ 지침 파일 업데이트   3개 바꿈, 2개 그대로 둠` (0개인 쪽은 빼고 쓴다. 완료 화면의 `바꾼 파일` · `그대로 둔 파일` 과 같은 파일을 센다). 뒤의 작업이 실패해 완료 화면까지 가지 못해도 남는다.
2. 완료 화면: 경로(와 상태 점검 경고) 아래에 `! 확인할 지침 파일이 있습니다 (tweak.cmd의 인터넷·지침)` (55칸)과 아래 행. 해당하는 행만 보인다.

| 행 | 엔진의 알림 종류 | 값 (폭) |
| --- | --- | --- |
| 그대로 둔 파일 | `kept-edited` · `kept-agents` · `kept-deleted` · `changed-meanwhile`, 새 버전이 있는 `held` | `agents/reviewer.md 외 1개 (새 버전 있음)` (40칸) |
| 바꾼 파일 | `legacy-replaced` · `frame-replaced` | `AGENTS.md 외 2개 (바꾸기 전 파일은 백업에 있음)` (47칸) |
| 인터넷 안내 | `networkLine` 이 `kept` | `직접 수정한 줄이라 그대로 두었습니다 (AGENTS.md)` (48칸) |
| 인터넷 안내 | `networkLine` 이 `failed` | `바꾸지 못했습니다. 인터넷 사용을 다시 저장하세요` (48칸) |

- 파일이 하나면 `외 n개` 를 뺀다. 값에 쓸 수 있는 폭은 56칸이다 (이름 열 16칸, 들여쓰기 포함 22칸 다음).
- 알리지 않는 것: 고치지 않은 파일이 새 버전으로 바뀐 것, `removed`, `kept-removed`, `remove-failed`, `prune-failed`, 새 버전의 내용이 지난 업데이트 때와 같은 파일 (같은 버전으로 다시 업데이트할 때마다 되풀이하지 않게).
- 예전 설치본에서는 고쳤는지 알 수 없으므로 "수정한 파일" 이라고 쓰지 않고 `바꾼 파일` 이라고 쓴다.
- 자리: 80×24 의 완료 화면은 제목 아래에 14줄이 들어가고, 넘치면 **위쪽 줄부터** 사라진다 (`view_a.rs` `task_lines`). 지금 업데이트 완료 화면은 최대 12줄이고, 상태 점검이 실패하면 15줄이라 이미 한 줄(경로)이 사라진다 (코드로 센 값). 여기에 알림을 더할 자리가 없으므로 알릴 것이 있을 때만 `시작하기` 절을 뺀다 (업데이트하는 사용자는 이미 쓰고 있다). 알림 3행 + 상태 점검 실패가 겹쳐도 14줄로 꼭 맞는다.

가장 긴 경우 (상태 점검 실패 + 세 행):

```
   ██████╗ ▀▀▄      ██████╗ ███████╗███╗   ██╗  ██████╗ ██╗             v0.1.0
  ██╔═══██╗▄▀      ██╔════╝ ██╔════╝████╗  ██║  ██╔══██╗██║      업데이트 완료
  ██║   ██║▀▀▀     ██║  ███╗█████╗  ██╔██╗ ██║  ██████╔╝██║
  ██║   ██║▄ ▄ ▄ ▄ ██║   ██║██╔══╝  ██║╚██╗██║  ██╔═══╝ ██║
  ╚██████╔╝▄▀▄ ▀▄▀ ╚██████╔╝███████╗██║ ╚████║  ██║     ██║
   ╚═════╝      ▄▀  ╚═════╝ ╚══════╝╚═╝  ╚═══╝  ╚═╝     ╚═╝

  ✓ 업데이트를 마쳤습니다
  C:\Users\kim\AppData\Local\Programs\oxygen-pi

  ! 상태 점검에서 문제가 발견되었습니다 (FAIL 또는 WARN).
    종료한 뒤 터미널에 남은 점검 결과를 확인하세요.

  ! 확인할 지침 파일이 있습니다 (tweak.cmd의 인터넷·지침)
    그대로 둔 파일    agents/reviewer.md 외 1개 (새 버전 있음)
    바꾼 파일         AGENTS.md 외 2개 (바꾸기 전 파일은 백업에 있음)
    인터넷 안내       직접 수정한 줄이라 그대로 두었습니다 (AGENTS.md)

  다음에 할 일
    패치 노트         C:\Users\kim\AppData\Local\…\oxygen-pi\PATCH_NOTES.md
    설정 변경         설치 폴더의 tweak.cmd
    업데이트, 제거    install.cmd
  Enter 종료
```

### 허브의 새 행 (D2)

| 위치 | 레이블 | 값 열 | 설명 | 관련 정보 |
| --- | --- | --- | --- | --- |
| 8 (`실행 제한` 다음, 같은 묶음의 끝) | `인터넷·지침` (11칸, `PATH·바로가기` 와 같은 모양) | `인터넷 사용 안 함 · 지침 파일 5개 중 2개 변경` (45칸). 바뀐 것이 없으면 `인터넷 사용 안 함 · 지침 파일 5개` | `인터넷 사용 여부와 에이전트가 읽는 지침 파일을 관리합니다.` (58칸) | 인터넷 사용 · 지침 파일마다 상태 |

- `변경` 으로 세는 것: 직접 수정함 · 백업으로 고정 · 삭제함. 직접 추가한 파일은 전체 수에만 넣는다.
- 바뀐 뒤의 허브 번호 (줄 입력): 1 LLM 연결 · 2 DB 연결 · 3 GitLab 연결 · 4 브라우저 · 5 확장 기능 · 6 스킬 · 7 실행 제한 · **8 인터넷·지침 · 9 PATH·바로가기 · 10 상태 점검 · 11 종료**.

허브 줄 수 (80×24, 실제 `oxy-tui.exe` 0.5.0 으로 그려서 셈):

| 허브 | 평소 | 저장한 직후 (결과 줄 있음) |
| --- | --- | --- |
| 지금 9행 | 24줄. 묶음 사이 빈 줄 2 | 24줄. 키 안내 위 빈 줄이 빠짐 |
| 10행 (권장) | 24줄. 키 안내 위 빈 줄이 빠짐 | 24줄. 묶음 사이 빈 줄 2개가 빠지고 키 안내 위 빈 줄이 돌아옴 |
| 11행 (두 행으로 나눌 때) | 24줄. **묶음 사이 빈 줄이 늘 없음** | 24줄. 묶음 사이와 키 안내 위 빈 줄이 모두 없음 |

- 어느 경우도 목록은 스크롤되지 않는다. 10행의 계산: 배너 6 + 빈 줄 1 + 헤더 1 + 빈 줄 1 + 목록 10 + 묶음 사이 2 + 빈 줄 1 + 설명 1 + 키 안내 1 = 24.
- 10행이면 저장한 직후 한 번만 묶음 사이 빈 줄이 사라지고, 다른 항목을 열었다 돌아오면 다시 생긴다. `assemble` 의 줄이는 순서(§3) 그대로이며 `oxy-tui` 는 바꾸지 않는다.

```
   ██████╗ ▀▀▄      ██████╗ ███████╗███╗   ██╗  ██████╗ ██╗             v0.1.0
  ██╔═══██╗▄▀      ██╔════╝ ██╔════╝████╗  ██║  ██╔══██╗██║               설정
  ██║   ██║▀▀▀     ██║  ███╗█████╗  ██╔██╗ ██║  ██████╔╝██║
  ██║   ██║▄ ▄ ▄ ▄ ██║   ██║██╔══╝  ██║╚██╗██║  ██╔═══╝ ██║
  ╚██████╔╝▄▀▄ ▀▄▀ ╚██████╔╝███████╗██║ ╚████║  ██║     ██║
   ╚═════╝      ▄▀  ╚═════╝ ╚══════╝╚═╝  ╚═══╝  ╚═╝     ╚═╝

  어떤 설정을 변경할까요?

    LLM 연결        1개 (site) · 기본 qwen3.6-coder-30b
    DB 연결         없음
    GitLab 연결     gitlab.example.internal

    브라우저        Chromium
    확장 기능       8개 중 7개 사용
    스킬            13개 중 11개 사용
    실행 제한       출력 12,000자 · 백그라운드 작업 4개
  ❯ 인터넷·지침     인터넷 사용 안 함 · 지침 파일 5개 중 2개 변경

    PATH·바로가기   PATH, Windows Terminal, 바탕화면 · Git Bash · psmux
    상태 점검

  인터넷 사용 여부와 에이전트가 읽는 지침 파일을 관리합니다.
  ▲▼ 이동   Enter 선택   Esc 종료   ? 도움말
```

### 목록 화면 `인터넷·지침`

```
   ██████╗ ▀▀▄      ██████╗ ███████╗███╗   ██╗  ██████╗ ██╗             v0.1.0
  ██╔═══██╗▄▀      ██╔════╝ ██╔════╝████╗  ██║  ██╔══██╗██║        인터넷·지침
  ██║   ██║▀▀▀     ██║  ███╗█████╗  ██╔██╗ ██║  ██████╔╝██║
  ██║   ██║▄ ▄ ▄ ▄ ██║   ██║██╔══╝  ██║╚██╗██║  ██╔═══╝ ██║
  ╚██████╔╝▄▀▄ ▀▄▀ ╚██████╔╝███████╗██║ ╚████║  ██║     ██║
   ╚═════╝      ▄▀  ╚═════╝ ╚══════╝╚═╝  ╚═══╝  ╚═╝     ╚═╝

  인터넷 사용과 지침 파일 중 변경할 항목을 선택하세요

  지침 파일은 에이전트가 시작할 때 읽는 글입니다.

    인터넷 사용          사용 안 함

    SYSTEM.md            기본 지침
    AGENTS.md            기본 지침
    agents/reviewer.md   백업으로 고정 · 새 버전 있음
  ❯ agents/scout.md      직접 수정함 · 새 버전 있음
    agents/worker.md     기본 지침

  subagent scout의 역할과 사용할 도구를 정합니다.
  새 버전이 있습니다. 기본 지침과 비교한 뒤 바꿀 수 있습니다.

  ▲▼ 이동   Enter 선택   Esc 이전   ? 도움말
```

- 24줄에 6행과 설명 2줄이 모두 들어간다 (결과 줄이 있어도 같다). 역할 파일을 더 추가하면 설명이 1줄로 줄고, 더 많으면 목록이 스크롤된다.
- 파일은 `SYSTEM.md` · `AGENTS.md` · `agents/*.md` (이름순). `agent/SYSTEM.md` 가 없는 동안(`system-prompt/8` 전)에는 그 행이 없다. 줄 입력에는 맨 아래 `← 이전`.
- 포커스한 행의 설명 첫 줄: `이 PC에서 패키지 설치 명령을 허용할지 정합니다.` (인터넷 사용, 47칸) · `에이전트가 일하는 기본 원칙입니다.` (`SYSTEM.md`, 34칸) · `이 PC의 환경과 응답 언어 같은 규칙입니다.` (`AGENTS.md`, 41칸) · `subagent <이름>의 역할과 사용할 도구를 정합니다.` (역할 파일, `reviewer` 로 50칸).

| 값 열 | 언제 | 설명 둘째 줄 (폭) |
| --- | --- | --- |
| `기본 지침` | 기본 지침과 같음 (인터넷 안내 한 줄의 차이는 보지 않는다) | 없음 |
| `직접 수정함` | 기본 지침과 다름 | 없음 |
| `직접 수정함 · 새 버전 있음` | 업데이트가 그대로 두었고 그 뒤로 고치지 않음 | `새 버전이 있습니다. 기본 지침과 비교한 뒤 바꿀 수 있습니다.` (59칸) |
| `백업으로 고정` (새 버전이 있으면 ` · 새 버전 있음`) | 고정한 파일 | `업데이트해도 바뀌지 않습니다. 고정을 해제하면 새 버전을 받습니다.` (65칸) |
| `직접 추가함` | 번들에 없는 역할 파일 | `직접 추가한 파일입니다. 업데이트가 바꾸거나 지우지 않습니다.` (60칸) |
| `삭제함` | 기본 지침에는 있는데 파일이 없음 | `삭제한 파일입니다. 업데이트해도 다시 만들지 않습니다.` (53칸) |
| `기록 없음` | 설치 기록을 읽을 수 없음 | `설치 기록이 없습니다. 다음 업데이트부터 수정 여부를 표시합니다.` (63칸) |

### 인터넷 사용 화면

```
  에이전트의 인터넷 사용을 선택하세요

  패키지 설치 명령(npm install, pip install 등)에 적용합니다.
  PC의 네트워크 연결은 바꾸지 않습니다.

    사용 안 함 (현재)   패키지 설치 명령 차단
  ❯ 사용함              패키지 설치 전에 확인

  패키지 설치 명령을 실행하기 전에 사용자에게 확인을 받습니다.
  AGENTS.md의 인터넷 안내 한 줄도 함께 바꿉니다.





  ▲▼ 이동   Enter 저장   Esc 이전
```

(배너 7줄은 뺐다. 처음 포커스는 지금 값이다. 모형은 `사용함` 에 포커스를 옮긴 모습이다.)

- `사용 안 함` 의 설명: `패키지 설치 명령을 차단하고, 필요한 패키지를 사용자에게 알리게 합니다.` (70칸), 둘째 줄은 같다.
- `AGENTS.md` 의 인터넷 안내를 직접 고쳤으면 두 항목의 둘째 줄이 `AGENTS.md의 인터넷 안내는 직접 수정했으므로 그대로 둡니다.` (58칸) 로 바뀐다.
- 되돌릴 수 있는 설정이고 설치 명령은 그때마다 다시 확인하므로 저장 전에 확인을 따로 묻지 않는다.
- 선행 조건: 지금 `env.sh` 는 `OXY_NETWORK` 와 상관없이 `npm_config_offline=true` 를 내보낸다 (2026-12-23 확인, 3a 에서 고치는 중). 고치기 전에는 `사용함` 을 골라도 npm 이 받지 못하므로 이 화면을 내보내지 않는다.

### 파일 하나의 화면

```
  agents/scout.md에서 할 작업을 선택하세요

  상태   직접 수정함 · 새 버전 있음
  위치   C:\Users\kim\AppData\Local\Programs\oxygen-pi\agent\agents\scout.md

    기본 지침과 비교        추가 3줄, 삭제 1줄
  ❯ 기본 지침으로 바꾸기…   v0.1.1
    백업한 파일로 바꾸기…   2개
    고정 해제               고정 안 함

  지금 버전이 설치한 내용으로 바꿉니다. 지금 파일은 백업합니다.




  ▲▼ 이동   Enter 선택   Esc 이전
```

줄 입력 번호는 늘 같다: 1 기본 지침과 비교 · 2 기본 지침으로 바꾸기… · 3 백업한 파일로 바꾸기… · 4 고정 해제 · 5 `← 이전`. 할 수 없는 작업은 빼지 않고 값 열에 상태, 설명에 이유와 할 일을 보인다 (§6).

| 작업 | 하는 일 | 설명 (폭) | 할 수 없을 때 (값 열: 이유) |
| --- | --- | --- | --- |
| 기본 지침과 비교 | 다른 줄을 본 화면에 출력하고(`ui.outside`, 상태 점검과 같은 방식) 돌아온다. 제목 `agents/scout.md 비교: 기본 지침(-)과 지금 파일(+)` | `다른 줄을 터미널에 출력합니다. 파일은 변경되지 않습니다.` (56칸) | `차이 없음`: `기본 지침과 같아 비교하거나 바꿀 내용이 없습니다.` · `기본 지침 없음`: `직접 추가한 파일이라 기본 지침이 없습니다.` · `파일 없음`: `삭제한 파일이라 비교할 내용이 없습니다.` · `기록 없음`: `기본 지침 기록이 없습니다.` |
| 기본 지침으로 바꾸기… | 확인 → 지금 파일을 백업 → 기본 지침으로 바꾸고 고정을 푼다. 삭제한 파일은 다시 만든다 | `지금 버전이 설치한 내용으로 바꿉니다. 지금 파일은 백업합니다.` (61칸) | 위와 같다 (`파일 없음` 은 제외) |
| 백업한 파일로 바꾸기… | 백업 선택 → 확인 → 지금 파일을 백업 → 바꾸고 고정한다 | `백업에서 선택한 내용으로 바꾸고 고정합니다. 지금 파일은 백업합니다.` (67칸) / `고정한 파일은 업데이트해도 바뀌지 않습니다.` (43칸) | `없음`: `이 파일의 백업이 없습니다.` / `백업은 업데이트하거나 파일을 바꿀 때 만들어집니다.` |
| 고정 해제 | 확인 없이 바로 저장한다 (파일 내용은 그대로) | 고치지 않은 내용이면 `파일은 그대로 둡니다. 다음 업데이트부터 새 버전을 받습니다.` (59칸), 고친 내용이면 `파일은 그대로 둡니다. 직접 수정한 파일로 표시합니다.` (52칸) | `고정 안 함`: `고정한 파일이 아닙니다.` / `백업한 파일로 바꾸면 고정됩니다.` |

백업 선택 화면: 헤더 `어느 백업으로 바꿀까요?`, 맥락 `agents/scout.md의 백업입니다. 지금 내용과 같은 백업은 보이지 않습니다.` (70칸), 최근 것부터. 내용이 같은 백업은 최근 것 하나만 보인다.

```
  ❯ 2026-12-23 14:05   v0.1.1 업데이트 전 · 직접 수정함
    2026-12-20 09:12   직접 바꾸기 전 · 기본 지침
```

확인 팝업 (연결 삭제와 같은 형식: `level: medium`, 처음 포커스는 `변경 취소`. 줄 입력은 1 진행 · 2 취소):

```
     ┌ 기본 지침으로 바꾸기 ──────────────────────────────────────────────┐
     │ agents/scout.md를 기본 지침으로 바꿀까요?                          │
     │                                                                    │
     │ 바꿀 파일   agents/scout.md                                        │
     │ 지금 상태   직접 수정함 (추가 3줄, 삭제 1줄)                       │
     │ 유지        다른 지침 파일과 설정                                  │
     │ 백업        지금 파일을 백업한 뒤 바꿉니다                         │
     │                                                                    │
     │ ! 직접 수정한 내용은 백업에만 남습니다.                            │
     │                                                                    │
     │               ! 기본 지침으로 바꾸기       변경 취소               │
     └────────────────────────────────────────────────────────────────────┘
```

- 백업으로 바꿀 때: 헤더 `agents/scout.md를 백업한 파일로 바꾸고 고정할까요?` (50칸), 버튼 `백업한 파일로 바꾸기` / `변경 취소`, 요약에 `바꿀 내용` 행 (선택한 백업의 시각), 경고 `바꾼 뒤에는 업데이트해도 새 버전으로 바뀌지 않습니다.` (53칸).
- 이 두 확인은 §3 · §6 의 "팝업으로 그리는 위험한 확인" 에 더해진다.
- 선택할 수 없는 행의 레이블은 지금 규칙(§4)대로 회색이다. 새로 회색으로 쓰는 한글은 없다. 새 기호도 없다.

### 화면에 두지 않는 것 (D3)

전체 되돌리기(`restore`)와 백업 목록 전체는 명령줄에만 둔다. 지침 파일은 네다섯 개라 파일마다 바꾸면 되고, 한꺼번에 되돌리면 다른 파일의 새 버전까지 잃는다. 내용 편집도 두지 않는다. 파일 화면의 `위치` 를 보고 편집기로 연다.

### 저장했을 때

- 인터넷 사용: `agent/oxy.env` 에 `OXY_NETWORK=open` (또는 `closed`) 한 줄만 쓰고, `AGENTS.md` 의 인터넷 안내 한 줄을 맞춘다. 다른 값 · 다른 파일은 그대로다.
- 지침 파일: 그 파일 하나와 `agent/prompt-snapshots/` 만 쓴다. `AGENTS.md` 를 바꾼 뒤에는 인터넷 안내를 지금 설정에 다시 맞춘다. 실패하면 파일을 바꾸지 않고 원인과 해결 방법을 보인다.
- 저장한 뒤에는 목록(`인터넷·지침`)으로 돌아와 결과 한 줄을 보인다.

| 결과 줄 | 폭 (기호 2칸 제외) |
| --- | --- |
| `✓ 인터넷 사용 설정을 저장했습니다. pi를 다시 시작하면 적용됩니다.` | 63 |
| `! 설정을 저장했습니다. 직접 수정한 AGENTS.md의 인터넷 안내는 그대로입니다.` | 72 |
| `! 설정을 저장했지만 AGENTS.md의 인터넷 안내를 바꾸지 못했습니다.` | 62 |
| `✓ 기본 지침으로 바꿨습니다: agents/reviewer.md` | 44 |
| `✓ 백업한 파일로 바꾸고 고정했습니다: agents/reviewer.md` | 53 |
| `✓ 고정을 해제했습니다: agents/scout.md` | 36 |

파일 이름이 들어가는 줄에는 적용 시점(`pi를 다시 시작하면 적용됩니다.`)을 붙이지 않는다. 붙이면 `agents/scout.md` 에서 이미 74 ~ 76칸이다 (§14 와 같은 이유).

### 엔진에 더 필요한 것 (`installer/prompt-snapshots.mjs`)

화면이 판단을 다시 구현하지 않게 엔진에 더한다. 지금은 없다 (2026-12-23 파일로 확인).

| # | 필요한 것 | 지금 |
| --- | --- | --- |
| E1 | 기본 지침의 **내용** 보관 (`prompt-snapshots/shipped/`). 설치 · 업데이트가 새 번들의 대상 파일을 모두 넣는다 | 해시만 남긴다. 고친 파일을 기본 지침과 비교하거나 되돌릴 원본이 설치 폴더에 없을 수 있다 (새로 설치한 뒤 고친 경우) |
| E2 | 파일별 상태 목록 (위 값 열의 종류, 새 버전 여부, 추가 · 삭제 줄 수. 인터넷 안내 한 줄의 차이는 세지 않음) | 스냅숏 단위 `list` 만 있다 |
| E3 | 한 파일을 기본 지침으로 바꾸기 (백업 → 쓰기 → 해시 기록 → 고정 해제) | 없음 |
| E4 | 한 파일의 백업 목록 (같은 내용은 하나로, 지금과 같은 것은 빼고) | 없음 |
| E5 | `commit` 결과에 "새 버전의 내용이 지난 기록과 다른가" (기록이 없으면 다른 것으로 본다). 고정한 파일도 포함 | 같은 버전으로 다시 업데이트해도 `kept-edited`, 새 버전이 없어도 `held` 가 온다 |
| E6 | 업데이트가 만든 백업과 직접 바꿀 때 만든 백업을 따로 5개씩 남기기 | 합쳐서 최근 5개. 화면에서 다섯 번 바꾸면 업데이트 전 백업이 사라진다. `docs/system-prompt-spec.md` §3 의 "최근 5개만" 을 고쳐야 한다 (D3 에 포함) |
| E7 | `hold` 뒤에 인터넷 안내 맞추기 | `restore` 명령만 맞춘다 |

### 구현 순서와 확인 방법

1. 엔진 E1 ~ E7 (cli-harness-implementer, `installer/prompt-snapshots.mjs`, 3a 의 고치기가 끝난 뒤) — 자동 검증: `./bin/just.exe unit` (새 설치 뒤 고친 파일을 기본 지침으로 바꿈 · 바꾸기 전 내용이 백업에 있음 · 직접 다섯 번 넘게 바꿔도 업데이트 백업이 남음 · 같은 버전으로 다시 업데이트하면 알림이 비어 있음. 고치기 전 실패).
2. 줄 입력 번호 먼저 (`tests/installer-sandbox.sh`, 3 과 같은 커밋) — 줄 번호는 2026-12-23 작업 중인 파일 기준이다. 다른 에이전트가 고치는 중이므로 내용으로 찾는다. 자동 검증: 지금 코드에서 새 입력이 실패하는 것을 보인다 (지금 허브에 `11` 은 없다).
   - 허브 `종료` `10` → `11`: Tweak 실행 8개의 마지막 답 (169 · 180 · 191 · 203 · 215 · 223 · 229 · 237 행)과 그 주석의 `10 종료` → `11 종료` (168 · 178 · 190 · 199 · 214 · 222 · 228 · 236 행).
   - `PATH·바로가기` `8` → `9`: 191 행을 `… 9 3 2 2 3 4 11` 로, 190 행 주석을 `입력: 9 PATH·바로가기 / … / 11 종료` 로.
   - 163 행 주석: `… 7 실행 제한 · 8 인터넷·지침 · 9 PATH·바로가기 · 10 상태 점검 · 11 종료`. 그 아래에 `#   인터넷·지침 하위: 1 인터넷 사용 · 2.. 지침 파일 (AGENTS.md · agents/reviewer.md · agents/scout.md · agents/worker.md) · 6 ← 이전` 추가. `agent/SYSTEM.md` 가 들어오면(`system-prompt/8`) 파일 번호와 `← 이전` 이 하나씩 밀린다.
   - 바뀌지 않는 번호: 1 ~ 7, 실행 제한 하위 (180 행의 `8` · `9` 는 하위 번호), LLM · DB · PATH·바로가기 하위, `install.mjs` 의 모든 번호.
   - 새 실행 (3-4 뒤): `INSTALLER="$I/installer/tweak.mjs" run "Tweak: 인터넷·지침" "$I/runtime/node/node.exe" 8 1 1 4 2 1 4 3 1 1 4 4 6 11`. 주석: `입력: 8 인터넷·지침 / 1 인터넷 사용 / 1 사용 안 함 / 4 scout.md / 2 기본 지침으로 바꾸기… / 1 진행 / 4 scout.md / 3 백업한 파일로 바꾸기… / 1 최근 백업 / 1 진행 / 4 scout.md / 4 고정 해제 / 6 ← 이전 / 11 종료`.
   - 새 검사: 종료코드 0 · `OXY_NETWORK=closed` 이고 `AGENTS.md` 에 `No internet access` · 결과 줄 세 개(기본 지침, 백업, 고정 해제) · `scout.md` 에 `# MY EDIT` 가 돌아옴 · `state.json` 의 `holds` 가 비어 있음.
   - 업데이트 검사 (입력은 그대로): 이 시험은 같은 번들로 업데이트하므로 새 버전이 없다. 102 행의 `state.json` 준비에 `st.shipped['agents/scout.md']=m.hashOf('agents/scout.md','old scout\n')` 을 더해 새 버전이 있는 상태를 만든다. `업데이트` 의 출력에 `그대로 둔 파일 +agents/scout.md`, `--update` (기록 없는 예전 설치)의 출력에 `바꾼 파일 +agents/scout.md`, 마지막 `업데이트 (글꼴이 이미 시스템에 있음)` 에는 `확인할 지침 파일` 이 없음.
   - 명령줄 문구를 바꾸므로 71 행의 `스냅숏이 없습니다` 를 `백업이 없습니다` 로.
3. 화면 (cli-harness-implementer, `installer/tweak.mjs` · `installer/install.mjs`. `oxy-tui` 는 바꾸지 않음) — 행 · 값 열 · 완료 화면 줄을 만드는 함수는 `installer/limits.mjs` 처럼 따로 둔다 (`tweak.mjs` 는 불러오면 화면을 연다). 자동 검증: `./bin/just.exe unit` (상태마다 값 열과 할 수 있는 작업 · 알림 종류마다 어느 행인지 · 알릴 것이 없으면 줄이 없음 · 완료 화면 본문이 14줄 이내 · 문장 74칸, 값 56칸 이내), `bash tests/installer-sandbox.sh`, `./bin/just.exe tui-test`, `bash tests/repo-hygiene.sh`.
4. 화면 확인 (cli-harness-implementer) — sandbox 에 설치한 복사본을 `tests/tui-capture/tuicap.sh` 로. 텍스트 80×24: 허브(평소 · 저장 직후) · 목록 · 인터넷 사용 · 파일 하나 · 백업 선택 · 확인 팝업 · 완료 화면(알림 있음 · 없음 · 상태 점검 실패). PNG: mintty 80×24 · Windows Terminal [승인 필요: 사용자 화면].
5. 문서 (3 과 같은 커밋) — `docs/guide.md` 의 두 절 이름과 말, `just prompts` 가 없을 때의 명령, 명령줄의 한국어 출력, `docs/system-prompt-spec.md` §3 의 보관 개수 (E6), §6 용어 표에 위 "쓰는 말".

완료 조건: 1 ~ 5 + 사용자가 확인한 mintty 80×24 캡처. `/3a` 는 이 단계 없이 배포하지 않는다.

### 재어 본 것과 짐작

- 잰 것 (2026-12-23): 표의 폭은 모두 `installer/tui.mjs` 의 `displayWidth`. 모형의 배치와 줄 수는 저장소 밖의 임시 스크립트가 지금 `UI` 와 `bin/oxy-tui.exe` 0.5.0 으로 예시 값을 그린 것을 psmux 80×24 텍스트로 캡처했다 (창을 열지 않음). 허브의 `2개 변경` 은 캡처 뒤에 폭이 같은 말로 고쳤다.
- 짐작: `지침` 을 다른 서비스도 쓴다는 것은 확인하지 않았다. 파일 상태 · 줄 수 · 버전은 예시다. mintty · Windows Terminal 의 실제 모습, 줄 입력 모드 전체 흐름은 아직 확인하지 않았다. 구현 뒤의 캡처가 모형을 대신한다.

### 정할 것

- D1 부르는 이름. (a) `지침 파일` · `기본 지침` · `백업` · `고정` (b) 지금 명령줄과 같은 `프롬프트 파일` · `배포본` · `스냅숏` · `붙잡기` (c) `지침 파일` 만 바꾸고 나머지는 (b).
  권장 (a): `지침` 은 다른 AI 서비스의 설정 화면에서도 쓰는 말이고, `백업` 은 제거 화면에서 이미 쓴다. `붙잡기` 는 실제 소프트웨어가 쓰지 않는 말이다 (§6).
- D2 허브의 자리. (a) 한 행 `인터넷·지침` (8번) (b) 두 행 `인터넷 사용` · `지침 파일` (8 · 9번) (c) 새 행 없이 `인터넷 사용` 은 `확장 기능` 목록에 넣고 지침 파일은 명령줄로만.
  권장 (a): (b) 는 찾기 쉽지만 80×24 에서 묶음 사이 빈 줄이 늘 사라진다. (c) 는 번호가 바뀌지 않지만 업데이트 알림이 가리킬 화면이 없다. 줄 입력 번호는 (a) `8` → `9`, `9` → `10`, `10` → `11`, (b) 는 둘씩 밀린다.
- D3 지침 파일 화면의 범위. (a) 목록과 파일마다 네 작업, 전체 되돌리기는 명령줄. 백업은 업데이트가 만든 것과 직접 바꿀 때 만든 것을 따로 5개씩 남긴다 (b) (a) + `전체 되돌리기…` 행 (c) 목록과 비교만, 바꾸는 일은 모두 명령줄.
  권장 (a): 업데이트로 바뀐 파일을 되찾는 데 필요한 만큼이다. (c) 는 `just` 가 없는 사용자에게 긴 명령을 요구한다.
- D4 업데이트 알림의 자리. (a) 작업 줄 + 완료 화면, 알릴 것이 있으면 완료 화면의 `시작하기` 절을 뺀다 (b) 완료 화면에만 (`시작하기` 는 (a) 와 같이 뺀다) (c) 상태 점검을 묻기 전에 따로 한 화면 (`Enter 계속`).
  권장 (a): 작업 줄은 곧 다음 화면으로 넘어가 혼자서는 부족하고, 완료 화면은 끝난 뒤 터미널에도 남는다. (c) 는 놓칠 일이 가장 적지만 업데이트마다 누를 것이 늘고 `install.mjs` 의 줄 입력 답이 바뀐다.
