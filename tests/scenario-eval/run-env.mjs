// 시험이 띄우는 pi 의 환경변수와 프로세스 (run.mjs · tests/skill-eval 이 같이 쓴다)
import { spawnSync } from "node:child_process";

/** 셸에서 물려받아도 되는 OXY_* · PI_*: 하네스의 위치와 브라우저 선택. 나머지(한도 · 켜고 끄기 · 예전 LLM 값 · 부모 pi 의 표시)는 결과를 바꾸므로 버린다 */
const KEEP = ["OXY_HOME", "OXY_NODE", "OXY_PI_CLI", "OXY_BROWSER", "OXY_BROWSER_PATH", "OXY_OBSCURA_PORT"];
const ALWAYS = { PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" };
const OURS = /^(OXY_|PI_)/i;

/** 물려받은 환경 → { env, dropped: 버린 이름 } */
export function cleanEnv(from = process.env) {
  const env = {}, dropped = [];
  for (const [k, v] of Object.entries(from)) { if (!OURS.test(k) || KEEP.includes(k.toUpperCase())) env[k] = v; else if (!(k in ALWAYS)) dropped.push(k); }
  return { env: { ...env, ...ALWAYS }, dropped: dropped.sort() };
}

/** 기록에 남길 환경: pi 가 실제로 받은 OXY_* · PI_*. 경로와 키는 뺀다 (키처럼 보이는 이름은 값 대신 표시만) */
export function envRecord(env) {
  const out = {};
  for (const k of Object.keys(env).filter((x) => OURS.test(x)).sort()) {
    if (/^(OXY_HOME|OXY_NODE|OXY_PI_CLI|OXY_BROWSER_PATH|OXY_LLM_INHERIT_KEYS|PI_CODING_AGENT_DIR|PI_PACKAGE_DIR)$/.test(k)) continue;
    out[k] = /KEY|TOKEN|SECRET|PASS/i.test(k) ? "(값 생략)" : String(env[k]);
  }
  return out;
}

// ---------------------------------------------------------------- 프로세스 트리
/** 프로세스 표 → [{ pid, ppid, at: 만든 시각(100ns, 모르면 0n) }]. 읽지 못했으면 null. 메모리가 모자란 PC 에서는 20초를 넘겨 실패한 적이 있어(2026-12-23), 다시 읽을 때(n)마다 오래 기다린다 */
function processTable(n = 0) {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 })" }'], { encoding: "utf8", windowsHide: true, timeout: 20000 * (n + 1) });
  if (r.error || r.status !== 0) return null;
  return (r.stdout ?? "").split(/\r?\n/).map((l) => l.trim().match(/^(\d+) (\d+) (\d+)$/)).filter(Boolean).map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), at: BigInt(m[3]) }));
}
/** nodes 에서 시작해 table 안의 자식을 이어 붙인다 (nodes 를 고쳐 돌려준다) */
function grow(nodes, table) {
  for (let i = 0; i < nodes.length; i++) for (const p of table) if (p.ppid === nodes[i].pid && p.pid !== p.ppid && p.at >= nodes[i].at && !nodes.some((n) => n.pid === p.pid && n.at === p.at)) nodes.push(p);
  return nodes;
}
const nodesOf = (table, root) => { const start = table.find((p) => p.pid === root); return start?.at ? grow([start], table) : []; };
/**
 * root 와 그 아래 pid. Windows 의 부모 번호는 부모가 죽은 뒤에도 남고 번호는 다시 쓰이므로, 부모보다 먼저 만들어진 "자식" 은 남의 프로세스다: 만든 시각이 부모와 같거나 늦은 것만 따라간다.
 * 시각을 모르는 것과 표에 없는 root 도 따라가지 않는다
 */
