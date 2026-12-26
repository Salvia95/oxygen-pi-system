// oxy-jobs 상태 파일: 모니터 pane(별도 프로세스)이 작업 목록을 보고 중지를 요청할 수 있게 한다 (docs/monitor-spec.md §3).
//   agent/jobs/run-<pid>-<시작 시각>/state.json   현재 상태 (임시 파일에 쓰고 이름 바꾸기)
//   agent/jobs/run-<pid>-<시작 시각>/logs/        작업 로그
//   agent/jobs/run-<pid>-<시작 시각>/control/     모니터 → pi 요청 ({seq, op:"stop", id})
// pi 에 의존하지 않는다: pi 쪽(writer · inbox)과 모니터 쪽(find · read · send)이 같은 형식을 이 파일에서 가져다 쓴다.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, watch, type FSWatcher } from "node:fs";
import { basename, join } from "node:path";
import { writeAtomic } from "../_lib/common.ts";
import { processStates, stillRunning } from "../_lib/proc.ts";

export { writeAtomic };

export const STATE_VERSION = 1;
const RESULT_MAX = 2000;

export type JobKindS = "bash" | "agent";
export type JobStateS = "queued" | "running" | "done" | "failed" | "stopped";
/** 멈춤 의심: idle = 무출력 · 진행 없음이 기준을 넘음, hung = subagent 심장 박동이 끊김 (sweep.ts). 모니터가 `stuck?` 배지로 보인다 */
export type SuspectS = "idle" | "hung";

export interface JobSnapshot {
  id: string;
  kind: JobKindS;
  state: JobStateS;
  label: string;
  agent?: string;
  task?: string;
  target?: { level?: string; connection?: string; provider?: string; model?: string; thinking?: string }; // subagent 의 작업 수준 · 연결 · 모델 · thinking
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  exitCode: number | null;
  /** cache: 프롬프트 캐시로 읽고 쓴 입력 토큰(Claude), cost: 공급자가 알려 준 비용 합계 (없으면 0) */
  usage: { turns: number; input: number; output: number; cache?: number; cost?: number; maxInput?: number } | null;
  log: string;          // 실행 폴더 기준 상대 경로 (/ 구분)
  last: string;         // 마지막 출력 한 줄
  result: string | null; // subagent 최종 답변 앞부분
  /** 시스템이 끝낸 이유 (예: "time limit 60m"). 모니터는 모르는 필드를 무시한다 */
  reason?: string;
  /** 이어서 한 subagent 가 이은 앞 Job 의 번호 (모니터는 모르는 필드를 무시한다) */
  resumes?: string;
  /** 지금 멈춘 것으로 의심되는 실행 중인 작업 (주기 점검이 계산하고 출력 · 진행이 돌아오면 풀린다) */
  suspect?: SuspectS;
}

export interface SlotSnapshot { running: number; limit: number; waiting: number }

export interface ControlResult { seq: string; ok: boolean; message: string; at: number }

export interface JobsState {
  version: number;
  pid: number;
  startedAt: number;
  updatedAt: number;
  closed: boolean;      // pi 가 이 실행을 끝냈다 (세션 종료 · 교체). 모니터는 새 실행 폴더로 옮겨 가거나 끝낸다
  cwd: string;
  slots: { agents: SlotSnapshot; bash: SlotSnapshot; byConnection?: Record<string, SlotSnapshot> };
  jobs: JobSnapshot[];
  control: ControlResult | null;
}

export interface ControlRequest { seq: string; op: "stop"; id: string }

/** 실행 폴더 이름: run-<pid>-<시작 시각 ms> */
export const runDirName = (pid: number, startedAt: number) => `run-${pid}-${startedAt}`;

/**
 * subagent 의 실행 폴더 (docs/jobs-view-spec.md §3): 본 대화의 실행 폴더 아래 sub/<작업 id>.
 * 본 대화가 subagent 를 띄울 때 OXY_JOBS_PARENT(본 대화의 실행 폴더) · OXY_JOBS_PARENT_JOB(작업 id)을 넘기고, subagent 의 oxy-jobs 가 여기에 상태를 쓴다
 */
export const subRunDir = (parentRunDir: string, jobId: string): string => {
  if (!/^[\w.-]+$/.test(jobId)) throw new Error(`bad job id: ${jobId}`);
  return join(parentRunDir, "sub", jobId);
};

/** 환경변수로 받은 subagent 의 실행 폴더 (없거나 잘못되면 null) */
export function subRunFromEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  const parent = env.OXY_JOBS_PARENT, job = env.OXY_JOBS_PARENT_JOB;
  if (!parent || !job) return null;
  try { return subRunDir(parent, job); } catch { return null; }
}

