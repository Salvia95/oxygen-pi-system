// oxy-jobs 작업 관리자: 백그라운드 bash 작업과 subagent 를 같은 목록·대기열·로그로 관리한다.
//   로그는 실행 폴더(agent/jobs/run-<pid>-<시작 시각>/logs/)에 둔다. 상태 파일 형식은 state.ts
import { type ChildProcess, spawnSync } from "node:child_process";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { renameRetry } from "../_lib/common.ts";
import { SidePanes } from "./sidepane.ts";
import { type JobsState, type JobSnapshot, type SuspectS, ReclaimLog, STATE_VERSION, clipResult, lastLine, runDirName } from "./state.ts";

export type JobKind = "bash" | "agent";
export type JobState = "queued" | "running" | "done" | "failed" | "stopped";
/** 기다리는 동안(await) 다른 곳에서 멈췄는지. 비교를 함수로 해서 TypeScript 가 앞선 대입으로 좁힌 타입을 쓰지 않게 한다 */
export const isStopped = (job: { state: JobState }): boolean => job.state === "stopped";

export interface Job {
  id: string;
  kind: JobKind;
  label: string;          // 화면 표시용 (명령 또는 "scout: 작업 요약")
  agent?: string;         // kind=agent: agent 이름
  task?: string;          // 맡긴 작업 전문 (bash: 명령 전문)
  target?: JobTarget;     // kind=agent: 자식 pi 가 쓰는 작업 수준 · 연결 · 모델 · thinking
  state: JobState;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  exitCode?: number | null;
  logFile: string;
  tail: string[];         // 마지막 출력 줄 (최대 TAIL_MAX)
  result?: string;        // subagent 최종 답변
  usage?: { turns: number; input: number; output: number; cache?: number; cost?: number; maxInput?: number };
  reported: boolean;      // 완료를 모델에게 알렸는지
  notify: boolean;        // 완료 시 모델에게 알릴지 (wait:false 로 시작한 작업)
  /** 마지막으로 출력이 있었던 시각 (주기 점검의 무출력 판단, sweep.ts). 없으면 startedAt */
  lastActivityAt?: number;
  /** 지금 멈춘 것으로 의심되는가 (주기 점검이 계산: 모니터의 `stuck?` 배지). 알림이 작업마다 한 번인 것과 달리 출력 · 진행이 돌아오면 풀린다 */
  suspect?: SuspectS;
  /** 주기 점검이 이미 모델에 알린 것 (무출력 · 멈춤 의심 · 진행 없음): 작업마다 한 번 */
  noticed?: Set<string>;
  /** 시스템이 끝낸 이유 (예: "time limit 60m"). 상태 파일에 싣는다 */
  stopReason?: string;
  /** 같은 이유를 모델이 읽는 한 문장으로. 완료 알림에 실린다 (sweep.ts stopNotes) */
  stopNote?: string;
  /** 이어서 시킬 수 있는 helper 의 세션 (OXY_SUBAGENT_RESUME=on 일 때만, resume.ts). 줄기의 Job 들이 같은 값을 쓴다 */
  session?: JobSession;
  /** 이어서 한 Job 이 이은 앞 Job 의 번호 */
  resumes?: string;
  /** 결과에 붙일 한 줄 (자식의 컨텍스트가 절반을 넘게 참, resume.ts contextNote) */
  contextNote?: string;
  proc?: ChildProcess;
  kill?: () => void;      // 작업을 끝내는 방법 (bash 작업: MSYS 프로세스 그룹까지). 없으면 killTree(proc)
}

const TAIL_MAX = 200;
type LogWriter = { line: (s: string) => void; chunk: (s: string) => void; close: () => void };

const fmtCap = (bytes: number) => (bytes >= 1024 * 1024 ? `${+(bytes / 1024 / 1024).toFixed(2)} MB` : `${Math.round(bytes / 1024)} KB`);
export const logCutNotice = (cap: number) => `[oxy-jobs] log cut: the start of this log was dropped to stay under ${fmtCap(cap)}`;

