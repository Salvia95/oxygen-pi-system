// 본 대화 pi 가 강제 종료된 뒤 subagent 의 표식 sleep 회수 시뮬레이션 (docs/job-lifecycle-spec.md §3.2 · §3.3, §8 단계 4)
//   node tests/rpc-orphan.mjs <pi cli.js> <작업 폴더>     (PI_CODING_AGENT_DIR · mock vLLM 은 호출한 쪽에서 준비)
// 확인: subagent 가 표식 sleep 을 background 로 띄운 뒤 본 대화 pi 의 pid 만 `taskkill /F /PID` (트리 아님) →
//       자식 pi 는 OS(libuv job)가 곧 끝내고, 자식의 표식 sleep 은 남는다 (Q6) → 새 pi 세션의 회수가 sub/<작업 id> 까지 따라가 표식 sleep 0개 · 자식 기록 closed.
//       본 대화가 대화형(RPC)일 때와 비대화형(-p, 상태 파일 없음 F13)일 때 모두.
// 표식은 실행마다 다르고, 세기 · 정리는 그 표식으로 찾은 pid 와 시험이 기록한 pid 로만 한다.
// OXY_SIM_TRACE=1 이면 stderr 에 시각표를 낸다.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { kernelAlive, processState } from "../agent/extensions/_lib/proc.ts";
import { findRun } from "../agent/extensions/oxy-jobs/state.ts";

const [cli, cwd] = process.argv.slice(2);
const jobsDir = join(process.env.PI_CODING_AGENT_DIR ?? "", "jobs");
const uniq = `${process.pid}${Math.floor(Math.random() * 1e6)}`;
// 900초: 시험이 정리하지 못해도 15분 안에 스스로 끝난다
const mark = (n) => `900.${uniq}${n}`;
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const poll = async (fn, ms, step = 500) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t0 > ms) return v; await sleepMs(step); } };
// 자식 pi 는 OS 가 끝낸다: 몇 초면 된다
const CHILD_GONE_WINDOW_MS = 8000;

function markedPids(m) {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `Get-CimInstance Win32_Process -Filter "Name='sleep.exe'" | Where-Object { ($_.CommandLine -split '\\s+') -contains '${m}' } | ForEach-Object { $_.ProcessId }`],
    { encoding: "utf8", windowsHide: true, timeout: 30000 });
  return (r.stdout ?? "").split(/\r?\n/).map((l) => Number(l.trim())).filter((n) => Number.isInteger(n) && n > 0);
}

