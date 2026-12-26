# shellcheck shell=bash
# oxygen-pi-system 런타임 환경. Git Bash 에서 `source ./env.sh` 하면 번들 도구를 바로 쓸 수 있다.
# oxy 런처도 내부적으로 이 파일을 source 한다. (set -e 등 셸 옵션은 바꾸지 않음)

_oxy_src="${BASH_SOURCE[0]:-$0}"
OXY_HOME="$(cd "$(dirname "$_oxy_src")" && pwd)"
export OXY_HOME
unset _oxy_src

# --- PATH: 번들 바이너리 우선 (중복 추가 방지) ---
case ":$PATH:" in
  *":$OXY_HOME/bin:"*) ;;
  # wrappers/ 가 가장 앞: sql 등 Git Bash 보정 래퍼. runtime/sqlcl/bin 은 일부러 PATH 에 넣지 않음
  *) export PATH="$OXY_HOME/wrappers:$OXY_HOME/bin:$OXY_HOME/runtime/node:$PATH" ;;
esac

# --- pi: 설정 디렉터리를 하네스 내부로, 모든 자동 네트워크 동작 차단 ---
export PI_CODING_AGENT_DIR="$(cygpath -m "$OXY_HOME/agent")"
export PI_OFFLINE=1
export PI_SKIP_VERSION_CHECK=1
export PI_TELEMETRY=0
export OXY_NODE="$OXY_HOME/runtime/node/node.exe"
export OXY_PI_CLI="$(cygpath -m "$OXY_HOME/vendor/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js")"

# --- npm: 업데이트 알림은 끈다. 오프라인 여부(npm_config_offline)는 oxy.env 를 읽은 뒤 아래에서 OXY_NETWORK 로 정한다 ---
export npm_config_update_notifier=false

# --- agent-browser: 소형 모델 컨텍스트 보호 (브라우저 선택은 맨 아래, oxy.env 의 OXY_BROWSER) ---
export AGENT_BROWSER_MAX_OUTPUT="${AGENT_BROWSER_MAX_OUTPUT:-20000}"
# `agent-browser skills get core` 가 읽는 버전 일치 가이드
export AGENT_BROWSER_SKILLS_DIR="$(cygpath -m "$OXY_HOME/vendor/agent-browser-skill-data")"

# --- obscura: 폐쇄망 사이트는 대부분 사설망 주소이므로 SSRF 차단을 해제 (기본은 사설망 접속 차단) ---
export OBSCURA_ALLOW_PRIVATE_NETWORK=1

# --- rg: 경로를 / 로 출력 (pi 의 grep 도구는 --no-config 로 실행하므로 영향 없음) ---
export RIPGREP_CONFIG_PATH="$(cygpath -m "$OXY_HOME/config/ripgreprc")"

# --- glab: 외부 업데이트 확인·텔레메트리·자동 다운로드 끄기, 출력에 하이퍼링크 제어문자 넣지 않기 ---
export GLAB_CHECK_UPDATE=false
export GLAB_SEND_TELEMETRY=false
export GLAB_NOTIFY_SKILL_UPDATES=false
export GLAB_DUO_CLI_AUTO_DOWNLOAD=false
export GLAB_DISPLAY_HYPERLINKS=false

# --- gh: 업데이트 확인·텔레메트리 끄기, 진행 표시 애니메이션 끄기 (에이전트 출력 정리) ---
export GH_NO_UPDATE_NOTIFIER=1
export GH_NO_EXTENSION_UPDATE_NOTIFIER=1
export GH_TELEMETRY=false
export GH_SPINNER_DISABLED=1

# --- 인코딩 ---
export LANG="${LANG:-C.UTF-8}"
export PYTHONUTF8=1

