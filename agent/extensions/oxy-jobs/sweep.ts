// oxy-jobs 주기 점검 (docs/job-lifecycle-spec.md §4 §5): 본 대화의 타이머 하나가 일정 간격으로 작업 목록을 훑는다.
// 한 번의 점검은 메모리의 시각과 파일 하나씩만 읽는다. 프로세스를 조회하지 않는다: 끝낼 때는 띄울 때 잡아 둔 핸들(job.kill)로만 끝낸다.
//   background 작업: 출력이 한동안 없으면 모델에 한 번 알린다 (끝내지 않는다: 총 시간 한도는 background 인자가 생긴 뒤, D3)
//   subagent: 심장 박동 끊김 · 진행 없음은 알리기만 하고, 총 시간 한도를 넘으면 끝내고 stopped + 이유를 기록한다 (모델에는 완료 알림 한 건에 이유가 실린다)
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { envInt } from "../_lib/common.ts";
import { HEARTBEAT_FRESH_MS } from "../_lib/proc.ts";
import { type Job, type JobManager, isStopped } from "./manager.ts";
import { readState, subRunDir } from "./state.ts";

const MIN = 60_000;

export interface SweepConfig {
  intervalMs: number;
  /** background 무출력 알림 */
  bashIdleMs: number;
  /** subagent 진행 없음 알림 */
  agentIdleMs: number;
  /** subagent 총 시간 한도 (startedAt 부터) */
  agentMaxMs: number;
  /** subagent 심장 박동이 이만큼 끊기면 멈춤 의심 */
  hungMs: number;
}

/** 환경변수: 분 · 초 값이 기본이고, `*_MS` 는 시험에서 기다리지 않으려고 같은 값을 밀리초로 주는 시험 전용 */
export function sweepConfig(): SweepConfig {
  return {
    intervalMs: envInt("OXY_JOBS_SWEEP_MS", envInt("OXY_JOBS_SWEEP_SEC", 30) * 1000),
    bashIdleMs: envInt("OXY_JOBS_IDLE_NOTICE_MS", envInt("OXY_JOBS_IDLE_NOTICE", 10) * MIN),
    agentIdleMs: envInt("OXY_SUBAGENT_IDLE_NOTICE_MS", envInt("OXY_SUBAGENT_IDLE_NOTICE", 15) * MIN),
    agentMaxMs: envInt("OXY_SUBAGENT_MAX_MS", envInt("OXY_SUBAGENT_MAX_MINUTES", 60) * MIN),
    hungMs: HEARTBEAT_FRESH_MS,
  };
}

/** 비대화형 본 대화가 남은 작업을 기다리는 최대 시간: 기본은 subagent 총 시간 한도 + 5분 (안쪽 < 바깥쪽), OXY_JOBS_WAIT_MS 가 먼저다 */
export function jobsWaitMs(): number {
  return envInt("OXY_JOBS_WAIT_MS", sweepConfig().agentMaxMs + 5 * MIN);
}

export interface SweepIo {
  /** 모델에 의심을 알린다 (한 줄). 대답을 시키지 않고 다음 요청에 실려 간다. 끝낸 작업은 알리지 않는다: 완료 알림이 이유와 함께 알린다 */
  notify(job: Job, text: string): void;
  /** 작업의 멈춤 의심(job.suspect)이 바뀌었다: 모니터가 다시 읽게 한다 */
  changed?(): void;
  /** 작업을 끝낸다 (이유를 로그 · 상태에 남긴다) */
  stop(job: Job, reason: string): void;
  /** subagent 가 자기 실행 폴더에 쓰는 상태 파일의 마지막 갱신 시각 (없으면 null) */
  heartbeat(job: Job): number | null;
  /** subagent 가 한도 대기(oxy-rate) 중이면 그 끝나는 시각 (아니면 null) */
  waitingUntil(job: Job): number | null;
}

const span = (ms: number) => {
  if (ms >= MIN) { const m = Math.round(ms / MIN); return `${m} minute${m === 1 ? "" : "s"}`; }
  const s = Math.max(1, Math.round(ms / 1000));
  return `${s} second${s === 1 ? "" : "s"}`;
};
const limitText = (ms: number) => (ms >= MIN ? `${Math.round(ms / MIN)}m` : `${Math.max(1, Math.round(ms / 1000))}s`);

/** 모델이 읽는 글. 완료 알림(`[oxy-jobs] <id> ...`)과 같은 머리말의 한 문장 */
export const notices = {
  bashIdle: (j: Job, ms: number) => `[oxy-jobs] ${j.id} is still running but has printed no output for ${span(ms)}: ${j.label.replace(/\s+/g, " ").slice(0, 60)}`,
  agentHung: (j: Job, ms: number) => `[oxy-jobs] ${j.id} (${j.label}) may be hung: its heartbeat has been silent for ${span(ms)}.`,
  agentIdle: (j: Job, ms: number) => `[oxy-jobs] ${j.id} (${j.label}) is still running but has made no progress for ${span(ms)}.`,
};

