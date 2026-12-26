// 끝난 subagent 에 이어서 시키기 (docs/system-prompt-spec.md §3 "끝난 subagent 에 이어서 시키기", 켜기: OXY_SUBAGENT_RESUME=on).
// 판단만 한다: 누구를 이어서 할 수 있는지, 못 하면 무엇을 답하는지. 띄우는 일은 subagent.ts, 도구 연결은 index.ts.
//   세션 파일:  <실행 폴더>/sessions/<줄기의 처음 Job 번호>/   실행 폴더와 함께 지워진다 (pruneRuns)
//   줄기:       같은 세션을 쓰는 Job 들. 이어서 할 때마다 새 Job 번호를 받고, 세션은 늘 처음 번호의 것이다
//   기억:       작업 관리자의 Job 목록. pi 를 다시 시작하면 사라지고, 세션 넘기기(/oxy-rollover)에서는 관리자가 넘어가 남는다
import { closeSync, existsSync, openSync, readSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathKey } from "../_lib/common.ts";
import type { Job, JobManager, JobSession, JobTarget } from "./manager.ts";
import type { AgentDef } from "./subagent.ts";

/** 켜는 값. 측정하기 전의 기본은 꺼짐 (꺼져 있으면 subagent 도구의 설명 · 인자와 자식의 인자가 예전과 같다) */
export const resumeEnabled = (env: Record<string, string | undefined> = process.env): boolean => /^(on|1|true)$/i.test(env.OXY_SUBAGENT_RESUME ?? "");

/** 켜졌을 때 subagent 도구의 설명에 더하는 글과 resume 인자의 설명 (모델이 읽는다) */
export const RESUME_DESCRIPTION = " To continue a finished helper that remembers its work (fix review findings, answer what it asked), pass resume=<its job id> and task; it keeps its role and model. Unrelated work needs a new helper.";
export const RESUME_PARAM = "Job id of a finished helper to continue, e.g. job-3 (give task too; agent, level and tasks are not accepted)";

export const sessionDirFor = (runDir: string, firstId: string): string => join(runDir, "sessions", firstId);

/**
 * pi 는 세션 파일을 `<시각>_<세션 id>.jsonl` 로 만들고 첫 줄에 머리({type:"session", id})를 쓴다. 파일이 없거나 머리를 읽지 못하거나 id 가 다르면
 * `--session-id` 가 조용히 같은 id 의 새 세션을 만들어 앞의 기억을 잃는다: 그런 세션은 이어서 하지 않는다.
 */
export function sessionUsable(dir: string, id: string): boolean {
  try {
    const name = readdirSync(dir).find((f) => f.endsWith(`_${id}.jsonl`));
    if (!name) return false;
    const fd = openSync(join(dir, name), "r");
    try {
      const buf = Buffer.alloc(8192);
      const first = buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString("utf8").split("\n")[0];
      const h = JSON.parse(first);
      return h?.type === "session" && h.id === id;
    } finally { closeSync(fd); }
  } catch { return false; }
}

/** 번호로 칠 자릿수의 한계: 이보다 긴 숫자는 안전한 정수를 넘어 1e+22 나 Infinity 가 id 가 된다 */
const MAX_JOB_DIGITS = 9;
const CONVERSATION_ROLES = new Set(["user", "assistant", "toolResult", "tool"]);

/**
 * 대화 기록(항목 목록)에 나온 가장 큰 job-N 의 N (없으면 0). 다시 연 대화의 예전 번호를 이 pi 의 새 작업이 다시 쓰지 않게 한다.
 * 대화(user · assistant · 도구 결과 · custom 메시지)만 본다: pi 가 남기는 system 메시지는 도구 선언의 예시 글("e.g. job-3")을 담는다.
 */
export function highestJobNumber(entries: unknown): number {
  const list = Array.isArray(entries) ? entries : [];
  const talk = list.filter((e: any) => e?.type === "custom_message" || (e?.type === "message" && CONVERSATION_ROLES.has(e.message?.role)));
  let max = 0;
  for (const m of JSON.stringify(talk).matchAll(/(?<![\w-])job-(\d+)(?!\w)/g)) {
    if (m[1].length <= MAX_JOB_DIGITS) max = Math.max(max, Number(m[1]));
  }
  return max;
}