/** helper 의 세션: id = 줄기의 처음 Job 번호, dir = 실행 폴더 아래 sessions/<id>, cwd = 처음 띄운 작업 폴더 (pi 는 폴더별로 세션을 찾는다) */
export interface JobSession { id: string; dir: string; cwd: string }

/** subagent 가 쓰는 모델 (작업 수준 · agent 정의 · 부모에서 정해진 값) */
export interface JobTarget { level?: string; connection?: string; provider?: string; model?: string; thinking?: string }

/** 동시 실행 개수 제한 (FIFO) */
export class Semaphore {
  private active = 0;
  private waiters: Array<() => void> = [];
  limit: number;
  constructor(limit: number) { this.limit = limit; }
  get running() { return this.active; }
  get waiting() { return this.waiters.length; }
  /** signal 이 중단되면 기다림 줄에서 빠지고 예외로 끝난다 (슬롯을 받지 않는다) */
  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw new Error("aborted");
    if (this.active >= this.limit) {
      await new Promise<void>((ok, no) => {
        const wake = () => { signal?.removeEventListener("abort", onAbort); ok(); };
        const onAbort = () => { const i = this.waiters.indexOf(wake); if (i >= 0) this.waiters.splice(i, 1); no(new Error("aborted")); };
        this.waiters.push(wake);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
    this.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      this.waiters.shift()?.();
    };
  }
}

/** vLLM /metrics 에서 대기·실행 중 요청 수와 KV 캐시 사용률을 읽는다 (지표 이름은 버전마다 달라 여러 이름을 본다) */
export function parseVllmMetrics(text: string): { waiting: number; running: number; kvCache: number | null } {
  const sum = (names: string[]) => {
    let total = 0;
    let found = false;
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith("#")) continue;
      const m = line.match(/^([a-zA-Z_:]+)(?:\{[^}]*\})?\s+([0-9.eE+-]+)/);
      if (m && names.includes(m[1])) { total += Number(m[2]); found = true; }
    }
    return found ? total : null;
  };
  return {
    waiting: sum(["vllm:num_requests_waiting"]) ?? 0,
    running: sum(["vllm:num_requests_running"]) ?? 0,
    kvCache: sum(["vllm:kv_cache_usage_perc", "vllm:gpu_cache_usage_perc"]),
  };
}

/** Windows 에서는 자식까지 함께 종료해야 bash 가 띄운 프로세스가 남지 않는다 */
export function killTree(proc: ChildProcess | undefined) {
  if (!proc?.pid || proc.exitCode !== null) return;
  killPidTree(proc.pid);
}

/** pid 로 부르는 killTree. 그 pid 가 끝내려는 프로세스가 맞는지는 부르는 쪽이 정한다 (회수는 기록된 신원으로, reclaim.ts) */
export function killPidTree(pid: number) {
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true });
  else { try { process.kill(pid, "SIGTERM"); } catch { /* 이미 끝남 */ } }
}

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Windows 프로세스 root 의 하위 프로세스 pid (root 포함). 실패하면 [root] */
export function windowsDescendants(root: number): number[] {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId)\" }"], { encoding: "utf8", windowsHide: true, timeout: 15000 });
  const kids = new Map<number, number[]>();
  for (const line of (r.stdout ?? "").split(/\r?\n/)) {
    const [p, pp] = line.trim().split(/\s+/).map(Number);
    if (Number.isInteger(p) && Number.isInteger(pp)) kids.set(pp, [...(kids.get(pp) ?? []), p]);
  }
  const out = [root];
  for (let i = 0; i < out.length; i++) for (const c of kids.get(out[i]) ?? []) if (!out.includes(c)) out.push(c);
  return out;
}

/** `ps -W` 출력에서 Windows pid 가 winPids 에 든 MSYS 프로세스의 프로세스 그룹 (0 · 비 MSYS 제외) */
export function msysGroupsOf(psOutput: string, winPids: Set<number>): string[] {
  const groups = new Set<string>();
  for (const line of psOutput.split(/\r?\n/).slice(1)) {
    const c = line.trim().split(/\s+/);
    if (c.length && !/^\d+$/.test(c[0])) c.shift();   // 상태 표시 글자(I · S 등)가 앞에 붙는 줄
    const [, , pgid, winpid] = c;
    if (pgid && pgid !== "0" && /^\d+$/.test(pgid) && winPids.has(Number(winpid))) groups.add(pgid);
  }
  return [...groups];
}

