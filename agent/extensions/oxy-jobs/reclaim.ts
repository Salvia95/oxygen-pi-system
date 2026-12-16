// 비정상 종료 뒤 회수 (docs/job-lifecycle-spec.md §3.2): 세션이 시작될 때 주인 pi 가 죽은 실행 폴더가 남긴 프로세스를 끝낸다.
// 끝내는 것은 reclaim.json 에 기록된 pid 가운데 신원이 "same" 인 것뿐이다 (_lib/proc.ts): 이름 · 명령줄 · 포트로 찾지 않는다.
// 판정하지 못하면(unknown) 아무것도 끝내지 않고 그 폴더를 남긴다 (정리하지 않는다). 다음 세션이 다시 본다.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "../_lib/common.ts";
import { forgetProcess, kernelAlive, processState, processStates } from "../_lib/proc.ts";
import { killMsysGroup, killPidTree, killPidTreeWithMsys, msysWinPid } from "./manager.ts";
import { type ReclaimEntry, type ReclaimFile, parseRunDirName, readReclaim, readState, writeReclaim } from "./state.ts";

const GONE_WAIT_MS = 3000;
// MSYS bash 는 띄운 Windows 프로세스(기록한 pid)보다 조금 늦게 만들어진다 (Git 의 bin/bash.exe 가 usr/bin/bash.exe 를 다시 띄운다)
const MSYS_START_SLACK_MS = 5000;
const pause = new Int32Array(new SharedArrayBuffer(4));

/** via: 신원을 확인한 프로세스. launcher = 기록한 pid, msys = pid 파일의 MSYS bash (기록한 pid 는 이미 없다) */
export type Via = "launcher" | "msys";
export type Killer = (entry: ReclaimEntry, dir: string, via: Via) => void;
/** pid 파일의 MSYS pid 가 가리키는 Windows pid. null: 없음, undefined: 조회 실패 */
export type MsysLookup = (pidFile: string) => { winPid: number } | null | undefined;

const pidFileOf = (dir: string, e: ReclaimEntry) => join(dir, "logs", `${e.id}.pid`);

/** 기록된 프로세스 하나를 끝낸다: subagent 는 트리와 그 안의 MSYS 그룹, bash 작업은 MSYS 그룹(과 기록한 Windows 트리) */
export const killRecorded = (shell: string): Killer => (e, dir, via) => {
  if (e.kind === "agent") { killPidTreeWithMsys(shell, e.pid); return; }
  // 그 bash 가 방금 확인한 프로세스일 때(msys)만 그룹이 실패하면 그 pid 하나를 끝낸다. launcher 쪽의 pid 파일 값은 확인하지 않았다
  killMsysGroup(shell, pidFileOf(dir, e), via === "msys");
  if (via === "launcher") killPidTree(e.pid);
};

/** `ps -W` 는 한 번만 부른다 (한 번에 약 1초) */
function psLookup(shell: string): MsysLookup {
  let ps: string | null | undefined;
  return (pidFile) => {
    let msys = "";
    try { msys = readFileSync(pidFile, "utf8").trim(); } catch { return null; }
    if (!/^\d+$/.test(msys)) return null;
    if (ps === undefined) {
      const r = spawnSync(shell, ["-c", "ps -W"], { encoding: "utf8", windowsHide: true, timeout: 10000 });
      ps = r.error || r.status !== 0 ? null : (r.stdout ?? "");
    }
    if (ps === null) return undefined;
    const winPid = msysWinPid(ps, msys);
    return winPid === null ? null : { winPid };
  };
}

export interface ReclaimResult {
  /** 이번에 끝낸 작업 수 */
  killed: number;
  /** 회수를 마치지 못해 정리하면 안 되는 실행 폴더 (pruneRuns 의 except 로 넘긴다) */
  pending: string[];
}

interface Item { dir: string; file: ReclaimFile; e: ReclaimEntry }

/** 실행 폴더와 그 아래 sub/<작업 id>(깊이 상관없이)의 회수 기록 */
function collect(dir: string, out: { dir: string; file: ReclaimFile }[] = []): { dir: string; file: ReclaimFile }[] {
  const file = readReclaim(dir);
  if (file) out.push({ dir, file });
  let subs: string[] = [];
  try { subs = readdirSync(join(dir, "sub")); } catch { /* subagent 없음 */ }
  for (const s of subs) collect(join(dir, "sub", s), out);
  return out;
}

