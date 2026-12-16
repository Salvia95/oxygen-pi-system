// 프로세스 신원 (docs/job-lifecycle-spec.md §3.1): pid 가 살아 있어도 기록한 시각보다 늦게 만들어진 프로세스면 pid 가 다시 쓰인 다른 프로세스다.
// 생성 시각 조회는 비싸다(Windows 에서 한 번 약 1초). 그래서 pid 가 살아 있고 심장 박동이 신선하지 않을 때만, 여러 pid 를 한 번에 묻는다.
// 조회가 실패하면 "unknown": 부르는 쪽은 지우지 않고 끝내지 않는 쪽으로 판단한다.
import { spawnSync } from "node:child_process";

export const IDENTITY_TOLERANCE_MS = 2000;   // 기록 시각 쪽 오차 (기록은 프로세스를 만든 뒤에 남기므로 늘 늦다. 이 값은 시계 읽는 순서 차이만 덮는다)
export const HEARTBEAT_FRESH_MS = 30_000;    // 심장 박동이 이 안에 있으면 그 pid 는 지금 그 프로세스다 (조회 없이)
const QUERY_TIMEOUT_MS = 10_000;
const CACHE_MS = 30_000;

/** same: 같은 프로세스 · other: 살아 있지만 기록보다 늦게 만든 다른 프로세스 · gone: 없음 · unknown: 살아 있으나 판정하지 못함 */
export type ProcState = "same" | "other" | "gone" | "unknown";

export interface ProcRef {
  pid: number;
  /** 이 pid 의 프로세스가 이미 있었다고 확실한 시각 (ms) */
  at: number | null | undefined;
  /** 그 프로세스가 마지막으로 살아 있다고 쓴 시각 (ms). 신선하면 조회하지 않는다 */
  heartbeatAt?: number | null;
}

/** pid 들의 생성 시각(ms). 조회 자체가 실패하면 null. 이미 사라진 pid 는 결과에 없다 */
export type CreationTimeQuery = (pids: number[]) => Map<number, number> | null;

export function kernelAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === "EPERM"; }
}

export function parseCreationLines(out: string): Map<number, number> {
  const m = new Map<number, number>();
  for (const line of out.split(/\r?\n/)) {
    const x = line.trim().match(/^(\d+)\s+(\d{10,})$/);
    if (x) m.set(Number(x[1]), Number(x[2]));
  }
  return m;
}

function queryCreationTimes(pids: number[]): Map<number, number> | null {
  if (pids.length === 0) return new Map();
  const run = (cmd: string, args: string[]) => {
    const r = spawnSync(cmd, args, { encoding: "utf8", windowsHide: true, timeout: QUERY_TIMEOUT_MS });
    return r.error || r.status !== 0 ? null : (r.stdout ?? "");
  };
  if (process.platform === "win32") {
    const filter = pids.map((p) => `ProcessId=${p}`).join(" OR ");
    const out = run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      `Get-CimInstance Win32_Process -Filter "${filter}" | ForEach-Object { "$($_.ProcessId) $(([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds())" }`]);
    return out === null ? null : parseCreationLines(out);
  }
  const out = run("ps", ["-o", "pid=,etimes=", "-p", pids.join(",")]);
  if (out === null) return null;
  const now = Date.now(), m = new Map<number, number>();
  for (const line of out.split("\n")) {
    const x = line.trim().match(/^(\d+)\s+(\d+)$/);
    if (x) m.set(Number(x[1]), now - Number(x[2]) * 1000);
  }
  return m;
}

let query: CreationTimeQuery = queryCreationTimes;
const cache = new Map<number, { createdAt: number; at: number }>();
/** 조회가 실패했거나 비어 돌아온 pid 와 그 시각: 1초마다 · 요청마다 부르는 쪽이 매번 조회 제한 시간만큼 막히지 않게 한다 */
const missed = new Map<number, number>();

/** 이 pid 의 저장한 조회 결과를 버린다 (끝낸 프로세스의 pid 는 다시 쓰일 수 있다) */
export function forgetProcess(pid: number): void {
  cache.delete(pid);
  missed.delete(pid);
}

/** 시험용: 생성 시각 조회를 바꾼다 (null 이면 원래대로) */
export function setCreationTimeQuery(fn: CreationTimeQuery | null): void {
  query = fn ?? queryCreationTimes;
  cache.clear();
  missed.clear();
}

/** 여러 프로세스의 신원을 한 번에 판정한다 (결과는 refs 와 같은 순서). fresh: 저장한 결과를 쓰지 않고 새로 묻는다 (끝내기 직전) */
export function processStates(refs: ProcRef[], now = Date.now(), fresh = false): ProcState[] {
  const out: ProcState[] = refs.map(() => "gone");
  const ask: number[] = [];
  refs.forEach((r, i) => {
    if (!kernelAlive(r.pid)) return;
    if (typeof r.at !== "number" || !Number.isFinite(r.at) || r.at <= 0) { out[i] = "unknown"; return; }
    if (typeof r.heartbeatAt === "number" && now - r.heartbeatAt < HEARTBEAT_FRESH_MS) { out[i] = "same"; return; }
    out[i] = "unknown";
    if (!fresh) {
      const c = cache.get(r.pid);
      if (c && now - c.at < CACHE_MS) { out[i] = verdict(c.createdAt, r.at); return; }
      const m = missed.get(r.pid);
      if (m !== undefined && now - m < CACHE_MS) return;
    }
    if (!ask.includes(r.pid)) ask.push(r.pid);
  });
  if (ask.length === 0) return out;
  const found = query(ask);
  // 빈 결과는 조회가 놓친 것일 수 있다: 없다고 단정하지 않는다
  if (!found || found.size === 0) { for (const p of ask) missed.set(p, now); return out; }
  refs.forEach((r, i) => {
    if (!ask.includes(r.pid) || out[i] !== "unknown") return;
    const createdAt = found.get(r.pid);
    if (createdAt === undefined) { out[i] = "gone"; return; }
    cache.set(r.pid, { createdAt, at: now });
    missed.delete(r.pid);
    out[i] = verdict(createdAt, r.at as number);
  });
  return out;
}

const verdict = (createdAt: number, at: number): ProcState => (createdAt > at + IDENTITY_TOLERANCE_MS ? "other" : "same");

export function processState(pid: number, at: number | null | undefined, heartbeatAt?: number | null, now = Date.now(), fresh = false): ProcState {
  return processStates([{ pid, at, heartbeatAt }], now, fresh)[0];
}

/** 기록된 그 프로세스가 아직 돌고 있는가. 판정하지 못하면 돌고 있는 것으로 본다 (지우거나 끝내지 않는 쪽) */
export function stillRunning(pid: number, at: number | null | undefined, heartbeatAt?: number | null): boolean {
  const s = processState(pid, at, heartbeatAt);
  return s === "same" || s === "unknown";
}