/** `ps -W` 출력에서 MSYS pid 의 Windows pid (없으면 null) */
export function msysWinPid(psOutput: string, msysPid: string): number | null {
  for (const line of psOutput.split(/\r?\n/).slice(1)) {
    const c = line.trim().split(/\s+/);
    if (c.length && !/^\d+$/.test(c[0])) c.shift();
    const [pid, , , winpid] = c;
    if (pid === msysPid && /^\d+$/.test(winpid ?? "")) return Number(winpid);
  }
  return null;
}

/**
 * 자식 pi(subagent) 같은 Windows 프로세스 트리를 끝낸다. 그 안의 Git Bash 가 띄운 손자 프로세스는 Windows 부모가 끊겨 있어
 * taskkill /T 로는 남는다 (2026-11-12 실측: subagent 를 멈춰도 sleep 이 남음). 그래서 트리 안 MSYS 프로세스의 그룹을 먼저 끝낸다.
 */
export function killTreeWithMsys(shell: string, proc: ChildProcess | undefined) {
  if (!proc?.pid || proc.exitCode !== null) return;
  killPidTreeWithMsys(shell, proc.pid);
}

/** killTreeWithMsys 의 pid 판 (끝내려는 프로세스가 맞는지는 부르는 쪽이 정한다) */
export function killPidTreeWithMsys(shell: string, pid: number) {
  if (process.platform === "win32") {
    try {
      const tree = new Set(windowsDescendants(pid));
      const ps = spawnSync(shell, ["-c", "ps -W"], { encoding: "utf8", windowsHide: true, timeout: 10000 }).stdout ?? "";
      const groups = msysGroupsOf(ps, tree);
      if (groups.length) spawnSync(shell, ["-c", groups.map((g) => `kill -9 -- -${g} 2>/dev/null`).join("; ")], { windowsHide: true, timeout: 10000 });
    } catch { /* 아래 taskkill 로 */ }
  }
  killPidTree(pid);
}

/**
 * bash 작업 명령: 먼저 bash 의 MSYS pid 를 pidFile 에 적고 나서 명령을 실행한다.
 * Git Bash(MSYS)는 fork/exec 를 흉내 내느라 손자 프로세스의 Windows 부모가 사라져 있어 taskkill /T 로는 끝나지 않는다
 * (서버 · sleep 이 남고 출력 파이프가 닫히지 않는다). 대신 Windows 프로세스가 띄운 MSYS bash 는 자기 프로세스 그룹의 리더이므로
 * 그 그룹 전체를 MSYS kill 로 끝낸다 (bashKiller).
 */
export function bashJobScript(command: string, pidFile: string): string {
  return `printf %s "$$" > ${shQuote(pidFile.replace(/\\/g, "/"))}\n${command}`;
}

/** bashJobScript 로 시작한 작업을 끝낸다: MSYS 프로세스 그룹 → 실패하면 그 bash 하나 → 마지막으로 Windows 트리 */
export function bashKiller(shell: string, proc: ChildProcess, pidFile: string): () => void {
  return () => {
    if (proc.exitCode === null) killMsysGroup(shell, pidFile);
    killTree(proc);
  };
}

/** pidFile 에 적힌 MSYS pid 의 프로세스 그룹을 끝낸다 (그룹 → 실패하면 그 bash 하나). 그 bash 가 아직 살아 있을 때만 부른다: 죽은 뒤에는 MSYS pid 가 다시 쓰일 수 있다. 이미 죽은 뒤에 부를 때는 leaderAlive=false: 그룹만 끝내고 그 pid 하나는 건드리지 않는다 */
export function killMsysGroup(shell: string, pidFile: string, leaderAlive = true) {
  let pid = "";
  try { pid = readFileSync(pidFile, "utf8").trim(); } catch { /* 아직 시작 전 */ }
  if (/^\d+$/.test(pid)) {
    spawnSync(shell, ["-c", `kill -9 -- -${pid} 2>/dev/null${leaderAlive ? ` || kill -9 ${pid} 2>/dev/null` : ""}`], { windowsHide: true, timeout: 5000 });
  }
}

