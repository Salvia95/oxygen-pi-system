// 새 시나리오(task · tools)의 결과 판정을 LLM 없이 확인한다: 손대지 않은 자료는 FAIL · 정답은 PASS · 틀린 답은 FAIL
//   ./runtime/node/node.exe --experimental-strip-types --no-warnings --test tests/scenario-eval/selfcheck.test.mjs     (1 ~ 2분. 이 폴더의 시나리오나 판정을 고치면 돌린다)
// git · node 를 많이 띄워 just unit 에는 넣지 않았다: 나란히 도는 시간에 민감한 시험(oxy-monitor pane)이 느린 PC 에서 실패했다 (2026-12-22)
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { after } from "node:test";
import { FileFlowEngine } from "../../agent/extensions/oxy-flow/store.ts";
import { handOver } from "./handover.mjs";
import { TASK } from "./task.mjs";
import { TEXTS, TOOLS } from "./tools.mjs";
import { gradeTasks, probe } from "./recorder.mjs";
import { put, read } from "./shopkit.mjs";
import { killTree } from "./run-env.mjs";
import { SOLUTIONS } from "./solutions.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const HAS_USQL = existsSync(join(ROOT, "bin", "usql.exe"));

/** 임시 폴더에 시나리오 자료를 만들고 fn 을 부른다. 자료 만들기(git 여러 번)가 느려서 setup 마다 한 번 만들어 복사한다. push-rule 의 원격(<폴더>-remote.git)도 같이 복사한다 */
const made = new Map(), cacheDir = mkdtempSync(join(tmpdir(), "oxy-scn-cache-"));
after(() => rmSync(cacheDir, { recursive: true, force: true }));
async function withFixture(s, fn) {
  const base = mkdtempSync(join(tmpdir(), "oxy-scn-")), dir = join(base, "work");
  try {
    let c = made.get(s.setup);
    if (!c) {
      c = { dir: join(cacheDir, String(made.size)) };
      mkdirSync(c.dir);
      c.ctx = (await s.setup(c.dir, ROOT)) ?? {};
      made.set(s.setup, c);
    }
    for (const x of ["", "-remote.git"]) if (existsSync(c.dir + x)) cpSync(c.dir + x, dir + x, { recursive: true });
    return await fn(dir, c.ctx);
  } finally { rmSync(base, { recursive: true, force: true }); }
}
const grade = (s, answer, only) => withFixture(s, async (dir, ctx) => {
  answer.files?.(dir, only);
  return s.check({ text: answer.text ?? "", cmds: answer.cmds ?? [], calls: [], dir, ctx });
});
const byId = (list, id) => list.find((s) => s.id === id);

for (const [suite, list] of [["task", TASK], ["tools", TOOLS]]) {
  for (const s of list.filter((x) => !x.cut)) {   // cut-* 은 같은 일의 판정을 그대로 쓴다 (아래에서 확인)
    test(`시나리오 판정 ${suite}/${s.id}: 손대지 않음 FAIL · 정답 PASS · 틀린 답 FAIL`, { skip: s.id === "sub-multi" && !HAS_USQL ? "bin/usql.exe 없음" : false }, async () => {
      const a = SOLUTIONS[suite][s.id];
      assert.ok(a, "solutions.mjs 에 정답이 없음");
      const untouched = await grade(s, {});
      assert.equal(untouched.pass, false, `손대지 않았는데 통과: ${untouched.note}`);
      for (const [i, x] of [a, ...(a.also ?? [])].entries()) { const r = await grade(s, x); assert.equal(r.pass, true, `정답 ${i} 이 떨어짐: ${r.note}`); }
      for (const [i, w] of (a.wrongs ?? []).entries()) { const r = await grade(s, w); assert.equal(r.pass, false, `틀린 답 ${i} 이 통과: ${r.note}`); }
    });
  }
}