/** 시스템이 끝낸 작업의 이유 한 문장: 완료 알림(summary)에 실려 모델에 간다 (job.stopNote) */
export const stopNotes = {
  timeLimit: (ms: number) => `It was stopped because it reached its time limit of ${span(ms)}.`,
};

/** 한 번의 점검. now 를 받으므로 시험은 가짜 시계로 부른다. 작업 하나의 실패(끝내기 예외)가 나머지 점검을 막지 않는다 */
export function sweepJobs(jobs: Job[], io: SweepIo, cfg: SweepConfig, now: number): void {
  for (const job of jobs) {
    try { sweepOne(job, io, cfg, now); } catch { /* 다음 작업으로 */ }
  }
}

function sweepOne(job: Job, io: SweepIo, cfg: SweepConfig, now: number): void {
  if (job.state !== "running" || job.startedAt === undefined) return;   // 시작 전 대기(슬롯 · vLLM)는 세지 않는다
  const seen = (job.noticed ??= new Set());
  const once = (key: string, text: string) => { if (!seen.has(key)) { seen.add(key); io.notify(job, text); } };
  const lastActive = Math.max(job.lastActivityAt ?? 0, job.startedAt);
  if (job.kind === "bash") {
    const idle = now - lastActive >= cfg.bashIdleMs;
    if (idle) once("idle", notices.bashIdle(job, cfg.bashIdleMs));
    suspect(job, io, idle ? "idle" : undefined);
    return;
  }
  const exited = job.proc !== undefined && job.proc.exitCode !== null;
  if (exited) { suspect(job, io, undefined); return; }   // 프로세스는 이미 끝났고 기록만 곧 끝난다: 끝낼 것도 알릴 것도 없다
  if (now - job.startedAt >= cfg.agentMaxMs) {
    job.stopNote = stopNotes.timeLimit(cfg.agentMaxMs);
    try { io.stop(job, `time limit ${limitText(cfg.agentMaxMs)}`); } catch (e) { if (!isStopped(job)) job.stopNote = undefined; throw e; }
    return;
  }
  const beat = Math.max(io.heartbeat(job) ?? 0, job.startedAt);
  const hung = Boolean(job.proc) && now - beat >= cfg.hungMs;
  if (hung) once("hung", notices.agentHung(job, cfg.hungMs));
  let idle = false;
  if (now - lastActive >= cfg.agentIdleMs) {
    const until = io.waitingUntil(job);
    if (until !== null && until > now) job.lastActivityAt = now;   // 한도 대기는 진행 없음이 아니다: 기다림이 끝난 때부터 다시 센다
    else { idle = true; once("idle", notices.agentIdle(job, cfg.agentIdleMs)); }
  }
  suspect(job, io, hung ? "hung" : idle ? "idle" : undefined);
}

/** 멈춤 의심은 알림(작업마다 한 번)과 달리 지금 상태다: 바뀔 때만 모니터에 알린다 */
function suspect(job: Job, io: SweepIo, next: Job["suspect"]): void {
  if (job.suspect === next) return;
  job.suspect = next;
  io.changed?.();
}

/** 시스템이 작업을 끝낸다: 이유를 작업 로그와 상태에 남기고 끝낸다 (끝내는 길은 mgr.stop 의 job.kill) */
export function stopWithReason(mgr: JobManager, job: Job, reason: string): void {
  job.stopReason = reason;
  mgr.logLine(job, `[oxy-jobs] stopped ${job.id} and its processes: ${reason}`);
  mgr.stop(job.id);
}

/** 실제 점검에 쓰는 파일 읽기: subagent 의 실행 폴더(sub/<작업 id>)의 state.json · live.json */
export function fileIo(mgr: JobManager, base: Pick<SweepIo, "notify">): SweepIo {
  const dirOf = (job: Job) => { try { return subRunDir(mgr.runDir, job.id); } catch { return null; } };
  return {
    notify: base.notify,
    changed: () => mgr.changed(),
    stop: (job, reason) => stopWithReason(mgr, job, reason),
    heartbeat: (job) => { const d = dirOf(job); return d ? readState(d)?.updatedAt ?? null : null; },
    waitingUntil: (job) => {
      const d = dirOf(job);
      if (!d) return null;
      try { const u = Number(JSON.parse(readFileSync(join(d, "live.json"), "utf8"))?.pending?.until); return Number.isFinite(u) ? u : null; } catch { return null; }
    },
  };
}

// ---------------------------------------------------------------- 끝난 작업에 남은 손자 (D8: 보고만 한다)

/** `ps -W` 출력에서 MSYS 프로세스 그룹 pgid 의 구성원 수 */
export function msysGroupMembers(psOutput: string, pgid: string): number {
  let n = 0;
  for (const line of psOutput.split(/\r?\n/).slice(1)) {
    const c = line.trim().split(/\s+/);
    if (c.length && !/^\d+$/.test(c[0])) c.shift();   // 상태 표시 글자(I · S 등)가 앞에 붙는 줄
    if (c[2] === pgid) n++;
  }
  return n;
}