/** 자식의 컨텍스트가 절반을 넘게 찼을 때 결과에 붙일 한 줄. 마지막 요청의 입력 토큰(maxInput)이 그때의 컨텍스트 크기다 */
export function contextNote(inputTokens: number | undefined, contextWindow: number | undefined): string | undefined {
  if (!inputTokens || !contextWindow || inputTokens * 2 <= contextWindow) return undefined;
  return `Note: this helper's context is more than half full (${Math.round((inputTokens / contextWindow) * 100)}%); a new helper is better than resuming it.`;
}

export interface ResumeEnv {
  /** 지금 본 대화의 작업 폴더 */
  cwd: string;
  /** 지금의 역할 파일 (agent/agents/<이름>.md) */
  role(name: string): AgentDef | undefined;
  /** 앞에 쓴 모델 연결이 지금 없는가 */
  connectionGone(provider: string | undefined): boolean;
}

export type ResumePlan =
  | { ok: true; from: Job; agent: AgentDef; target: JobTarget; session: JobSession }
  | { ok: false; answer: string };

const NEW = "Start a new helper with subagent(agent=..., task=...) instead.";
const refuse = (answer: string): ResumePlan => ({ ok: false, answer });

/**
 * id(줄기의 어느 번호든)로 이어서 시킬 수 있는지 정한다. 한 번에 하나: 부르는 쪽은 이 판단과 Job 만들기 사이에서 기다리지 않는다
 * (같은 줄기의 두 번째 이어서 시키기는 첫 번째가 만든 Job 이 실행 중(대기 포함)이라 거절된다).
 * 중지된 줄기는 늘 거절한다: 시간 제한 · 사용자의 중지 · 종료를 가를 수 없고, 사용자가 멈춘 것을 뒤집지 않는다. 실패한 줄기는 세션이 남아 있으면 이어서 할 수 있다.
 */
export function planResume(mgr: JobManager, id: string, env: ResumeEnv): ResumePlan {
  const job = mgr.get(id);
  if (!job) return refuse(`unknown job id "${id}". Only helpers started in this pi session can be continued. ${NEW}`);
  if (job.kind !== "agent") return refuse(`${id} is a shell job, not a helper. ${NEW}`);
  if (!job.session) return refuse(`${id} has no saved session to continue. ${NEW}`);
  const session = job.session;
  const chain = mgr.list().filter((j) => j.session?.id === session.id);
  const last = chain[chain.length - 1];
  const live = chain.find((j) => j.state === "queued" || j.state === "running");
  if (live) return refuse(`${live.id} is still running${live.state === "queued" ? " (waiting for a slot)" : ""}. Resume it after it has finished.`);
  if (last.state === "stopped") {
    if (last.stopReason?.startsWith("time limit")) return refuse(`${last.id} reached its time limit (${last.stopReason}) and is not continued; what it had is in its job result (background action=output id=${last.id}). Start a new helper for the rest, with a narrower task.`);
    return refuse(`${last.id} was stopped, possibly by the user, so it is not continued. Start a new helper if the work is still needed.`);
  }
  const agent = last.agent ? env.role(last.agent) : undefined;
  if (!agent) return refuse(`role "${last.agent ?? "?"}" no longer exists (${last.id} used it). ${NEW}`);
  if (env.connectionGone(last.target?.provider)) return refuse(`the model connection of ${last.id} was removed. ${NEW}`);
  if (!existsSync(session.cwd)) return refuse(`the working folder of ${last.id} (${session.cwd}) no longer exists. ${NEW}`);
  if (pathKey(session.cwd, "") !== pathKey(env.cwd, "")) return refuse(`${last.id} worked in ${session.cwd}, but this session is in ${env.cwd}; a helper is continued only in its own folder. ${NEW}`);
  if (!sessionUsable(session.dir, session.id)) return refuse(`the saved session is missing or unreadable (${last.id}). ${NEW}`);
  return { ok: true, from: last, agent, target: { ...(last.target ?? {}) }, session: { ...session } };
}