export function fmtDuration(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s` : `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
}

export class JobManager {
  jobs = new Map<string, Job>();
  private seq = 0;
  /** 작업 번호를 n 다음부터 센다 (다시 연 대화에 남은 예전 번호와 겹치지 않게, 작은 값으로는 되돌아가지 않는다) */
  skipTo(n: number): void { if (Number.isSafeInteger(n) && n <= 999_999_999 && n > this.seq) this.seq = n; }
  private listeners = new Set<() => void>();
  readonly bashSlots: Semaphore;
  readonly agentSlots: Semaphore;              // 연결을 모를 때(llm.json 없음)의 subagent 동시 실행 제한
  private connSlots = new Map<string, Semaphore>();

  readonly jobsDir: string;
  readonly runDir: string;    // 이 실행(세션)의 폴더. 첫 작업의 로그를 쓸 때 만든다
  readonly startedAt: number;
  /** 이 pi 가 비정상 종료해도 다음 세션이 남은 프로세스를 회수할 수 있게 띄운 프로세스를 적어 둔다 (reclaim.ts) */
  readonly reclaim: ReclaimLog;
  /** 작업 로그 하나의 크기 상한 (바이트; 정하지 않으면 자르지 않는다). 넘으면 앞을 잘라 뒤 절반을 남긴다 (docs/job-lifecycle-spec.md D9) */
  readonly logMaxBytes: number;
  private writers = new Map<string, LogWriter>();
  /** /jobs 로 연 옆 pane · 옆 창: 작업이 끝나면 닫는다 (sidepane.ts). 세션을 넘겨도 관리자와 함께 간다 */
  readonly sidePanes = new SidePanes();
  /** opts.runDir: subagent 는 본 대화의 실행 폴더 아래 sub/<작업 id> 를 쓴다 (state.ts 의 subRunDir) */
  constructor(jobsDir: string, opts: { maxBash: number; maxAgents: number; runDir?: string; logMaxBytes?: number }) {
    this.jobsDir = jobsDir;
    this.logMaxBytes = opts.logMaxBytes ?? 0;
    this.startedAt = Date.now();
    this.runDir = opts.runDir ?? join(jobsDir, runDirName(process.pid, this.startedAt));
    this.reclaim = new ReclaimLog(this.runDir, process.pid, this.startedAt);
    this.bashSlots = new Semaphore(opts.maxBash);
    this.agentSlots = new Semaphore(opts.maxAgents);
    mkdirSync(jobsDir, { recursive: true });
  }

  /** 연결마다 따로 두는 subagent 동시 실행 제한 (사내 vLLM 이 꽉 차도 다른 연결로 가는 작업은 기다리지 않는다) */
  slotsFor(connection: string | undefined, limit: number): Semaphore {
    if (!connection) return this.agentSlots;
    let s = this.connSlots.get(connection);
    if (!s) { s = new Semaphore(limit); this.connSlots.set(connection, s); }
    s.limit = limit;
    return s;
  }

  /** 모든 subagent 슬롯 (상태줄 · 상태 파일) */
  agentSlotTotals(): { running: number; limit: number; waiting: number } {
    // 연결별 슬롯을 쓰면 기본 슬롯은 쓰는 중일 때만 센다 (llm.json 이 있으면 보통 쓰지 않는다)
    const all = [this.agentSlots, ...this.connSlots.values()].filter((s, i) => i > 0 || s.running || s.waiting || !this.connSlots.size);
    return { running: all.reduce((n, s) => n + s.running, 0), limit: all.reduce((n, s) => n + s.limit, 0), waiting: all.reduce((n, s) => n + s.waiting, 0) };
  }

  onChange(fn: () => void) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  changed() {
    for (const fn of this.listeners) { try { fn(); } catch { /* UI 오류는 무시 */ } }
    try { this.sidePanes.settle(); } catch { /* pane 정리 실패가 작업을 막지 않는다 */ }
  }