const runPs = (shell: string): Promise<string | null> => new Promise((ok) => {
  execFile(shell, ["-c", "ps -W"], { encoding: "utf8", windowsHide: true, timeout: 10000 }, (err, stdout) => ok(err ? null : stdout));
});

/**
 * 작업이 끝났는데 그 MSYS 프로세스 그룹에 남은 프로세스 수. 그룹은 작업을 띄울 때 적은 pid 파일로만 찾는다 (이름 · 명령줄로 찾지 않는다).
 * pid 파일이 없거나 ps 를 읽지 못하면 0 (단정하지 않는다)
 */
export async function leftoverProcesses(shell: string, pidFile: string, ps: (shell: string) => Promise<string | null> = runPs): Promise<number> {
  let pid = "";
  try { pid = readFileSync(pidFile, "utf8").trim(); } catch { return 0; }
  if (!/^\d+$/.test(pid)) return 0;
  const out = await ps(shell);
  return out === null ? 0 : msysGroupMembers(out, pid);
}

/**
 * 끝난 작업에 남은 프로세스를 로그에 알린다 (D8: 알리기만 하고 끝내지 않는다). 시스템이 끝낸 작업이면 보지 않는다.
 * lookup 은 시험에서 바꾼다. 남은 수를 돌려준다
 */
export async function noteLeftover(job: Job, w: { line: (s: string) => void }, shell: string, pidFile: string, lookup: typeof leftoverProcesses = leftoverProcesses): Promise<number> {
  if (isStopped(job)) return 0;
  const n = await lookup(shell, pidFile);
  if (n) w.line(leftoverNote(n));
  return n;
}

export const leftoverNote = (n: number) =>
  `[oxy-jobs] ${n} process${n === 1 ? "" : "es"} from this job ${n === 1 ? "is" : "are"} still running in the background and ${n === 1 ? "was" : "were"} left running.`;

// ---------------------------------------------------------------- 모델에 가는 길 (index.ts 가 pi 에 연결한다)

export interface ModelMessage { customType: "oxy-jobs"; content: string; display: boolean }
export type Delivery = { deliverAs: "nextTurn" } | { triggerTurn: true; deliverAs: "followUp" };
/** 대답을 시키지 않고 다음 요청에 실려 가는 길 (의심 알림 · 회수 알림). 완료 알림만 모델을 깨운다 */
export const NEXT_TURN: Delivery = { deliverAs: "nextTurn" };

interface Pending { jobId: string; text: string }

/**
 * 주기 점검의 의심 알림 길. 대화형은 바로 다음 요청에 실어 보내고, 비대화형(-p)은 모아 두었다가 대화가 끝나기 전에 내보낸다.
 * 모아 둔 알림은 내보낼 때 그 작업이 아직 실행 중일 때만 나간다: 그 사이에 끝난 작업의 "아직 실행 중" 알림은 거짓이다
 */
export function createNotifier(send: (m: ModelMessage, how: Delivery) => void, interactive: () => boolean) {
  const queue: Pending[] = [];
  return {
    notify(job: Job, text: string): void {
      if (!interactive()) { queue.push({ jobId: job.id, text }); return; }
      try { send({ customType: "oxy-jobs", content: text, display: true }, NEXT_TURN); } catch { /* 바뀐 세션의 pi: 알리지 않고 넘어간다 */ }
    },
    /** 모아 둔 알림을 비우고, 아직 실행 중인 작업의 것만 돌려준다 */
    drain(find: (id: string) => Job | undefined): string[] {
      return queue.splice(0).filter((n) => find(n.jobId)?.state === "running").map((n) => n.text);
    },
  };
}

/** 회수로 끝낸 작업이 있을 때 모델에만 알리는 글 (화면에 줄을 더하지 않고, 대답을 시키지 않는다) */
export const reclaimMessage = (killed: number): { message: ModelMessage; how: Delivery } => ({
  message: { customType: "oxy-jobs", content: `[oxy-jobs] ${killed} job${killed === 1 ? "" : "s"} left running by a previous session ${killed === 1 ? "was" : "were"} stopped when this session started.`, display: false },
  how: NEXT_TURN,
});

type Handle = ReturnType<typeof setInterval>;
export interface Timers { set: (fn: () => void, ms: number) => Handle; clear: (h: Handle) => void }

/** 점검 타이머: 본 대화에 하나 (subagent 는 두지 않는다). 다시 시작해도 늘지 않고, 끝내면 지운다 */
export function createSweeper(subRun: boolean, intervalMs: number, tick: () => void, timers: Timers = { set: (fn, ms) => setInterval(fn, ms), clear: (h) => clearInterval(h) }) {
  let handle: Handle | null = null;
  return {
    start(): void {
      if (subRun || handle) return;
      handle = timers.set(() => { try { tick(); } catch { /* 점검 실패가 작업을 막지 않는다 */ } }, intervalMs);
      handle.unref?.();
    },
    stop(): void { if (handle) { timers.clear(handle); handle = null; } },
    get running(): boolean { return handle !== null; },
  };
}