export const treeOf = (table, root) => nodesOf(table, root).map((p) => p.pid);
/** 끝낸 트리(nodes)의 프로세스가 그 표를 읽은 뒤에 띄운 것과 그 아래. 부모의 번호가 그사이 다시 쓰였으면, 새 주인보다 늦게 생긴 자식은 새 주인의 것이다 */
function lateOf(nodes, table) {
  const known = (p) => nodes.some((n) => n.pid === p.pid && n.at === p.at);
  const mine = (p) => nodes.some((n) => p.ppid === n.pid && p.at >= n.at && !table.some((o) => o.pid === n.pid && o.at !== n.at && o.at <= p.at));
  return grow(table.filter((p) => p.pid !== p.ppid && !known(p) && mine(p)), table);
}
/** pid 들을 끝낸다. 그 가운데 MSYS 프로세스가 있으면 그 그룹째 먼저 */
function endPids(pids) {
  const ps = spawnSync("bash", ["-c", "ps -W"], { encoding: "utf8", windowsHide: true, timeout: 15000 }).stdout ?? "";
  const groups = new Set();
  // ps -W: PID PPID PGID WINPID … (앞에 I · S 같은 상태 글자가 붙을 수 있다). MSYS 가 아닌 프로세스는 PGID 가 0 이다
  for (const l of ps.split("\n")) { const [, , pgid, win] = (l.match(/\d+/g) ?? []).map(Number); if (pgid > 1 && pids.includes(win)) groups.add(pgid); }
  if (groups.size) spawnSync("bash", ["-c", [...groups].map((g) => `kill -9 -- -${g}`).join("; ")], { windowsHide: true, timeout: 15000, stdio: "ignore" });
  spawnSync("taskkill", ["/F", ...pids.flatMap((p) => ["/PID", String(p)])], { windowsHide: true, timeout: 15000, stdio: "ignore" });
}

/**
 * 이 도구가 띄운 pid 와 그 아래를 모두 끝낸다 (서버 · 자식 pi 가 남아 돈을 쓰지 않게).
 * `taskkill /T` 를 쓰지 않는다: Git Bash 는 fork/exec 흉내 때문에 손자의 Windows 부모가 이미 없어 트리에서 빠지고(agent/extensions/oxy-jobs/manager.ts 의 실측), 부모 번호만 믿어 다시 쓰인 번호를 따라갈 수 있다.
 * 그래서 트리 안 MSYS 프로세스의 그룹을 먼저 끝내고 나머지를 pid 로 하나씩 끝낸다. 이름으로는 끝내지 않는다.
 * root 를 먼저 죽이고 부르면 안 된다: node 가 죽으면 바로 아래 bash 도 함께 죽어, 그 아래 sleep · 서버를 찾아갈 길이 없어진다 (2026-12-22 실측). 목록을 만드는 1초쯤은 root 가 더 돈다.
 * root 는 아직 끝나지 않은 우리 자식이어야 한다 (Node 가 핸들을 쥐고 있어 그 번호는 다시 쓰이지 않는다. endChild 가 지킨다).
 * 표를 읽지 못하면 알리고 root 라도 끝낸다. 끝낸 뒤 표를 한 번 더 읽어, 첫 표 뒤에 생긴 것도 끝낸다. deps 는 단위 시험이 바꿔 넣는다
 */
export function killTree(pid, { table = processTable, end = endPids } = {}) {
  if (!pid) return;
  if (process.platform !== "win32") { try { process.kill(pid, "SIGKILL"); } catch { /* 이미 끝남 */ } return; }
  let nodes = [], again = null;
  for (let n = 0; n < 3 && !nodes.length; n++) nodes = nodesOf(table(n) ?? [], pid);
  if (!nodes.length) { console.error(`! 프로세스 표를 읽지 못해 띄운 프로세스(${pid})만 끝낸다. 그 아래의 서버 · 자식 pi 가 남았을 수 있다`); end([pid]); return; }
  end(nodes.map((p) => p.pid));
  for (let n = 0; n < 2 && !again; n++) again = table(n);
  if (!again) { console.error(`! 끝낸 뒤 프로세스 표를 다시 읽지 못했다. ${pid} 아래에 늦게 생긴 프로세스가 남았을 수 있다`); return; }
  const late = lateOf(nodes, again).map((p) => p.pid);
  if (late.length) end(late);
}
/** 우리가 띄운 자식을 끝낸다. deep: 그 아래까지. 이미 끝난 자식은 번호가 다시 쓰였을 수 있어 건드리지 않는다 */
export function endChild(child, deep = true, tree = killTree) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (deep) tree(child.pid);
  child.kill();
}

const active = new Set();
let guarded = false;
/** 띄운 자식을 적어 둔다: Ctrl-C · 예외로 이 도구가 끝나도 자식 트리를 끝낸다. → 끝났을 때 부를 함수 */
export function guardChild(child) {
  if (!guarded) {
    guarded = true;
    const killAll = () => { for (const c of active) { active.delete(c); endChild(c); } };
    process.on("exit", killAll);
    for (const [sig, code] of [["SIGINT", 130], ["SIGBREAK", 131], ["SIGTERM", 143], ["SIGHUP", 129]]) process.on(sig, () => { killAll(); process.exit(code); });
  }
  active.add(child);
  return () => active.delete(child);
}