/** 본 대화의 실행 폴더 아래 subagent 들의 상태 (작업 id → 상태). 모니터가 읽는다 */
export function readSubStates(runDir: string): Map<string, JobsState> {
  const out = new Map<string, JobsState>();
  let ids: string[] = [];
  try { ids = readdirSync(join(runDir, "sub")); } catch { return out; }
  for (const id of ids) {
    const s = readState(join(runDir, "sub", id));
    if (s) out.set(id, s);
  }
  return out;
}

export function parseRunDirName(name: string): { pid: number; startedAt: number } | null {
  const m = name.match(/^run-(\d+)-(\d+)$/);
  return m ? { pid: Number(m[1]), startedAt: Number(m[2]) } : null;
}

/** 마지막 출력 한 줄 (빈 줄 제외, 공백 정리) */
export function lastLine(tail: string[], max = 200): string {
  for (let i = tail.length - 1; i >= 0; i--) {
    const t = tail[i].replace(/\s+/g, " ").trim();
    if (t) return t.slice(0, max);
  }
  return "";
}

export function clipResult(s: string | undefined | null): string | null {
  if (s == null) return null;
  return s.length > RESULT_MAX ? `${s.slice(0, RESULT_MAX)} …` : s;
}

// ---------------------------------------------------------------- pi 쪽: 상태 쓰기

/**
 * 변경이 생기면 상태 파일을 다시 쓴다. 변경은 minGapMs(기본 250ms = 초당 4번) 간격으로 묶고,
 * 마지막으로 쓴 뒤 heartbeatMs(기본 5초) 동안 변경이 없으면 다시 써서 updatedAt 을 갱신해 모니터가 pi 가 살아 있는지 알 수 있게 한다.
 * heartbeat 는 쓸 때마다 다시 센다: 파일이 heartbeatMs 보다 오래 묵지 않고, 변경 직후 덧쓰지 않는다.
 */
export class StateWriter {
  readonly file: string;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private beat: ReturnType<typeof setTimeout> | null = null;
  private lastWrite = 0;
  private stopped = false;
  private snapshot: () => any;
  private minGapMs: number;
  private heartbeatMs: number;

  /** fileName: 같은 실행 폴더에 다른 상태 파일을 쓸 때 (oxy-monitor 의 live.json) */
  constructor(runDir: string, snapshot: () => any, opts: { minGapMs?: number; heartbeatMs?: number; fileName?: string } = {}) {
    mkdirSync(runDir, { recursive: true });
    this.file = join(runDir, opts.fileName ?? "state.json");
    this.snapshot = snapshot;
    this.minGapMs = opts.minGapMs ?? 250;
    this.heartbeatMs = opts.heartbeatMs ?? 5000;
    this.flush();
  }

  /** 마지막으로 쓴 때부터 heartbeatMs 뒤에 다시 쓰도록 맞춘다 */
  private armBeat(): void {
    if (this.beat) { clearTimeout(this.beat); this.beat = null; }
    if (this.stopped || this.heartbeatMs <= 0) return;
    this.beat = setTimeout(() => { this.beat = null; this.flush(); }, this.heartbeatMs);
    this.beat.unref?.();
  }

  /** 변경 알림: 곧(최대 minGapMs 뒤) 다시 쓴다 */
  changed(): void {
    if (this.stopped || this.timer) return;
    const wait = Math.max(0, this.lastWrite + this.minGapMs - Date.now());
    this.timer = setTimeout(() => { this.timer = null; this.flush(); }, wait);
    this.timer.unref?.();
  }

  flush(): void {
    if (this.stopped) return;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.lastWrite = Date.now();
    try { writeAtomic(this.file, JSON.stringify(this.snapshot(), null, 1)); } catch { /* 모니터용 부가 기능: 실패해도 작업은 계속 */ }
    this.armBeat();
  }

  /** 마지막으로 closed=true 를 쓰고 멈춘다 */
  close(): void {
    if (this.stopped) return;
    if (this.beat) { clearTimeout(this.beat); this.beat = null; }
    try {
      const s = this.snapshot();
      writeAtomic(this.file, JSON.stringify({ ...s, closed: true, updatedAt: Date.now() }, null, 1));
    } catch { /* 무시 */ }
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.stopped = true;
  }
}

// ---------------------------------------------------------------- pi 쪽: 요청 받기

