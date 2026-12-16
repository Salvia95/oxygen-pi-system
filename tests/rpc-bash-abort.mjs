// foreground bash 를 도중에 중단했을 때 MSYS 손자가 남지 않는지 (docs/job-lifecycle-spec.md Q2, §8 단계 5)
//   node tests/rpc-bash-abort.mjs <pi cli.js> <작업 폴더>     (PI_CODING_AGENT_DIR · mock vLLM 은 호출한 쪽에서 준비)
// RPC 모드의 pi 에서 표식 sleep 을 foreground bash 로 돌리다 {"type":"abort"} 를 보낸다 → 표식 sleep 0개.
// 표식은 실행마다 다르고, 세기 · 정리는 그 표식으로 찾은 pid 와 시험이 띄운 pi 의 pid 로만 한다.
import { spawn, spawnSync } from "node:child_process";

const [cli, cwd] = process.argv.slice(2);
const mark = `900.${process.pid}${Math.floor(Math.random() * 1e6)}`;   // 900초: 정리하지 못해도 15분 안에 스스로 끝난다
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const poll = async (fn, ms, step = 500) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t0 > ms) return v; await sleepMs(step); } };

function markedPids() {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `Get-CimInstance Win32_Process -Filter "Name='sleep.exe'" | Where-Object { ($_.CommandLine -split '\\s+') -contains '${mark}' } | ForEach-Object { $_.ProcessId }`],
    { encoding: "utf8", windowsHide: true, timeout: 30000 });
  return (r.stdout ?? "").split(/\r?\n/).map((l) => Number(l.trim())).filter((n) => Number.isInteger(n) && n > 0);
}

const result = {};
const pi = spawn(process.execPath, [cli, "--mode", "rpc", "--no-session"], { cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
pi.stdout.resume(); pi.stderr.resume();
try {
  pi.stdin.write(JSON.stringify({ id: "p1", type: "prompt", message: `scenario:bash-mark ${mark}` }) + "\n");
  result.started = (await poll(() => markedPids().length >= 1, 40000)) === true;
  pi.stdin.write(JSON.stringify({ id: "a1", type: "abort" }) + "\n");
  result.goneAfterAbort = Boolean(await poll(() => markedPids().length === 0, 20000, 1000));
} finally {
  if (pi.exitCode === null) spawnSync("taskkill", ["/F", "/T", "/PID", String(pi.pid)], { windowsHide: true });
  for (const pid of markedPids()) spawnSync("taskkill", ["/F", "/PID", String(pid)], { windowsHide: true });
  result.cleanClean = markedPids().length === 0;
}
console.log(JSON.stringify(result));
process.exit(Object.values(result).every(Boolean) ? 0 : 1);
