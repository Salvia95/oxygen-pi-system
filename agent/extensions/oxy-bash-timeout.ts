/**
 * oxy-bash-timeout: pi 기본 bash 도구에는 기본 시간 제한이 없어 멈춘 명령이 본 대화 턴을 붙잡는다.
 * 인자에 timeout 이 없으면 기본값을 넣고, 모델이 준 값은 상한까지만 허용한다. 제한이 지나 끝나면 결과에 background 도구를 쓰라는 안내를 덧붙인다.
 * 값: OXY_BASH_TIMEOUT (기본 120초) · OXY_BASH_TIMEOUT_MAX (기본 600초). 근거: docs/job-lifecycle-spec.md §5 · D1.
 * oxy-bash-guard 와 따로 둔다: 그 검사를 꺼도(OXY_BASH_GUARD=off) 시간 제한은 남아야 한다.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { envInt } from "./_lib/common.ts";

const DEFAULT_SECONDS = 120;
const MAX_SECONDS = 600;
/** pi 의 시간 초과 문구 (dist/core/tools/bash.js) */
const TIMED_OUT = /Command timed out after \d+ seconds/;
export const TIMEOUT_HINT = "[oxy-timeout] The command was stopped at the time limit. Run long commands with the background tool instead.";

/** timeout 이 없으면 def, 있으면 max 까지만 (잘못된 값은 pi 가 거절하게 그대로 둔다) */
export function limitTimeout(input: Record<string, unknown>, def: number, max: number): void {
  const given = input.timeout;
  if (given === undefined || given === null) input.timeout = Math.min(def, max);
  else if (typeof given === "number" && given > max) input.timeout = max;
}

export default function (pi: ExtensionAPI) {
  const max = envInt("OXY_BASH_TIMEOUT_MAX", MAX_SECONDS);
  const def = envInt("OXY_BASH_TIMEOUT", DEFAULT_SECONDS);

  pi.on("tool_call", async (event) => {
    if (event.toolName === "bash") limitTimeout(event.input as Record<string, unknown>, def, max);
    return undefined;
  });

  pi.on("tool_result", async (event: any) => {
    if (event.toolName !== "bash" || !event.isError) return undefined;
    const content: any[] = Array.isArray(event.content) ? event.content : [];
    if (!content.some((c) => c?.type === "text" && TIMED_OUT.test(String(c.text)))) return undefined;
    return { content: [...content, { type: "text", text: TIMEOUT_HINT }] };
  });
}
