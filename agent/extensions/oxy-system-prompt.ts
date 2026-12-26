/**
 * oxy-system-prompt: `<agentDir>/SYSTEM.md` 가 있을 때 실행할 때의 사실을 시스템 프롬프트에 더한다 (docs/system-prompt-spec.md §3).
 *
 * pi 는 SYSTEM.md 를 쓰면 자기 역할 문장 · tools · rules · docs 를 만들지 않는다. 이 확장이 그 자리에 실행할 때의 사실을 섹션으로 넣는다.
 *   tools         켜져 있고 숨기지 않은 도구 한 줄씩 (MCP · 모르는 도구는 pi 의 안내문)
 *   cli_programs  설치된 프로그램과 켜진 skill 이름 (파일 확인만: 프로그램을 띄우지 않는다)
 *   docs          pi 문서 위치 한 줄 (본 대화만. oxy-prompt-trim 이 SYSTEM.md 없이 하던 일)
 * <tools> 는 pi.getActiveTools() 로, pi 가 프롬프트를 만드는 때에 만든다: 이벤트의 selectedTools 는 MCP 도구 등이 켜지기 전의 목록이다.
 * subagent(OXY_SUBAGENT_DEPTH>0)에서는 역할의 skills 목록(OXY_SUBAGENT_SKILLS)에 없는 skill 을 목록에서 뺀다.
 *
 * 한계: <tools> 는 모델의 둘째 걸음을 시작할 때 굳는다. pi 는 그때(_installAgentNextTurnRefresh) 옵션을 normalizeBuildSystemPromptOptions 로 펼치는데, 그동안은
 * 아직 getter 가 있어 첫 걸음 사이에 켜진 도구가 둘째 걸음에는 보인다. 그 결과가 글로 남아 셋째 걸음부터는 바뀌지 않는다. 둘째 걸음 뒤에 켜지는 도구(늦게 연결되는
 * MCP 서버)는 다음 사용자 메시지부터 보인다 (단위 시험이 pi 의 normalize 로 이 한계를 못박는다).
 * 켜는 조건은 `<agentDir>/SYSTEM.md` 가 있는 것 하나다. 없으면 아무것도 하지 않고 oxy-prompt-trim 이 예전대로 일한다.
 * 신뢰한 프로젝트의 `.pi/SYSTEM.md` 가 Oxygen 의 것을 대신해도 이 섹션들은 그대로 붙는다 (원칙은 사용자가 정한 것으로, 사실은 실행할 때의 것으로 본다).
 */
import { type ExtensionAPI, getAgentDir, getDocsPath, getExamplesPath } from "@earendil-works/pi-coding-agent";
import { harnessHome } from "./_lib/common.ts";
import { SKILLS_ENV, applyFacts, cliEnvFor, systemMdActive } from "./_lib/system-prompt.ts";
import { docsLine } from "./oxy-prompt-trim.ts";

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");

export default function (pi: ExtensionAPI) {
  pi.on("before_agent_start", async (event: any) => {
    const o = event.systemPromptOptions;
    if (!o || !systemMdActive(o.customPrompt, process.env.PI_CODING_AGENT_DIR || getAgentDir())) return undefined;
    const subagent = Number(process.env.OXY_SUBAGENT_DEPTH ?? 0) > 0;
    applyFacts(o, {
      subagent, activeTools: () => pi.getActiveTools(), skillsEnv: process.env[SKILLS_ENV], cli: cliEnvFor(harnessHome()),
      docs: subagent ? undefined : docsLine(norm(getDocsPath()), norm(getExamplesPath())),
    });
    return undefined;
  });
}
