// pi 가 비정상 종료한 뒤 남은 작업의 회수 시뮬레이션 (docs/job-lifecycle-spec.md §3.2, §8 단계 3)
//   node tests/rpc-reclaim.mjs <pi cli.js> <작업 폴더>     (PI_CODING_AGENT_DIR · mock vLLM 은 호출한 쪽에서 준비)
// 확인: background 작업(표식 sleep)을 띄운 pi 의 pid 만 `taskkill /F /PID` (트리 아님) → 표식 sleep 은 살아 남는다 →
//       새 pi 세션을 시작하면 표식 sleep 0개 · 실행 폴더에 회수 기록 · 다른(살아 있는) 실행의 표식 sleep 은 그대로.
//       대화형(RPC)과 비대화형(-p, 상태 파일 없음 F13) 본 대화 모두.
// 표식은 실행마다 다르고, 세기 · 정리는 그 표식으로 찾은 pid 로만 한다 (이름 · 패턴으로 다른 실행의 sleep 을 끝내지 않는다).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { findRun } from "../agent/extensions/oxy-jobs/state.ts";

const [cli, cwd] = process.argv.slice(2);
const jobsDir = join(process.env.PI_CODING_AGENT_DIR ?? "", "jobs");
const uniq = `${process.pid}${Math.floor(Math.random() * 1e6)}`;
// 900초: 시험이 정리하지 못해도 15분 안에 스스로 끝난다
const mark = (n) => `900.${uniq}${n}`;
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const poll = async (fn, ms, step = 500) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t0 > ms) return v; await sleepMs(step); } };

/** 표식을 인자로 받은 sleep 의 pid 들 */
function markedPids(m) {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `Get-CimInstance Win32_Process -Filter "Name='sleep.exe'" | Where-Object { ($_.CommandLine -split '\\s+') -contains '${m}' } | ForEach-Object { $_.ProcessId }`],
    { encoding: "utf8", windowsHide: true, timeout: 30000 });
  return (r.stdout ?? "").split(/\r?\n/).map((l) => Number(l.trim())).filter((n) => Number.isInteger(n) && n > 0);
}

const started = [];   // 이 시험이 띄운 pi
function startPi(args, stdin) {
  const p = spawn(process.execPath, [cli, ...args], { cwd, stdio: [stdin ? "pipe" : "ignore", "pipe", "pipe"], windowsHide: true });
  p.stdout.resume(); p.stderr.resume();
  p.exited = new Promise((ok) => p.on("exit", () => ok(true)));
  started.push(p);
  return p;
}
const startRpc = (m) => {
  const p = startPi(["--mode", "rpc", "--no-session"], true);
  // RPC 모드의 확장은 첫 요청을 받을 때 시작된다: 새 세션도 요청 하나를 보낸다
  const message = m ? `scenario:bg-mark ${m}` : "scenario:env fresh session";
  p.stdin.write(JSON.stringify({ id: "p1", type: "prompt", message }) + "\n");
  return p;
};
const readJson = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };
const runOf = (p) => findRun(jobsDir, p.pid);
const recordOf = (p) => { const d = runOf(p); return d ? readJson(join(d, "reclaim.json")) : null; };

const T0 = Date.now();
const trace = (m) => { if (process.env.OXY_SIM_TRACE) console.error(`[${((Date.now() - T0) / 1000).toFixed(1)}s] ${m}`); };
const result = {};
const [mA, mB, mC] = [mark("1"), mark("2"), mark("3")];
try {
  // 다른(살아 있는) 실행: 회수가 건드리면 안 된다
  const live = startRpc(mB);
  result.liveStarted = (await poll(() => markedPids(mB).length >= 1, 30000)) === true;

  // 대화형 본 대화가 background 작업을 띄운다 → pi 만 강제 종료 (자식 트리는 두고)
  const victim = startRpc(mA);
  result.started = (await poll(() => markedPids(mA).length >= 1, 30000)) === true;
  result.recorded = Boolean(await poll(() => recordOf(victim)?.jobs?.some((j) => j.id === "job-1" && j.pid > 0 && j.spawnedAt > 0), 5000));
  const victimDir = runOf(victim);
  spawnSync("taskkill", ["/F", "/PID", String(victim.pid)], { windowsHide: true });
  result.piKilled = Boolean(await Promise.race([victim.exited, sleepMs(10000)]));
  result.leaked = markedPids(mA).length >= 1;   // 고치기 전에도 참이어야 한다: 시험이 누수를 실제로 만들었는가

  // 새 세션 → 회수
  const next = startRpc(null);
  trace("새 세션 시작");
  result.reclaimed = Boolean(await poll(() => markedPids(mA).length === 0, 40000, 1000));
  trace(`회수 확인 ${result.reclaimed}`);
  const rec = readJson(join(victimDir ?? "", "reclaim.json"));
  trace(`victim reclaim.json ${JSON.stringify(rec)} state.closed=${readJson(join(victimDir ?? "", "state.json"))?.closed} next.pid=${next.pid} nextRec=${JSON.stringify(recordOf(next))}`);
  result.recordClosed = Boolean(rec?.closed === true && rec.reclaimed?.some((x) => x.id === "job-1"));
  result.folderKept = Boolean(victimDir && existsSync(victimDir));
  result.otherRunUntouched = markedPids(mB).length >= 1 && live.exitCode === null && Boolean(runOf(live)) && recordOf(live)?.closed !== true;

  // 비대화형(-p): 상태 파일이 없다 (F13). 기록은 reclaim.json
  const pm = startPi(["--no-session", "-p", `scenario:bg-mark ${mC}`], false);
  result.pStarted = (await poll(() => markedPids(mC).length >= 1, 30000)) === true;
  const pDir = runOf(pm);
  result.pNoState = Boolean(pDir && !existsSync(join(pDir, "state.json")));
  result.pRecorded = Boolean(await poll(() => recordOf(pm)?.jobs?.some((j) => j.id === "job-1" && j.pid > 0), 5000));
  spawnSync("taskkill", ["/F", "/PID", String(pm.pid)], { windowsHide: true });
  await Promise.race([pm.exited, sleepMs(10000)]);
  result.pLeaked = markedPids(mC).length >= 1;
  trace("-p 누수 확인 뒤 새 세션");
  const next2 = startRpc(null);
  result.pReclaimed = Boolean(await poll(() => markedPids(mC).length === 0, 40000, 1000));
  result.pRecordClosed = Boolean(readJson(join(pDir ?? "", "reclaim.json"))?.closed === true);
  void next; void next2;
} finally {
  // 정리: 이 시험이 띄운 pi 는 pid 로, sleep 은 표식으로 찾은 pid 로만 끝낸다
  for (const p of started) if (p.exitCode === null) spawnSync("taskkill", ["/F", "/PID", String(p.pid)], { windowsHide: true });
  for (const m of [mA, mB, mC]) for (const pid of markedPids(m)) spawnSync("taskkill", ["/F", "/PID", String(pid)], { windowsHide: true });
  result.cleanClean = [mA, mB, mC].every((m) => markedPids(m).length === 0);
}

console.log(JSON.stringify(result));
process.exit(Object.values(result).every(Boolean) ? 0 : 1);