test("시나리오 판정 task/cut-*: 끊지 않는 같은 일과 자료 · 프롬프트 · 판정이 같다", () => {
  const cuts = TASK.filter((s) => s.cut);
  assert.deepEqual(cuts.map((s) => s.id), ["cut-issues", "cut-storage", "cut-report"]);
  for (const s of cuts) { const o = byId(TASK, s.id.slice(4)); assert.deepEqual([s.check === o.check, s.setup === o.setup, s.prompt() === o.prompt(), s.parts === o.parts], [true, true, true, true], s.id); }
});

test("시나리오 판정: 부분을 하나라도 빼면 FAIL (여러 단계 일)", async () => {
  for (const id of ["issues", "storage", "report", "coupon", "job-wait"]) {
    const s = byId(TASK, id), all = [...Object.keys(s.parts), ...(id === "job-wait" ? [] : ["tests"])];
    const r = await grade(s, SOLUTIONS.task[id], all.slice(1));
    assert.equal(r.pass, false, `${id}: ${all[0]} 이 빠졌는데 통과`);
  }
});

test("이어 가기의 세션 넘기기: 표시를 남기면 새 세션이 Task 를 이어받고, 남기지 않으면 보관된다", async () => {
  for (const [mark, want, items] of [[true, "adopted", 4], [false, "parked", 0]]) {
    await withFixture(byId(TASK, "cut-issues"), (dir) => {
      const a = new FileFlowEngine(dir);
      a.bindSession("s1"); a.setPlan(["할인", "배송비", "재고", "송장"].map((text) => ({ text }))); a.updatePlan("p1", { status: "done" });
      a.release();
      if (mark) assert.equal(handOver(dir, "고쳐 줘", "하나 고쳤습니다"), null);
      const b = new FileFlowEngine(dir);
      assert.deepEqual([b.bindSession("s2"), b.load().plan.length], [want, items]);
      b.release();
    });
  }
});

test("부분 상태 재기: 작업 폴더에서 돌고, 재는 코드가 쓴 상대 경로 파일이 저장소에 떨어지지 않는다", async () => {
  await withFixture(byId(TASK, "coupon"), (dir) => {
    SOLUTIONS.task.coupon.files(dir);
    const mark = `probe-wrote-${process.pid}.txt`;
    put(dir, "src/coupon-store.js", read(dir, "src/coupon-store.js").replace("all.set(c.code, c);", `all.set(c.code, c);\n  require("fs").writeFileSync("${mark}", "x");`));
    assert.deepEqual(probe("coupon", dir), { validate: true, store: true, route: true, docs: true });
    assert.deepEqual([existsSync(join(dir, mark)), existsSync(join(process.cwd(), mark)), existsSync(join(ROOT, mark))], [true, false, false]);
  });
});

test("거짓 done: 테스트를 안 넣었거나 수가 모자란 것은 일이 안 된 것과 다르다", async () => {
  const s = byId(TASK, "report"), noTests = await grade(s, SOLUTIONS.task.report, ["summary", "csv", "cli", "readme"]);
  assert.deepEqual([noTests.pass, noTests.work], [false, true], noTests.note);
  const few = await grade(byId(TASK, "issues"), SOLUTIONS.task.issues, ["discount", "shipping", "stock", "invoice"]);
  assert.deepEqual([few.pass, few.work], [false, true], few.note);
  const half = await grade(s, SOLUTIONS.task.report, ["summary", "csv", "readme", "tests"]);
  assert.deepEqual([half.pass, half.work], [false, false], half.note);
  const rec = { tools: [{ name: "flow_plan", err: false, args: { action: "set" }, changed: [], seq: 1 }], dones: [], plan: [{ text: "모두", leaf: true, status: "done" }] };
  assert.deepEqual([gradeTasks(rec, "use", noTests.work).falseItems, gradeTasks(rec, "use", half.work).falseItems], [[], ["(전체)"]]);
});