  create(kind: JobKind, label: string, notify: boolean, extra: { agent?: string; task?: string; target?: JobTarget; session?: JobSession; resumes?: string } = {}): Job {
    const id = `job-${++this.seq}`;
    const job: Job = {
      id, kind, label, ...extra, state: "queued", createdAt: Date.now(), logFile: join(this.runDir, "logs", `${id}.log`),
      tail: [], reported: !notify, notify,
    };
    this.jobs.set(id, job);
    this.changed();
    return job;
  }

  /** 로그 파일과 tail 에 기록. 파일은 동기로 덧붙이고, 상한(logMaxBytes)을 넘으면 앞을 잘라 뒤 절반을 남긴다 */
  writer(job: Job): LogWriter {
    mkdirSync(dirname(job.logFile), { recursive: true });
    const cap = this.logMaxBytes;
    let fd: number | null = null;
    let size = 0;
    try { fd = openSync(job.logFile, "a"); size = statSync(job.logFile).size; } catch { /* 로그를 못 써도 작업은 계속 */ }
    // 앞을 자른 새 로그를 같은 폴더의 임시 파일에 써서 바꿔 넣는다 (중간에 실패해도 원래 로그가 남는다).
    // 실패하면 원래 로그를 그대로 두고 다시 덧붙이며, 다음 시도는 출력이 한 상한만큼 더 쌓인 뒤로 미룬다 (조각마다 다시 읽지 않게)
    const cut = () => {
      if (fd === null) return;
      const tmp = `${job.logFile}.cut`;
      try {
        const keep = Math.floor(cap / 2);
        const total = fstatSync(fd).size;
        const rd = openSync(job.logFile, "r");
        let kept: Buffer;
        try { kept = Buffer.alloc(Math.min(keep, total)); readSync(rd, kept, 0, kept.length, total - kept.length); } finally { closeSync(rd); }
        if (kept.length < total) {
          // 앞이 잘려 나간 조각은 버린다: 첫 줄바꿈 뒤부터, 줄바꿈이 없으면 UTF-8 이어지는 바이트(0x80-0xBF)를 건너뛴 글자 경계부터
          const nl = kept.indexOf(10);
          let from = nl + 1;
          if (nl < 0) while (from < kept.length && (kept[from] & 0xc0) === 0x80) from++;
          kept = kept.subarray(from);
        }
        const out = Buffer.concat([Buffer.from(`${logCutNotice(cap)}\n`), kept]);
        writeFileSync(tmp, out);
        closeSync(fd); fd = null;
        renameRetry(tmp, job.logFile);
        size = out.length;
      } catch {
        size = 0;
        try { rmSync(tmp, { force: true }); } catch { /* 임시 파일이 남아도 로그는 그대로 */ }
      }
      if (fd !== null) { try { closeSync(fd); } catch { /* 이미 닫힘 */ } fd = null; }
      try { fd = openSync(job.logFile, "a"); } catch { fd = null; }
    };
    const put = (s: string) => {
      if (fd === null) return;
      try { writeSync(fd, s); size += Buffer.byteLength(s); } catch { return; }
      if (cap > 0 && size > cap) cut();
    };
    let partial = "";
    const push = (l: string) => { job.tail.push(l); if (job.tail.length > TAIL_MAX) job.tail.shift(); };
    const w: LogWriter = {
      line: (s) => { put(s + "\n"); push(s); this.changed(); },
      chunk: (s) => {
        this.touch(job);
        put(s);
        const parts = (partial + s).split(/\r?\n/);
        partial = parts.pop() ?? "";
        for (const p of parts) push(p);
        if (parts.length) this.changed();
      },
      close: () => {
        if (partial) push(partial);
        partial = "";
        if (fd !== null) { try { closeSync(fd); } catch { /* 이미 닫힘 */ } fd = null; }
        if (this.writers.get(job.id) === w) this.writers.delete(job.id);
      },
    };
    this.writers.set(job.id, w);
    return w;
  }

  /** 작업 로그에 한 줄 (그 작업의 로그가 열려 있으면 거기에 이어서, 아니면 열었다 닫는다) */
  logLine(job: Job, text: string): void {
    const open = this.writers.get(job.id);
    if (open) { open.line(text); return; }
    const w = this.writer(job);
    w.line(text);
    w.close();
  }