const started = [];   // 이 시험이 띄운 pi
const recordedChildren = [];   // 사라졌는지 확인하지 못한 자식 pi: { pid, spawnedAt }. 확인한 pid 는 다른 프로세스가 다시 쓸 수 있어 끝내지 않는다
function startPi(args, stdin) {
  const p = spawn(process.execPath, [cli, ...args], { cwd, stdio: [stdin ? "pipe" : "ignore", "pipe", "pipe"], windowsHide: true });
  p.stdout.resume(); p.stderr.resume();
  p.exited = new Promise((ok) => p.on("exit", () => ok(true)));
  started.push(p);
  return p;
}
// 새 세션: RPC 모드의 확장은 첫 요청을 받을 때 시작되므로 요청 하나를 보낸다 (회수는 session_start 에서)
const startRpc = () => {
  const p = startPi(["--mode", "rpc", "--no-session"], true);
  p.stdin.write(JSON.stringify({ id: "p1", type: "prompt", message: "scenario:env fresh session" }) + "\n");
  return p;
};
const readJson = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };
const T0 = Date.now();
const trace = (m) => { if (process.env.OXY_SIM_TRACE) console.error(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${m}`); };

/** 본 대화 하나를 띄워 subagent 의 표식 sleep 을 확인하고, 본 대화 pid 만 강제 종료한 뒤: 자식 pi 는 OS 가 끝내고 표식 sleep 은 남으며, 새 세션의 회수가 그것을 끝낸다 */
async function scenario(prefix, m, interactive) {
  const r = {};
  const main = interactive
    ? startPi(["--mode", "rpc", "--no-session"], true)
    : startPi(["--no-session", "-p", `scenario:sub-bg-mark ${m}`], false);
  if (interactive) main.stdin.write(JSON.stringify({ id: "p1", type: "prompt", message: `scenario:sub-bg-mark ${m}` }) + "\n");
  r.started = (await poll(() => markedPids(m).length >= 1, 40000)) === true;
  const runDir = findRun(jobsDir, main.pid);
  // 본 대화의 기록에서 자식 pi 의 pid 를 얻는다 (이름 · 패턴으로 찾지 않는다)
  const entry = await poll(() => readJson(join(runDir ?? "", "reclaim.json"))?.jobs?.find((j) => j.kind === "agent"), 10000);
  const child = entry?.pid;
  r.childRecorded = Number.isInteger(child) && child > 0;
  const subDir = join(runDir ?? "", "sub", "job-1");
  r.subRecorded = Boolean(await poll(() => readJson(join(subDir, "reclaim.json"))?.jobs?.some((j) => j.kind === "bash" && !j.ended), 10000));
  r.noStateFile = interactive ? true : Boolean(runDir && !existsSync(join(runDir, "state.json")));

  spawnSync("taskkill", ["/F", "/PID", String(main.pid)], { windowsHide: true });   // 트리 아님: 자식 · sleep 은 두고 본 대화만
  const tKill = Date.now();
  r.parentKilled = Boolean(await Promise.race([main.exited, sleepMs(10000)]));
  // 자식 pi 는 본 대화와 같은 job 에 있어 OS 가 바로 끝낸다 (Q6). 표식 sleep(MSYS)은 job 을 빠져나가 남는다
  r.childGone = Boolean(await poll(() => !kernelAlive(child), CHILD_GONE_WINDOW_MS, 250));
  if (r.childRecorded && !r.childGone) recordedChildren.push({ pid: child, spawnedAt: entry.spawnedAt });
  trace(`${prefix} 자식 pi 사라짐 ${((Date.now() - tKill) / 1000).toFixed(1)}s`);
  r.sleepSurvives = markedPids(m).length >= 1;
  r.subRecordOpen = readJson(join(subDir, "reclaim.json"))?.closed !== true;

  // 새 세션의 회수(§3.2)가 sub/<작업 id> 의 기록까지 따라가 끝낸다
  startRpc();
  r.reclaimed = Boolean(await poll(() => markedPids(m).length === 0, 40000, 1000));
  trace(`${prefix} 회수 확인 ${r.reclaimed}`);
  r.subRecordClosed = Boolean(await poll(() => { const x = readJson(join(subDir, "reclaim.json")); return x?.closed === true && x.jobs.every((j) => j.ended); }, 5000));
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [`${prefix}${k[0].toUpperCase()}${k.slice(1)}`, v]));
}

const result = {};
const [mA, mB] = [mark("1"), mark("2")];
try {
  Object.assign(result, await scenario("rpc", mA, true));
  Object.assign(result, await scenario("p", mB, false));
} finally {
  // 정리: 이 시험이 띄운 pi 와 기록한 자식 pi 는 pid 로, sleep 은 표식으로 찾은 pid 로만 끝낸다
  for (const p of started) if (p.exitCode === null) spawnSync("taskkill", ["/F", "/PID", String(p.pid)], { windowsHide: true });
  for (const c of recordedChildren) if (processState(c.pid, c.spawnedAt) === "same") spawnSync("taskkill", ["/F", "/PID", String(c.pid)], { windowsHide: true });
  for (const m of [mA, mB]) for (const pid of markedPids(m)) spawnSync("taskkill", ["/F", "/PID", String(pid)], { windowsHide: true });
  result.cleanClean = [mA, mB].every((m) => markedPids(m).length === 0) && recordedChildren.every((c) => processState(c.pid, c.spawnedAt) !== "same");
}

console.log(JSON.stringify(result));
process.exit(Object.values(result).every(Boolean) ? 0 : 1);