/**
 * control/ 폴더의 요청 파일을 이름 순서대로 처리하고 지운다. fs.watch 로 바로 반응하고, watch 가 놓치는 경우를 위해 pollMs 마다 확인한다.
 * handle 은 처리 결과를 돌려준다. 결과는 onResult 로 넘겨 상태 파일에 싣는다.
 */
export class ControlInbox {
  readonly dir: string;
  private watcher: FSWatcher | null = null;
  private poll: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private handle: (req: ControlRequest) => { ok: boolean; message: string };
  private onResult: (r: ControlResult) => void;

  constructor(runDir: string, handle: (req: ControlRequest) => { ok: boolean; message: string },
    onResult: (r: ControlResult) => void, opts: { pollMs?: number } = {}) {
    this.dir = join(runDir, "control");
    mkdirSync(this.dir, { recursive: true });
    this.handle = handle;
    this.onResult = onResult;
    try { this.watcher = watch(this.dir, () => this.drain()); this.watcher.on("error", () => { /* poll 이 대신한다 */ }); } catch { /* poll 만 */ }
    const pollMs = opts.pollMs ?? 1000;
    if (pollMs > 0) { this.poll = setInterval(() => this.drain(), pollMs); this.poll.unref?.(); }
    this.drain();
  }

  drain(): void {
    if (this.busy) return;
    this.busy = true;
    try {
      let names: string[] = [];
      try { names = readdirSync(this.dir).filter((f) => f.endsWith(".json")).sort(); } catch { return; }
      for (const name of names) {
        const file = join(this.dir, name);
        let req: any;
        try { req = JSON.parse(readFileSync(file, "utf8")); } catch {
          // 쓰는 중이라 아직 읽을 수 없는 파일일 수 있다: 10초가 지나도 깨져 있으면 버린다
          try { if (Date.now() - statSync(file).mtimeMs > 10000) rmSync(file, { force: true }); } catch { /* 무시 */ }
          continue;
        }
        rmSync(file, { force: true });
        const seq = typeof req?.seq === "string" ? req.seq : name.replace(/\.json$/, "");
        let r: { ok: boolean; message: string };
        if (req?.op !== "stop") r = { ok: false, message: `unknown op: ${String(req?.op)}` };
        else if (typeof req.id !== "string" || !req.id) r = { ok: false, message: "id is required" };
        else { try { r = this.handle({ seq, op: "stop", id: req.id }); } catch (e: any) { r = { ok: false, message: String(e?.message ?? e) }; } }
        this.onResult({ seq, ...r, at: Date.now() });
      }
    } finally { this.busy = false; }
  }

  close(): void {
    this.watcher?.close(); this.watcher = null;
    if (this.poll) { clearInterval(this.poll); this.poll = null; }
  }
}

// ---------------------------------------------------------------- 모니터 쪽

/** pid 의 실행 폴더 중 가장 최근 것 (없으면 null) */
export function findRun(jobsDir: string, pid: number): string | null {
  let best: { dir: string; at: number } | null = null;
  let names: string[] = [];
  try { names = readdirSync(jobsDir); } catch { return null; }
  for (const n of names) {
    const r = parseRunDirName(n);
    if (!r || r.pid !== pid) continue;
    if (!best || r.startedAt > best.at) best = { dir: join(jobsDir, n), at: r.startedAt };
  }
  return best?.dir ?? null;
}

export function readState(runDir: string): JobsState | null {
  try {
    const s = JSON.parse(readFileSync(join(runDir, "state.json"), "utf8"));
    return s && s.version === STATE_VERSION ? (s as JobsState) : null;
  } catch { return null; }
}

/** 모니터용: pi(pid)가 그 실행 폴더의 시각 그대로 아직 돌고 있는가. 폴더가 없거나 판정하지 못하면 pid 가 살아 있는지만 본다 (_lib/proc.ts) */
export function piStillRunning(jobsDir: string, pid: number): boolean {
  const dir = findRun(jobsDir, pid);
  const at = dir ? parseRunDirName(basename(dir))?.startedAt : null;
  return stillRunning(pid, at, dir ? readState(dir)?.updatedAt : null);
}

/** 요청을 보낸다. 돌려준 seq 로 state.control 에서 결과를 찾는다 */
export function sendControl(runDir: string, op: "stop", id: string): string {
  const dir = join(runDir, "control");
  mkdirSync(dir, { recursive: true });
  const seq = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  writeAtomic(join(dir, `${seq}.json`), JSON.stringify({ seq, op, id }));
  return seq;
}

// ---------------------------------------------------------------- 회수 기록 (docs/job-lifecycle-spec.md §3.2)

export const RECLAIM_FILE = "reclaim.json";

