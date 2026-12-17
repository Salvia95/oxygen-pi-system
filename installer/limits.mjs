// Tweak 실행 제한의 행과 검증 (docs/tui-spec.md §14). tweak.mjs 는 불러오면 화면을 열기 때문에 단위 시험이 부를 수 있게 따로 둔다.
// 기본값은 extension 이 envInt 로 쓰는 기본값과 같아야 한다 (tests/unit-tui.test.mjs 가 소스에서 읽어 비교한다).

/** oxy-bash-timeout.ts 의 MAX_SECONDS: OXY_BASH_TIMEOUT_MAX 가 없을 때의 상한 */
export const BASH_TIMEOUT_CAP = 600;
export const LIMITS_HUB_DETAIL = "출력 길이, 반복 호출 횟수, 동시 실행 수, 실행 시간의 제한을 변경합니다.";

export const LIMITS = [
  // why: 이 값이 하는 일 한 문장 (포커스했을 때의 설명 · 입력 화면의 맥락 둘째 줄)
  // max: 입력 상한 · maxEnv: 상한을 정하는 oxy.env 변수 (Tweak 에는 행이 없다)
  { key: "OXY_TOOL_OUTPUT_MAX_CHARS", label: "명령 출력 최대 길이", def: 12000, fmt: (v) => `${v}자`, tech: "bash, grep, find", why: "명령 출력이 이 길이를 넘으면 줄여서 전달합니다." },
  { key: "OXY_BASH_TIMEOUT", label: "명령 실행 시간 제한", def: 120, max: BASH_TIMEOUT_CAP, maxEnv: "OXY_BASH_TIMEOUT_MAX", fmt: (v) => `${v}초`, tech: "bash",
    why: "에이전트가 시간을 정하지 않은 명령은 이 시간이 지나면 중단합니다." },
  { key: "OXY_READ_MAX_CHARS", label: "파일 읽기 최대 길이", def: 40000, fmt: (v) => `${v}자`, tech: "read", why: "파일을 읽을 때 한 번에 전달하는 최대 길이입니다." },
  { key: "OXY_REPEAT_LIMIT", label: "반복 호출 허용 횟수", def: 3, fmt: (v) => `${v}회`, why: "같은 호출이 이 횟수에 이르면 차단합니다." },
  { key: "OXY_FLOW_ROLLOVER_PCT", label: "세션 자동 전환 기준", def: 50, fmt: (v) => `컨텍스트 ${v}%`, why: "컨텍스트 사용률이 이 값 이상이면 새 세션에서 이어서 처리합니다." },
  { key: "OXY_JOBS_MAX_CONCURRENT", label: "백그라운드 작업 동시 실행 수", def: 4, fmt: (v) => `${v}개`, tech: "bash", why: "동시에 실행할 백그라운드 명령의 수입니다." },
  { key: "OXY_SUBAGENT_MAX_MINUTES", label: "subagent 실행 시간 제한", def: 60, max: 1440, fmt: (v) => `${v}분`, tech: "oxy-jobs",
    why: "subagent가 이 시간 안에 끝나지 않으면 중단합니다." },
  // docs/flow-rollback-spec.md D10 · O6 (사용자 확인 2026-11-14): oxy-flow 의 flowKeep 이 1~100 만 받는다. 목록 맨 아래에 둔다
  { key: "OXY_FLOW_KEEP", label: "작업 기록 보관 개수", def: 10, max: 100, fmt: (v) => `${v}개`, tech: "oxy-flow",
    why: "끝난 작업 기록(Completed Flow)을 이 개수까지 보관하고, 넘으면 오래된 것부터 정리합니다." },
];

/** 입력 상한: oxy.env 의 상한 변수가 양의 정수면 그 값, 아니면 행의 max (extension 의 envInt 와 같은 규칙) */
export function limitMax(l, env = {}) {
  if (!l.maxEnv) return l.max;
  const n = Number(env[l.maxEnv]);
  return Number.isInteger(n) && n > 0 ? n : l.max;
}

/** 입력 검증: 통과하면 null, 아니면 화면에 보일 문구 */
export function validateLimit(l, text, env = {}) {
  const max = limitMax(l, env);
  const ok = /^\d+$/.test(text) && Number(text) > 0 && (!max || Number(text) <= max);
  if (ok) return null;
  return max ? `1 이상 ${max} 이하의 정수를 입력하세요` : "1 이상의 정수를 입력하세요";
}

/** 목록의 값 열: 저장한 값이 없으면 `<기본> (기본값)`, 있으면 `<값> (기본값 <기본>)`. 상한을 넘은 값은 실제로 걸리는 `<상한> (상한)` */
export function limitValue(env, l) {
  const max = limitMax(l, env);
  const saved = env[l.key];
  if (l.maxEnv && Number(saved || l.def) > max) return `${l.fmt(max)} (상한)`;
  return saved ? `${l.fmt(saved)} (기본값 ${l.def})` : `${l.fmt(l.def)} (기본값)`;
}

/** 입력 화면의 맥락 두 줄: 단위를 붙인 기본값, 그 행의 설명 */
export const limitContext = (l) => [`기본값은 ${l.fmt(l.def)}입니다.`, l.why];

/** 포커스한 행의 관련 정보 (상한이 oxy.env 로 바뀌는 행은 최대 값을 함께 보인다) */
export const limitInfo = (l, env = {}) => [
  l.tech ? ["적용 대상", l.tech] : null,
  l.maxEnv ? ["최대", l.fmt(limitMax(l, env))] : null,
  ["설정 변수", l.key],
].filter(Boolean);

/** 저장한 뒤 목록 위에 보일 결과 (✓ 는 호출한 쪽이 붙인다) */
export const limitSaved = (l, v) => `저장했습니다: ${l.label} = ${l.fmt(v)}${Number(v) === l.def ? " (기본값)" : ""}`;
