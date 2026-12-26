// 끝난 subagent 에 이어서 시키기 점검 (docs/system-prompt-spec.md §3 · §7 단계 4, pi RPC 모드, OXY_SUBAGENT_RESUME=on)
//   node tests/rpc-resume.mjs <pi cli.js> <작업 폴더(git 저장소)> <mock 요청 로그>     (PI_CODING_AGENT_DIR · mock vLLM 은 호출한 쪽에서 준비)
// A. 한 pi: 첫 helper → /oxy-rollover 로 세션을 넘긴 뒤 처음 번호로 이어서 시킴(두 번째 요청에 첫 지시 · 같은 역할 글 · 같은 모델) →
//    이어서 한 Job 이 표식 sleep 을 돌 때 모니터의 중지 요청으로 멈춤(손자 sleep 0개) → 멈춘 줄기는 이어서 시키기를 거절
// B. 다른 pi: 이어서 한 Job 이 표식 sleep 을 도는 중에 pi 만 강제 종료 → 새 pi 의 회수가 sub/<작업 id> 까지 끝냄,
//    새 pi 에서는 앞 번호로 이어서 시킬 수 없다는 답
// C. 답 없이 끝난(failed) helper 는 이어서 시킬 수 있다 · 도구 호출 도중에서 끊긴 세션도 pi 가 이어서 연다
// 세는 것 · 정리는 시험이 띄운 pi 의 pid 와 표식으로 찾은 sleep 의 pid 로만 한다.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findRun, readState, sendControl } from "../agent/extensions/oxy-jobs/state.ts";

const [cli, cwd, reqlog] = process.argv.slice(2);
const agentDir = process.env.PI_CODING_AGENT_DIR ?? "";
const jobsDir = join(agentDir, "jobs");
const uniq = `${process.pid}${Math.floor(Math.random() * 1e6)}`;
// 900초: 시험이 정리하지 못해도 15분 안에 스스로 끝난다. 표식은 실행마다 다르다
const [markA, markB] = [`900.${uniq}1`, `900.${uniq}2`];
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const poll = async (fn, ms, step = 200) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t0 > ms) return v; await sleepMs(step); } };
const readJson = (file) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };

function markedPids(m) {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `Get-CimInstance Win32_Process -Filter "Name='sleep.exe'" | Where-Object { ($_.CommandLine -split '\\s+') -contains '${m}' } | ForEach-Object { $_.ProcessId }`],
    { encoding: "utf8", windowsHide: true, timeout: 30000 });
  return (r.stdout ?? "").split(/\r?\n/).map((l) => Number(l.trim())).filter((n) => Number.isInteger(n) && n > 0);
}

const started = [];
function startPi(extraEnv = {}) {
  const p = spawn(process.execPath, [cli, "--mode", "rpc", "--no-session"], { cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: { ...process.env, OXY_SUBAGENT_RESUME: "on", ...extraEnv } });
  p.events = []; let buf = "";
  p.stdout.on("data", (d) => { buf += d; const lines = buf.split("\n"); buf = lines.pop(); for (const l of lines) { try { p.events.push(JSON.parse(l)); } catch { /* json 아닌 줄 */ } } });
  p.stderr.resume();
  p.exited = new Promise((ok) => p.on("exit", () => ok(true)));
  p.prompt = (message) => p.stdin.write(JSON.stringify({ id: `p${p.events.length}-${Math.random()}`, type: "prompt", message }) + "\n");
  p.sessionId = async () => {
    const id = `s${Math.random()}`;
    p.stdin.write(JSON.stringify({ id, type: "get_state" }) + "\n");
    const r = await poll(() => p.events.find((e) => e.type === "response" && e.id === id), 10000);
    return r?.data?.sessionId ?? null;
  };
  started.push(p);
  return p;
}
const requests = () => { try { return readFileSync(reqlog, "utf8").trim().split("\n").map((l) => JSON.parse(l).body); } catch { return []; } };
const text = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => p.text ?? "").join("") : JSON.stringify(c));
const userTexts = (b) => b.messages.filter((m) => m.role === "user").map((m) => text(m.content));
const toolTexts = (b) => b.messages.filter((m) => m.role === "tool").map((m) => text(m.content));
const jobOf = (runDir, id) => readState(runDir)?.jobs.find((j) => j.id === id);
const jobIn = (runDir, id, pred) => poll(() => { const j = jobOf(runDir ?? "", id); return j && pred(j) ? j : null; }, 40000);