/** 이 실행이 띄운 프로세스 하나. spawnedAt = 띄운 직후의 시각: 그 pid 의 프로세스가 이미 있었다고 확실한 시각 (신원 판정의 기록 시각) */
export interface ReclaimEntry { id: string; kind: JobKindS; pid: number; spawnedAt: number; ended?: boolean }

/**
 * 실행 폴더의 reclaim.json. 비정상 종료한 pi 가 남긴 프로세스를 다음 세션이 찾아 끝내는 데 필요한 것만 적는다.
 * state.json 과 달리 화면 유무와 관계없이 쓴다 (비대화형 `pi -p` 는 state.json 이 없다). 쓰기 실패는 작업을 막지 않는다.
 */
export interface ReclaimFile {
  version: number;
  pid: number;                 // 이 실행의 주인 pi
  startedAt: number;
  closed: boolean;             // 회수를 마쳤다: 다음 세션은 더 보지 않는다
  jobs: ReclaimEntry[];
  reclaimed?: { id: string; at: number }[];   // 회수로 끝낸 작업
  notice?: string;             // 이 세션 시작 때 이전 세션이 남긴 것을 정리했다는 한 줄
}

export function readReclaim(dir: string): ReclaimFile | null {
  try {
    const f = JSON.parse(readFileSync(join(dir, RECLAIM_FILE), "utf8"));
    return f && f.version === STATE_VERSION && Array.isArray(f.jobs) ? (f as ReclaimFile) : null;
  } catch { return null; }
}

export function writeReclaim(dir: string, f: ReclaimFile): void {
  try { mkdirSync(dir, { recursive: true }); writeAtomic(join(dir, RECLAIM_FILE), JSON.stringify(f, null, 1)); } catch { /* 부가 기능: 실패해도 작업은 계속 */ }
}

export class ReclaimLog {
  readonly dir: string;
  private file: ReclaimFile;
  constructor(dir: string, pid: number, startedAt: number) {
    this.dir = dir;
    this.file = { version: STATE_VERSION, pid, startedAt, closed: false, jobs: [] };
  }
  start(id: string, kind: JobKindS, pid: number): void {
    this.file.jobs = this.file.jobs.filter((j) => j.id !== id);
    this.file.jobs.push({ id, kind, pid, spawnedAt: Date.now() });
    writeReclaim(this.dir, this.file);
  }
  end(id: string): void {
    const j = this.file.jobs.find((x) => x.id === id);
    if (!j || j.ended) return;
    j.ended = true;
    writeReclaim(this.dir, this.file);
  }
  note(text: string): void {
    this.file.notice = text;
    writeReclaim(this.dir, this.file);
  }
  /** 이 실행을 마쳤다: 깨끗이 끝난 세션이 남긴 기록을 다음 세션이 다시 보지 않게 한다. 쓴 적이 없으면(작업을 띄우지 않은 세션) 폴더를 만들지 않는다 */
  close(): void {
    if (this.file.closed || !existsSync(join(this.dir, RECLAIM_FILE))) return;
    this.file.closed = true;
    writeReclaim(this.dir, this.file);
  }
}

// ---------------------------------------------------------------- 정리

/**
 * 실행 폴더 정리: 살아 있는 pi 의 폴더(와 except)는 남기고, 끝난 폴더는 최근 keep 개만 남긴다.
 * 지금 pid 의 이전 실행(세션 교체)도 끝난 것으로 본다. pid 가 살아 있어도 폴더 시각보다 늦게 만든 프로세스면 끝난 것이다.
 * 판정하지 못하면(생성 시각 조회 실패) 살아 있는 것으로 보고 남긴다.
 */
export function pruneRuns(jobsDir: string, keep = 20, except: string[] = []): void {
  if (!existsSync(jobsDir)) return;
  const runs: { dir: string; pid: number; at: number }[] = [];
  for (const n of readdirSync(jobsDir)) {
    const r = parseRunDirName(n);
    if (!r) continue;
    const dir = join(jobsDir, n);
    if (except.includes(dir)) continue;
    runs.push({ dir, pid: r.pid, at: r.startedAt });
  }
  const states = processStates(runs.map((r) => ({ pid: r.pid === process.pid ? 0 : r.pid, at: r.at, heartbeatAt: readState(r.dir)?.updatedAt })));
  const dead = runs.filter((_, i) => states[i] === "gone" || states[i] === "other");
  dead.sort((a, b) => b.at - a.at);
  for (const { dir } of dead.slice(keep)) rmSync(dir, { recursive: true, force: true });
}