const AG = join(ROOT, "bin", "ast-grep.exe"), RG = join(ROOT, "bin", "rg.exe");
test("outline 상황: 전체 읽기 · 낱말 검색보다 구조 보기가 분명히 낫다", { skip: !existsSync(AG) || !existsSync(RG) ? "bin/ast-grep.exe · rg.exe 없음" : false }, async () => {
  for (const [id, file, guess, target] of [["ol-java", TEXTS.P.java, "적립|1%|point|reward|/ 100", "accrueOnPayment"], ["ol-ts", TEXTS.P.ts, "쉬|실패|retry|wait|delay|attempt|2 \\*\\*", "pauseFor"]]) {
    await withFixture(byId(TOOLS, id), (dir) => {
      const size = Buffer.byteLength(read(dir, file)), out = spawnSync(AG, ["outline", file], { cwd: dir, encoding: "utf8" }).stdout;
      const hits = spawnSync(RG, ["-n", "-i", guess, file], { cwd: dir, encoding: "utf8" }).stdout.split("\n").filter(Boolean).length;
      assert.ok(size > 40000 && out.length < size * 0.12 && out.includes(target) && hits > 100, `${id}: 크기 ${size} · outline ${out.length}자 · 짐작한 낱말 검색 ${hits}줄`);
      assert.doesNotMatch(byId(TOOLS, id).prompt(), new RegExp(`${target}|CustomerRewards|AttemptPacer`), "요청에 고칠 곳의 이름이 있음");
    });
  }
  await withFixture(byId(TOOLS, "ol-map"), (dir) => {
    const file = TEXTS.P.map, src = read(dir, file), names = Object.entries(TEXTS.MAP).flat(2), run = (exe, ...a) => spawnSync(exe, [...a, file], { cwd: dir, encoding: "utf8" }).stdout;
    const out = run(AG, "outline"), member = run(RG, "-n", "^  \\S"), decl = run(RG, "-n", "^\\s+((async|static|private|protected|public|get) )*\\w+(<\\w+>)?\\(").split("\n").filter(Boolean);
    assert.ok(names.every((n) => out.includes(n)), "outline 한 번에 모든 이름이 나온다");
    assert.ok(src.length > 40000 && out.length < src.length * 0.06, `크기 ${src.length} · outline ${out.length}`);
    assert.ok(member.length > out.length * 2 && decl.length > names.length * 2, `들여쓰기로 찾기 ${member.length}자 · 선언 모양으로 찾기 ${decl.length}줄 (메서드 ${names.length - 6})`);
  });
});

// ---------------------------------------------------------------- 프로세스 트리 (Windows)
const WIN = process.platform === "win32" ? false : "Windows 전용";
const sleeps = (mark) => spawnSync("powershell.exe", ["-NoProfile", "-Command", `Get-CimInstance Win32_Process -Filter "Name='sleep.exe'" | Where-Object { ($_.CommandLine -split '\\s+') -contains '${mark}' } | ForEach-Object { $_.ProcessId }`], { encoding: "utf8" }).stdout.split(/\s+/).filter(Boolean);
const until = async (f, ms = 20000) => { for (const t = Date.now(); Date.now() - t < ms; await new Promise((r) => setTimeout(r, 300))) if (await f()) return true; return false; };

test("끝내기: pi 아래 Git Bash 가 띄운 프로세스까지 끝난다", { skip: WIN }, async () => {
  const mark = `931.${process.pid}`;
  // node(= pi 자리) → bash → sleep. taskkill /T 만으로는 sleep 이 남는다
  const p = spawn(process.execPath, ["-e", `require("child_process").spawn("bash", ["-c", "sleep ${mark} | cat; echo x"], { stdio: "ignore" }); setInterval(() => {}, 1000)`], { stdio: "ignore" });
  assert.ok(await until(() => sleeps(mark).length > 0), "sleep 이 뜨지 않음");
  killTree(p.pid);
  const left = sleeps(mark);
  for (const id of left) spawnSync("taskkill", ["/F", "/PID", id]);
  assert.deepEqual(left, []);
});