function waitGone(pid: number): boolean {
  for (let waited = 0; waited <= GONE_WAIT_MS; waited += 100) {
    if (!kernelAlive(pid)) return true;
    Atomics.wait(pause, 0, 0, 100);
  }
  return !kernelAlive(pid);
}

export function reclaimRuns(jobsDir: string, opts: { shell: string; except?: string[]; kill?: Killer; lookup?: MsysLookup }): ReclaimResult {
  const res: ReclaimResult = { killed: 0, pending: [] };
  if (!existsSync(jobsDir)) return res;
  const kill = opts.kill ?? killRecorded(opts.shell);
  const lookup = opts.lookup ?? psLookup(opts.shell);
  const runs: { dir: string; pid: number; at: number; files: { dir: string; file: ReclaimFile }[] }[] = [];
  for (const name of readdirSync(jobsDir)) {
    const r = parseRunDirName(name);
    if (!r) continue;
    const dir = join(jobsDir, name);
    if (opts.except?.includes(dir)) continue;
    const files = collect(dir);
    if (files.every((f) => f.file.closed)) continue;
    runs.push({ dir, pid: r.pid, at: r.startedAt, files });
  }
  // 주인 pi 는 한 번에 묻는다 (pruneRuns 와 같다). 지금 pid 의 이전 실행(세션 교체)은 끝난 것으로 본다
  const owners = processStates(runs.map((r) => ({ pid: r.pid === process.pid ? 0 : r.pid, at: r.at, heartbeatAt: readState(r.dir)?.updatedAt })));
  for (const [n, { dir, files }] of runs.entries()) {
    const owner = owners[n];
    if (owner === "same") continue;
    if (owner === "unknown") { res.pending.push(dir); continue; }

    const items: Item[] = files.flatMap(({ dir: d, file }) => file.jobs.filter((e) => !e.ended).map((e) => ({ dir: d, file, e })));
    // 자식 pi(subagent)를 먼저: 그 트리가 자기 셸 작업까지 끝낸다
    items.sort((a, b) => Number(a.e.kind !== "agent") - Number(b.e.kind !== "agent"));
    const states = processStates(items.map((i) => ({ pid: i.e.pid, at: i.e.spawnedAt })));
    let unfinished = false;
    items.forEach((it, k) => {
      // 앞 항목을 끝내며 이미 없어졌을 수 있다: 끝내기 직전에 한 번 더 본다
      let s = states[k] === "same" ? processState(it.e.pid, it.e.spawnedAt, undefined, Date.now(), true) : states[k];
      let target = it.e.pid, via: Via = "launcher";
      if ((s === "gone" || s === "other") && it.e.kind === "bash") {
        // pi 가 죽으면 띄운 bash.exe 가 먼저 사라지고 MSYS bash 와 그 자식만 남을 수 있다: pid 파일의 MSYS pid 로 그 프로세스를 찾아 신원을 본다
        const m = lookup(pidFileOf(it.dir, it.e));
        if (m === undefined) s = "unknown";
        else if (m) { s = processState(m.winPid, it.e.spawnedAt + MSYS_START_SLACK_MS); target = m.winPid; via = "msys"; }
      }
      if (s === "gone" || s === "other") { it.e.ended = true; return; }
      if (s === "unknown") { unfinished = true; return; }
      kill(it.e, it.dir, via);
      forgetProcess(target); forgetProcess(it.e.pid);
      if (!waitGone(target)) { unfinished = true; return; }
      it.e.ended = true;
      (it.file.reclaimed ??= []).push({ id: it.e.id, at: Date.now() });
      res.killed++;
      // 무엇을 왜 끝냈는지 그 작업의 로그에 한 줄 (docs/job-lifecycle-spec.md 원칙 7)
      try { appendFileSync(join(it.dir, "logs", `${it.e.id}.log`), `[oxy-jobs] stopped ${it.e.id} and its processes: the pi that started it had exited\n`); } catch { /* 로그가 없어도 회수는 끝난 것 */ }
    });
    for (const f of files) { f.file.closed = !unfinished; writeReclaim(f.dir, f.file); }
    if (unfinished) { res.pending.push(dir); continue; }
    const st = readState(dir);
    if (st && !st.closed) { try { writeAtomic(join(dir, "state.json"), JSON.stringify({ ...st, closed: true, updatedAt: Date.now() }, null, 1)); } catch { /* 무시 */ } }
  }
  return res;
}