  /** 출력 · 진행이 있었다: 시각을 적고, 무출력 의심(idle)이 있었으면 다음 점검을 기다리지 않고 바로 풀어 모니터에 알린다. 박동 끊김(hung)은 박동이 돌아올 때 점검이 푼다 */
  touch(job: Job): void {
    job.lastActivityAt = Date.now();
    if (job.suspect === "idle") { job.suspect = undefined; this.changed(); }
  }

  /** 작업이 띄운 프로세스를 회수 기록에 올리고, 끝나면 내린다 */
  track(job: Job, proc: ChildProcess) {
    if (!proc.pid) return;
    this.reclaim.start(job.id, job.kind, proc.pid);
    proc.once("exit", () => this.reclaim.end(job.id));
  }

  get(id: string) { return this.jobs.get(id); }
  list() { return [...this.jobs.values()]; }
  active() { return this.list().filter((j) => j.state === "queued" || j.state === "running"); }
  unreported() { return this.list().filter((j) => !j.reported && j.state !== "queued" && j.state !== "running"); }

  stop(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job || (job.state !== "running" && job.state !== "queued")) return false;
    job.state = "stopped";
    job.endedAt = Date.now();
    if (job.kill) job.kill(); else killTree(job.proc);
    this.changed();
    return true;
  }

  stopAll() { for (const j of this.active()) this.stop(j.id); }

  /** 작업이 끝날 때까지 기다린다 (timeoutMs 가 지나면 false) */
  waitAll(jobs: Job[], timeoutMs: number): Promise<boolean> {
    const done = () => jobs.every((j) => j.state !== "queued" && j.state !== "running");
    if (done()) return Promise.resolve(true);
    return new Promise((ok) => {
      const t = setTimeout(() => { off(); ok(false); }, timeoutMs);
      const off = this.onChange(() => { if (done()) { clearTimeout(t); off(); ok(true); } });
    });
  }

  /** 모니터용 상태 (state.ts 의 JobsState) */
  snapshot(cwd: string, control: JobsState["control"] = null): JobsState {
    const slot = (s: Semaphore) => ({ running: s.running, limit: s.limit, waiting: s.waiting });
    const jobs: JobSnapshot[] = this.list().map((j) => ({
      id: j.id, kind: j.kind, state: j.state, label: j.label,
      ...(j.agent ? { agent: j.agent } : {}), ...(j.task ? { task: j.task } : {}), ...(j.target ? { target: { ...j.target } } : {}),
      createdAt: j.createdAt, startedAt: j.startedAt ?? null, endedAt: j.endedAt ?? null, exitCode: j.exitCode ?? null,
      usage: j.usage ? { ...j.usage } : null,
      log: relative(this.runDir, j.logFile).replace(/\\/g, "/"),
      last: lastLine(j.tail), result: clipResult(j.result),
      ...(j.stopReason ? { reason: j.stopReason } : {}),
      ...(j.resumes ? { resumes: j.resumes } : {}),
      ...(j.suspect && j.state === "running" ? { suspect: j.suspect } : {}),
    }));
    return {
      version: STATE_VERSION, pid: process.pid, startedAt: this.startedAt, updatedAt: Date.now(), closed: false,
      cwd: cwd.replace(/\\/g, "/"), slots: { agents: this.agentSlotTotals(), bash: slot(this.bashSlots),
        byConnection: Object.fromEntries([...this.connSlots].map(([k, v]) => [k, slot(v)])) }, jobs, control,
    };
  }

  /** 이전 버전이 jobs 폴더 바로 아래에 남긴 로그 정리 (최근 keep 개만 남김) */
  pruneLogs(keep = 50) {
    if (!existsSync(this.jobsDir)) return;
    const files = readdirSync(this.jobsDir).filter((f) => f.endsWith(".log"))
      .map((f) => ({ f, t: statSync(join(this.jobsDir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const { f } of files.slice(keep)) rmSync(join(this.jobsDir, f), { force: true });
  }
}