const result = {};

try {
  // ------------------------------------------------------------ A: 한 pi
  const A = startPi({ OXY_FLOW: "on" });
  A.prompt(`scenario:sub-first FIRST-${uniq} worker`);
  const runDir = await poll(() => findRun(jobsDir, A.pid), 60000);
  const j1 = await jobIn(runDir, "job-1", (j) => j.state === "done");
  result.firstDone = Boolean(j1);
  const sessDir = join(runDir ?? "", "sessions", "job-1");
  result.sessionInRunDir = existsSync(sessDir) && readdirSync(sessDir).some((f) => f.endsWith("_job-1.jsonl"));
  result.noStraySessions = !existsSync(join(agentDir, "sessions"));
  const sidBefore = await A.sessionId();

  // 세션을 넘긴 뒤(새 세션 + 같은 작업 관리자)에도 처음 번호로 이어서 시킬 수 있다
  A.prompt(`/oxy-rollover scenario:sub-resume job-1 SECOND-${uniq}`);
  const j2 = await jobIn(runDir, "job-2", (j) => j.state === "done");
  const sidAfter = await A.sessionId();
  result.rolledOver = Boolean(sidBefore && sidAfter && sidBefore !== sidAfter);
  result.resumedJobRecorded = Boolean(j2 && j2.resumes === "job-1" && j2.agent === "worker");
  const second = requests().find((b) => userTexts(b).some((t) => t.includes(`SECOND-${uniq}`)) && userTexts(b).some((t) => t.startsWith(`Task: scenario:env FIRST-${uniq}`)) && userTexts(b).some((t) => t.startsWith("Task:") && t.includes(`SECOND-${uniq}`)));
  result.secondRequestHasFirst = Boolean(second);
  const firstReq = requests().find((b) => userTexts(b).some((t) => t.startsWith(`Task: scenario:env FIRST-${uniq}`)) && !userTexts(b).some((t) => t.includes(`SECOND-${uniq}`)));
  const sys = (b) => text(b?.messages?.[0]?.content);
  result.sameRoleAndModel = Boolean(second && firstReq && second.model === firstReq.model && sys(second).includes("You are a worker agent") && sys(firstReq).includes("You are a worker agent"));
  // 자식의 요청이 새 pi 의 본 대화 기록을 받지 않았다: 첫 지시와 이어서 한 지시, 첫 답까지가 전부
  result.secondOwnTurnsOnly = Boolean(j2 && j2.usage?.turns === 2);

  // 이어서 한 Job 의 중지: 처음 번호로 불러도 가장 최근(job-2)에서 이어지고, 새 번호(job-3)가 표식 sleep 을 돈다
  A.prompt(`scenario:sub-resume-sleep job-1 ${markA}`);
  const j3 = await jobIn(runDir, "job-3", (j) => j.state === "running");
  result.resumedRunning = Boolean(j3 && j3.resumes === "job-2");
  result.sleepRunning = Boolean(await poll(() => markedPids(markA).length >= 1, 20000, 500));
  if (!result.sleepRunning) console.error(`job-3 log: ${readFileSync(join(runDir ?? "", "logs", "job-3.log"), "utf8").slice(-800)}`);
  const seq = sendControl(runDir, "stop", "job-3");
  const ctl = await poll(() => { const s = readState(runDir); return s?.control?.seq === seq ? s : null; }, 10000);
  result.monitorStop = Boolean(ctl?.control?.ok && ctl.jobs.find((x) => x.id === "job-3")?.state === "stopped");
  result.sleepGoneAfterStop = Boolean(await poll(() => markedPids(markA).length === 0, 20000, 500));

  // 멈춘 줄기는 어느 번호로도 이어서 시키지 않는다 (사용자가 멈춘 것을 뒤집지 않는다)
  A.prompt(`scenario:sub-resume job-1 AGAIN-${uniq}`);
  const refused = await poll(() => requests().find((b) => userTexts(b).some((t) => t.includes(`AGAIN-${uniq}`)) && toolTexts(b).some((t) => t.includes("job-3 was stopped"))), 40000);
  result.stoppedRefused = Boolean(refused);
  result.noJobAfterRefusal = !jobOf(runDir, "job-4");

  // ------------------------------------------------------------ B: pi 가 강제 종료되고 새 pi 가 뜬다
  const B = startPi();
  B.prompt(`scenario:sub-first B-FIRST-${uniq} worker`);
  const runB = await poll(() => findRun(jobsDir, B.pid), 60000);
  await jobIn(runB, "job-1", (j) => j.state === "done");
  B.prompt(`scenario:sub-resume-sleep job-1 ${markB}`);
  await jobIn(runB, "job-2", (j) => j.state === "running");
  result.bSleepRunning = Boolean(await poll(() => markedPids(markB).length >= 1, 20000, 500));
  spawnSync("taskkill", ["/F", "/PID", String(B.pid)], { windowsHide: true });   // 트리 아님: 자식 pi · sleep 은 두고 본 대화만
  await Promise.race([B.exited, sleepMs(10000)]);
  result.sleepSurvives = markedPids(markB).length >= 1;
  const subDir = join(runB ?? "", "sub", "job-2");

  const C = startPi();
  C.prompt(`scenario:sub-resume job-1 C-${uniq}`);
  result.reclaimedResumedJob = Boolean(await poll(() => markedPids(markB).length === 0, 40000, 1000));
  result.subRecordClosed = Boolean(await poll(() => { const x = readJson(join(subDir, "reclaim.json")); return x?.closed === true && x.jobs.every((j) => j.ended); }, 8000));
  const gone = await poll(() => requests().find((b) => userTexts(b).some((t) => t.includes(`C-${uniq}`)) && toolTexts(b).some((t) => /unknown job id "job-1"/.test(t) && /start a new helper/i.test(t))), 40000);
  result.restartAnswer = Boolean(gone);

  // ------------------------------------------------------------ C: 실패한 줄기 · 도구 호출 도중에서 끊긴 세션
  const D = startPi();
  D.prompt(`scenario:sub-first-empty E-${uniq}`);
  const runD = await poll(() => findRun(jobsDir, D.pid), 60000);
  result.emptyFailed = Boolean(await jobIn(runD, "job-1", (j) => j.state === "failed"));
  D.prompt(`scenario:sub-resume job-1 E2-${uniq}`);
  const e2 = await jobIn(runD, "job-2", (j) => j.state === "done" || j.state === "failed");
  result.failedResumed = Boolean(e2 && e2.state === "done" && e2.resumes === "job-1"
    && requests().some((b) => userTexts(b).some((t) => t.startsWith(`Task: scenario:env-empty E-${uniq}`)) && userTexts(b).some((t) => t.startsWith(`Task: scenario:env E2-${uniq}`))));

  const F = startPi();
  F.prompt(`scenario:sub-first CUT-${uniq}`);
  const runF = await poll(() => findRun(jobsDir, F.pid), 60000);
  await jobIn(runF, "job-1", (j) => j.state === "done");
  const dirF = join(runF ?? "", "sessions", "job-1");
  const fileF = join(dirF, readdirSync(dirF).find((n) => n.endsWith("_job-1.jsonl")) ?? "");
  const lines = readFileSync(fileF, "utf8").split("\n").filter(Boolean);
  const cutAt = lines.findIndex((l) => l.includes('"role":"assistant"') && l.includes('"toolCall"'));
  writeFileSync(fileF, `${lines.slice(0, cutAt + 1).join("\n")}\n`);   // 도구 호출은 있고 그 결과는 없는 세션
  result.cutMade = cutAt > 0 && cutAt < lines.length - 1;
  F.prompt(`scenario:sub-resume job-1 CUT2-${uniq}`);
  const f2 = await jobIn(runF, "job-2", (j) => j.state === "done" || j.state === "failed");
  console.error(`cut session: job-2 ${f2?.state}: ${(f2?.result ?? "").slice(0, 160)}`);
  result.cutSessionOpened = Boolean(f2 && requests().some((b) => userTexts(b).some((t) => t.startsWith(`Task: scenario:env CUT-${uniq}`)) && userTexts(b).some((t) => t.startsWith(`Task: scenario:env CUT2-${uniq}`))));
} finally {
  for (const p of started) if (p.exitCode === null) spawnSync("taskkill", ["/F", "/PID", String(p.pid)], { windowsHide: true });
  for (const m of [markA, markB]) for (const pid of markedPids(m)) spawnSync("taskkill", ["/F", "/PID", String(pid)], { windowsHide: true });
  result.cleanClean = [markA, markB].every((m) => markedPids(m).length === 0);
}

console.log(JSON.stringify(result));
process.exit(Object.values(result).every(Boolean) ? 0 : 1);