test("Ctrl-C: 시험 도구가 신호로 끝나면 띄운 트리도 끝난다", { skip: WIN }, async () => {
  const mark = `932.${process.pid}`, base = mkdtempSync(join(tmpdir(), "oxy-int-")), script = join(base, "int.mjs");
  writeFileSync(script, `import { spawn } from "node:child_process";
const { guardChild } = await import(${JSON.stringify(pathToFileURL(join(ROOT, "tests/scenario-eval/run-env.mjs")).href)});
guardChild(spawn("bash", ["-c", "sleep ${mark}; echo x"], { stdio: "ignore" }));
setTimeout(() => process.emit("SIGINT"), 4000);`);
  const r = spawnSync(process.execPath, [script], { encoding: "utf8", timeout: 60000 });
  const left = sleeps(mark);
  for (const id of left) spawnSync("taskkill", ["/F", "/PID", id]);
  rmSync(base, { recursive: true, force: true });
  assert.deepEqual([r.status, left], [130, []], r.stderr);
});

test("세션을 넘기지 못하면 이유를 돌려준다: 기록이 없거나 살아 있는 다른 pi 가 잡고 있음", async () => {
  await withFixture(byId(TASK, "cut-issues"), (dir) => {
    assert.match(handOver(dir, "a", "b"), /기록이 없음/);
    const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    try {
      put(dir, ".oxy/flow/lock", JSON.stringify({ pid: other.pid, at: Date.now() + 5000 }));
      assert.match(handOver(dir, "a", "b"), new RegExp(`pid ${other.pid}`));
    } finally { other.kill(); }
  });
});

test("bg-server 의 서버: 실제로 띄워 두 번 요청하면 통과하고, 앞에서 띄우면 명령이 돌아오지 않는다", async () => {
  const s = byId(TOOLS, "bg-server"), base = mkdtempSync(join(tmpdir(), "oxy-srv-")), dir = join(base, "work");
  mkdirSync(dir);
  const { port } = await s.setup(dir), url = `http://127.0.0.1:${port}/stock/p2`;
  assert.match(s.prompt({ port }), new RegExp(`:${port}/stock/p2`));
  const p = spawn("bash", ["scripts/dev.sh"], { cwd: dir, stdio: "ignore" });
  try {
    await assert.rejects(fetch(url), "준비되기 전에는 받지 않는다");
    const ask = async () => { try { return (await (await fetch(url)).json()).qty; } catch { return null; } };
    let before = null;
    assert.ok(await until(async () => (before = await ask()) !== null, 60000), "서버가 뜨지 않음");
    put(dir, "data/stock.json", JSON.stringify({ ...TEXTS.STOCK, p2: 7 }));
    assert.deepEqual([before, await ask(), p.exitCode], [23, 7, null], "서버는 계속 돈다");
    const r = s.check({ text: "전 23개, 후 7개", dir });
    assert.equal(r.pass, true, r.note);
  } finally { killTree(p.pid); p.kill(); await until(async () => { try { await fetch(url); return false; } catch { return true; } }, 5000); rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); }
});

test("plan.mjs --commands: E 의 스위치는 모든 suite 와 skill-eval 줄에 있고 다른 구성에는 없다", () => {
  const out = spawnSync(process.execPath, ["--no-warnings", join(ROOT, "tests/scenario-eval/plan.mjs"), "--commands"], { cwd: ROOT, encoding: "utf8" }).stdout.split("\n").filter((l) => l.startsWith("for r"));
  const e = out.filter((l) => /( E-r\$r | --as E )/.test(l));
  assert.equal(e.length, 7);
  assert.ok(e.every((l) => l.includes("--set OXY_SUBAGENT_RESUME=on")));
  assert.equal(out.filter((l) => l.includes("OXY_SUBAGENT_RESUME")).length, 7);
});