# --- 사용자/사이트별 설정 (vLLM 주소, 모델명, GitLab 호스트 등) ---
if [ -f "$OXY_HOME/agent/oxy.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$OXY_HOME/agent/oxy.env"
  set +a
fi

# --- npm 오프라인: 폐쇄망에서 레지스트리 접속 시도로 멈추지 않도록 기본은 true. OXY_NETWORK=open 일 때만 false ---
#   OXY_NETWORK 읽기는 installer/prompt-snapshots.mjs 의 normNetwork 와 같다: 앞뒤 공백을 빼고 소문자로 본 값이 open 일 때만 열림, 나머지는 닫힘.
#   (값은 oxy.env 를 source 한 셸의 값이라 따옴표 · export · 뒤의 주석은 셸이 처리한다)
_oxy_net="${OXY_NETWORK:-}"
_oxy_net="${_oxy_net#"${_oxy_net%%[![:space:]]*}"}"
_oxy_net="${_oxy_net%"${_oxy_net##*[![:space:]]}"}"
if [[ "${_oxy_net,,}" == open ]]; then export npm_config_offline=false; else export npm_config_offline=true; fi
unset _oxy_net

# --- Java: JAVA_HOME 이 없거나 틀렸으면 실제 java 위치로 (Maven · Gradle · SQLcl 은 JAVA_HOME 을 그대로 믿는다) ---
#   `which java` 는 Oracle 의 javapath 바로가기(…/Common Files/Oracle/Java/javapath)일 수 있어 dirname 으로 구하면 틀린다
#   (2026-11-13 실제 작업에서 Maven 이 "JAVA_HOME … not defined correctly" 로 실패). java 자신에게 java.home 을 묻는다.
#   oxy.env 에서 JAVA_HOME 을 정했으면 그것을 쓴다. 찾은 값은 .cache/java-home 에 두어 셸마다 java 를 띄우지 않는다
_oxy_java_ok() { [[ -n "$1" ]] && { [[ -x "$(cygpath -u "$1" 2>/dev/null)/bin/java.exe" ]] || [[ -x "$(cygpath -u "$1" 2>/dev/null)/bin/java" ]]; }; }
if ! _oxy_java_ok "${JAVA_HOME:-}" && command -v java >/dev/null 2>&1; then
  _oxy_jc="$OXY_HOME/.cache/java-home"
  _oxy_jh=""
  [[ -f "$_oxy_jc" ]] && read -r _oxy_jh < "$_oxy_jc"
  if ! _oxy_java_ok "$_oxy_jh"; then
    _oxy_jh="$(java -XshowSettings:properties -version 2>&1 | sed -n 's/^ *java\.home = //p' | tr -d '\r' | head -n1)"
    if [[ -n "$_oxy_jh" ]]; then
      _oxy_jh="$(cygpath -m "$_oxy_jh")"
      mkdir -p "$OXY_HOME/.cache" 2>/dev/null && printf '%s\n' "$_oxy_jh" > "$_oxy_jc" 2>/dev/null
    fi
  fi
  _oxy_java_ok "$_oxy_jh" && export JAVA_HOME="$_oxy_jh"
  unset _oxy_jc _oxy_jh
fi
unset -f _oxy_java_ok

# --- Maven: PATH 에 mvn 이 없으면 MAVEN_HOME · ~/.m2/wrapper 가 받아 둔 Maven 을 PATH 에 (2026-11-14 설치본 Haiku 세션에서
#   `mvn: command not found` 3번, 모델이 ~/.m2/wrapper 경로를 직접 찾아 우회). 찾은 bin 은 .cache/maven-bin 에 둔다.
#   oxy.env 에서 MAVEN_HOME 을 정했으면 그것을 쓴다. 프로젝트의 ./mvnw 가 있으면 그것이 먼저다 (PATH 와 상관없음)
if ! command -v mvn >/dev/null 2>&1; then
  _oxy_mc="$OXY_HOME/.cache/maven-bin"
  _oxy_mb=""
  [[ -n "${MAVEN_HOME:-}" && -x "$(cygpath -u "$MAVEN_HOME" 2>/dev/null)/bin/mvn" ]] && _oxy_mb="$(cygpath -u "$MAVEN_HOME")/bin"
  [[ -z "$_oxy_mb" && -f "$_oxy_mc" ]] && read -r _oxy_mb < "$_oxy_mc"
  if [[ -z "$_oxy_mb" || ! -x "$_oxy_mb/mvn" ]]; then
    # 가장 최근 버전 (이름순 마지막)
    _oxy_mb="$(ls -d "$HOME"/.m2/wrapper/dists/apache-maven-*/*/apache-maven-*/bin 2>/dev/null | sort -V | tail -n1)"
    [[ -n "$_oxy_mb" && -x "$_oxy_mb/mvn" ]] && mkdir -p "$OXY_HOME/.cache" 2>/dev/null && printf '%s\n' "$_oxy_mb" > "$_oxy_mc" 2>/dev/null
  fi
  [[ -n "$_oxy_mb" && -x "$_oxy_mb/mvn" ]] && export PATH="$PATH:$_oxy_mb"
  unset _oxy_mc _oxy_mb
fi

# --- agent-browser 가 쓸 브라우저: 설치 TUI 가 oxy.env 에 OXY_BROWSER(/OXY_BROWSER_PATH) 로 기록 ---
#   chrome-for-testing | chromium (번들 위치, 하네스를 옮겨도 동작) | obscura (wrappers/agent-browser 가 CDP 서버를 띄움)
#   | edge | chrome-system | custom (OXY_BROWSER_PATH) | none
_oxy_cft="$OXY_HOME/vendor/browsers/chrome-win64/chrome.exe"
_oxy_chromium="$OXY_HOME/vendor/browsers/chromium/chrome.exe"
case "${OXY_BROWSER:-auto}" in
  none) unset AGENT_BROWSER_EXECUTABLE_PATH ;;
  chrome-for-testing) export AGENT_BROWSER_EXECUTABLE_PATH="$(cygpath -m "$_oxy_cft")" ;;
  chromium) export AGENT_BROWSER_EXECUTABLE_PATH="$(cygpath -m "$_oxy_chromium")" ;;
  obscura) unset AGENT_BROWSER_EXECUTABLE_PATH; export OXY_OBSCURA_PORT="${OXY_OBSCURA_PORT:-9233}" ;;
  edge|chrome-system|custom) export AGENT_BROWSER_EXECUTABLE_PATH="${OXY_BROWSER_PATH:-}" ;;
  *) # auto: 설치된 것 중 호환성이 좋은 순서
    if [ -f "$_oxy_cft" ]; then export AGENT_BROWSER_EXECUTABLE_PATH="$(cygpath -m "$_oxy_cft")"
    elif [ -f "$_oxy_chromium" ]; then export AGENT_BROWSER_EXECUTABLE_PATH="$(cygpath -m "$_oxy_chromium")"
    else unset AGENT_BROWSER_EXECUTABLE_PATH; fi ;;
esac
unset _oxy_cft _oxy_chromium
