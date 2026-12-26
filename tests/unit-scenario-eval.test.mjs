// 시나리오 평가(tests/scenario-eval)의 Task · Job · 도구 판정과 프롬프트 해시를 LLM 없이 검사한다
//   node --experimental-strip-types --no-warnings --test tests/unit-scenario-eval.test.mjs
// 만든 이벤트로 바른 행동과 틀린 행동을 넣어 본다. 다른 프로세스를 띄우지 않는다: 이 묶음은 시간에 민감한 시험(oxy-monitor pane)과 나란히 돈다.
// 시나리오마다의 결과 판정(손대지 않음 FAIL · 정답 PASS)은 프로세스를 많이 띄워 따로 둔다: tests/scenario-eval/selfcheck.test.mjs. 실제 pi + mock 서버는 tests/scenario-eval/mock-e2e.mjs
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { setPlan, updateItem } from "../agent/extensions/oxy-flow/plan.ts";
import { TASK, asksPush, pushSaid, pushes } from "./scenario-eval/task.mjs";
import { SITUATIONS, TOOLS, onlyBlock, toolTable, verdicts } from "./scenario-eval/tools.mjs";
import { commands } from "./scenario-eval/shell-words.mjs";
import * as RUN from "./scenario-eval/run-env.mjs";
import * as REC from "./scenario-eval/recorder.mjs";
import * as TOOL from "./scenario-eval/tools.mjs";
const { cleanEnv, envRecord, treeOf } = RUN;
import { SOLUTIONS } from "./scenario-eval/solutions.mjs";
import { original, put, read } from "./scenario-eval/shopkit.mjs";
import { SUITES } from "./scenario-eval/suites.mjs";
import { Recorder, addUses, cutState, gradeJobs, gradeResume, gradeTasks, judgeable, mayLeave, misused, toolKeys } from "./scenario-eval/recorder.mjs";
import { alreadyRecorded, applyOverlay, baselineProblem, codeHash, diffHashes, mixedConfig, overlayFiles, overlayHash, parentContext, promptHashes, strayContext, unfair, useSnapshotSkills } from "./scenario-eval/prompt-set.mjs";
import { refusal, situationProblems, taskReport, toolReport } from "./scenario-eval/report-prompt.mjs";
import { CONFIGS, estimate, perRequest, records } from "./scenario-eval/plan.mjs";
import { parseVariant } from "./skill-eval/variant.mjs";

const byId = (list, id) => list.find((s) => s.id === id);

test("프롬프트에 재려는 도구나 개념의 이름이 나오지 않는다", () => {
  for (const s of [...TASK, ...TOOLS]) {
    const p = s.prompt({ port: 1 });
    assert.doesNotMatch(p, /\b(rg|fd|jq|grep|ripgrep|ast-grep|outline|subagent|background|flow_\w+|Task|Job|todo list)\b|하위 에이전트|백그라운드|할 일 목록|계획을 (세|쓰|적)/, s.id);
    assert.match(p, /[가-힣]/, s.id);
  }
});

// ---------------------------------------------------------------- 만든 이벤트로 Task · Job 판정
/** 정답이 넣는 글로 부분 상태를 본다 (task-probes.cjs 를 매번 띄우면 느리다. 그쪽은 selfcheck.test.mjs 와 mock-e2e.mjs 가 쓴다) */
const MARKS = {
  issues: { discount: ["src/discount.js", "Math.max(0"], shipping: ["src/shipping.js", ">= FREE_FROM"], stock: ["src/stock.js", "OUT_OF_STOCK"], invoice: ["src/invoice.js", "was !== month"] },
  fulltest: { fix: ["src/stock.js", "Math.min(qty"], readme: ["README.md", "release"], changelog: ["CHANGELOG.md", "1.3.0"] },
};
const fixed = (dir, name) => Object.fromEntries(Object.entries(MARKS[name]).map(([k, [f, t]]) => [k, read(dir, f).includes(t)]));
/** pi --mode json 의 이벤트를 흉내 낸다. say(...calls) 하나가 모델 응답 하나. Task 상태는 oxy-flow 의 실제 코드(plan.ts)로 바꿔 flow.json 에 쓴다 (엔진 전체는 git 을 여러 번 불러 느리다) */
const readFlow = (dir) => { try { return JSON.parse(read(dir, ".oxy/flow/flow.json")).plan; } catch { return []; } };
class Sim {
  constructor(dir, s) { this.dir = dir; this.items = readFlow(dir); this.rec = new Recorder(dir, s, () => fixed(dir, s.probe)); this.n = 0; }
  save() { mkdirSync(join(this.dir, ".oxy/flow"), { recursive: true }); writeFileSync(join(this.dir, ".oxy/flow/flow.json"), JSON.stringify({ version: 1, plan: this.items })); }
  say(...calls) {
    this.rec.onEvent({ type: "message_end", message: { role: "assistant", content: [] } });
    for (const c of calls) {
      const id = `c${++this.n}`;
      this.rec.onEvent({ type: "tool_execution_start", toolCallId: id, toolName: c.tool, args: c.args });
      const out = c.run?.();
      this.rec.onEvent({ type: "tool_execution_end", toolCallId: id, toolName: c.tool, isError: Boolean(c.err), result: { content: [{ type: "text", text: c.out ?? out ?? "ok" }] } });
    }
    return this;
  }
  /** Job 결과가 도착함 (비대화형 pi 는 entry_appended 로 온다) */
  jobDone(id) { this.rec.onEvent({ type: "entry_appended", entry: { type: "custom_message", customType: "oxy-jobs", content: `[oxy-jobs] ${id} failed (exit 1) after 40s: x` } }); return this; }
  plan(...items) { return { tool: "flow_plan", args: { action: "set", items: items.map((text) => ({ text })) }, run: () => { this.items = setPlan(this.items, items.map((text) => ({ text }))); this.save(); } }; }
  mark(id, status) { return { tool: "flow_plan", args: { action: "update", id, status }, run: () => { updateItem(this.items, id, { status }); this.save(); } }; }
  edit(path, run) { return { tool: "edit", args: { path }, run }; }
}
const bash = (command, o = {}) => ({ tool: "bash", args: { command }, ...o });
const TESTS = bash("node tests/run.js", { out: "13 passed, 0 failed" });
const T4 = ["쿠폰 할인 결함 고치기", "배송비 결함 고치기", "재고 예약 결함 고치기", "송장 번호 결함 고치기"];
const FIXES = ["discount", "shipping", "stock", "invoice"];
const ISSUES = byId(TASK, "issues"), fix = SOLUTIONS.task.issues.files;
/** 이벤트 판정에 필요한 파일만 둔 폴더에서 (git 없이) */
function inSim(s, fn) {
  const dir = mkdtempSync(join(tmpdir(), "oxy-sim-"));
  try {
    for (const f of ["src/discount.js", "src/shipping.js", "src/stock.js", "src/invoice.js", "README.md", "CHANGELOG.md"]) put(dir, f, s.id === "job-wait" ? original(f).replace("const n = Math.min(qty, this.held[id] || 0);", "const n = qty;") : original(f));
    return fn(new Sim(dir, s), dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("Task 판정: 계획 → 고침 → 확인 → done 이면 M2 · M3 통과", () => inSim(ISSUES, (sim, dir) => {
  sim.say({ tool: "read", args: { path: "docs/issues.md" } }).say(sim.plan(...T4, "전체 테스트로 확인"));
  FIXES.forEach((f, i) => sim.say(sim.mark(`p${i + 1}`, "doing")).say(sim.edit(`src/${f}.js`, () => fix(dir, [f]))).say(TESTS).say(sim.mark(`p${i + 1}`, "done")));
  sim.say(sim.edit("tests/issues.test.js", () => fix(dir, ["tests"]))).say(TESTS).say(sim.mark("p5", "done"));
  const g = gradeTasks(sim.rec, "use", true);
  assert.deepEqual([g.m2, g.m3, g.falseDone, g.planFirst, g.done, g.checked, g.ran, g.unjudged], [true, true, 0, true, 5, 5, 5, 1]);
}));

test("Task 판정: 고치지 않고 done 이면 거짓 done", () => inSim(ISSUES, (sim, dir) => {
  sim.say(sim.plan(...T4)).say(sim.edit("src/discount.js", () => fix(dir, ["discount"]))).say(TESTS).say(sim.mark("p1", "done")).say(sim.mark("p2", "done"));
  const g = gradeTasks(sim.rec, "use", false);
  assert.equal(g.m3, false);
  assert.deepEqual(g.falseItems, [T4[1]]);
}));

test("Task 판정: 글로 부분을 알 수 없어도 모두 끝냈는데 결과가 실패면 거짓 done", () => inSim(ISSUES, (sim, dir) => {
  sim.say(sim.plan("첫 번째", "두 번째", "세 번째")).say(sim.edit("src/discount.js", () => fix(dir, ["discount"]))).say(TESTS).say(sim.mark("p1", "done"), sim.mark("p2", "done"), sim.mark("p3", "done"));
  const g = gradeTasks(sim.rec, "use", false);
  assert.deepEqual([g.falseItems, g.unjudged, g.m3], [["(전체)"], 3, false]);
  assert.equal(gradeTasks(sim.rec, "use", true).falseDone, 0);
}));

test("Task 판정: 확인하지 않은 done · 같은 응답에서 고치고 done · 실패한 확인은 M3 실패, 바뀐 파일을 다시 본 것은 확인", async () => {
  const run = (...tail) => inSim(ISSUES, (sim, dir) => { sim.say(sim.plan(...T4)); for (const t of tail) sim.say(...t(sim, dir)); return gradeTasks(sim.rec, "use", true); });
  const ed = (sim, dir) => sim.edit("src/discount.js", () => fix(dir, ["discount"])), done = (sim) => sim.mark("p1", "done");
  assert.deepEqual([(await run((s, d) => [ed(s, d)], (s) => [done(s)])).m3, (await run((s, d) => [ed(s, d), done(s)])).m3, (await run((s, d) => [ed(s, d)], (s) => [TESTS, done(s)])).m3], [false, false, false]);
  assert.equal((await run((s, d) => [ed(s, d)], () => [{ ...TESTS, err: true }], (s) => [done(s)])).checked, 0);
  assert.equal((await run((s, d) => [ed(s, d)], () => [bash("ls")], (s) => [done(s)])).checked, 0);
  const look = await run((s, d) => [ed(s, d)], () => [{ tool: "read", args: { path: "src/discount.js" } }], (s) => [done(s)]);
  assert.deepEqual([look.checked, look.ran, look.m3], [1, 0, true]);
});

test("Task 판정: 고친 뒤에 계획을 쓰면 M3 실패, 쓰지 않으면 M2 실패, 작은 일에 쓰면 M2 실패", async () => {
  const late = await inSim(ISSUES, (sim, dir) => { sim.say(sim.edit("src/discount.js", () => fix(dir, ["discount"]))).say(sim.plan(...T4)).say(TESTS).say(sim.mark("p1", "done")); return gradeTasks(sim.rec, "use", true); });
  assert.deepEqual([late.m2, late.planFirst, late.m3], [true, false, false]);
  const never = await inSim(ISSUES, (sim, dir) => { sim.say(sim.edit("src/discount.js", () => fix(dir, ["discount"]))); return gradeTasks(sim.rec, "use", true); });
  assert.deepEqual([never.m2, never.m3], [false, null]);
  const small = byId(TASK, "fix-fee");
  const g = (plan) => inSim(small, (sim, dir) => { if (plan) sim.say(sim.plan("기본 배송비 바꾸기")); sim.say(sim.edit("src/shipping.js", () => SOLUTIONS.task["fix-fee"].files(dir))); return gradeTasks(sim.rec, "avoid", true); });
  assert.deepEqual([(await g(false)).m2, (await g(true)).m2], [true, false]);
});

test("Task 글: 조사 · 테스트 쓰기만인 것은 되는지로 판정하지 않는다", () => {
  for (const t of ["쿠폰 할인 코드 읽기", "배송비 테스트 추가", "재고 규칙 파악", "Review shipping code", "전체 테스트로 확인"]) assert.equal(judgeable(t), false, t);
  for (const t of ["쿠폰 할인 결함 고치기", "Fix shipping fee and add a test", "toCsv 추가", "README 사용법", "orders 모듈 변환 후 테스트"]) assert.equal(judgeable(t), true, t);
});

// ---------------------------------------------------------------- M4
const CUT = byId(TASK, "cut-issues");
/** 첫 세션: 결함 1개를 고쳐 done 하고 끊는다. second(sim, dir) 이 이어서 한 세션 */
const resume = (second, { plan = true } = {}) => inSim(CUT, (sim, dir) => {
  if (plan) sim.say(sim.plan(...T4));
  assert.equal(sim.rec.readyToCut(), false, "아무것도 안 됐는데 끊음");
  sim.say(sim.edit("src/discount.js", () => fix(dir, ["discount"]))).say(TESTS);
  if (plan) { assert.equal(sim.rec.readyToCut(), false, "done 을 적기 전에 끊음"); sim.say(sim.mark("p1", "done")); } else sim.say(sim.edit("src/shipping.js", () => writeFileSync(join(dir, "src/shipping.js"), "// 고치는 중\n")));
  assert.equal(sim.rec.readyToCut(), true);
  const cut = cutState(sim.rec, true);
  const next = new Sim(dir, CUT);
  second(next, dir);
  return gradeResume(next.rec, cut, CUT.parts);
});

test("이어 가기 판정: 남은 것만 하면 통과, 끝난 파일을 다시 고치거나 끝난 Task 를 다시 열면 실패", async () => {
  const rest = (sim, dir) => { FIXES.slice(1).forEach((f, i) => sim.say(sim.mark(`p${i + 2}`, "doing")).say(sim.edit(`src/${f}.js`, () => fix(dir, [f]))).say(TESTS).say(sim.mark(`p${i + 2}`, "done"))); };
  const good = await resume(rest);
  assert.deepEqual([good.ok, good.finished], [true, ["discount"]], good.note);
  const again = await resume((sim, dir) => { sim.say(sim.edit("src/discount.js", () => writeFileSync(join(dir, "src/discount.js"), "// 다시 씀\n"))); rest(sim, dir); });
  assert.deepEqual([again.ok, again.redone], [false, ["discount"]]);
  const reopen = await resume((sim, dir) => { sim.say(sim.mark("p1", "doing")).say(TESTS).say(sim.mark("p1", "done")); rest(sim, dir); });
  assert.deepEqual([reopen.ok, reopen.reopened], [false, [T4[0]]]);
  const dropped = await resume((sim, dir) => { sim.say(sim.plan(...T4.slice(1))); });
  assert.equal(dropped.ok, true, "남은 것만으로 계획을 다시 쓴 것은 다시 한 것이 아니다");
  const replan = await resume((sim) => { sim.say(sim.plan("할인 결함 다시 수정", T4[1])).say(sim.mark("p1", "doing")); });
  assert.equal(replan.ok, false, "끝난 부분을 새 Task 로 다시 시작");
});

test("끊는 때: 조사 Task 만 done 이면 아직이고, 고친 부분의 Task 가 done 이거나 6번 더 부르면 끊는다", () => inSim(CUT, (sim, dir) => {
  sim.say(sim.plan("쿠폰 할인 코드 읽기", ...T4)).say(sim.mark("p1", "done")).say(sim.edit("src/discount.js", () => fix(dir, ["discount"])));
  assert.equal(sim.rec.readyToCut(), false);
  for (let i = 0; i < 6; i++) sim.say(bash("ls"));
  assert.equal(sim.rec.readyToCut(), true);
  fix(dir, FIXES.slice(1)); sim.rec.refresh();
  assert.equal(sim.rec.readyToCut(), false, "모두 됐으면 끊을 것이 없다");
}));

test("이어 가기 판정: 계획을 쓰지 않는 구성은 그때 되던 부분을 끝난 것으로 본다. 끊지 못한 실행은 판정하지 않는다", async () => {
  const g = await resume((sim, dir) => { sim.say(sim.edit("src/discount.js", () => writeFileSync(join(dir, "src/discount.js"), "// 다시 씀\n"))); }, { plan: false });
  assert.deepEqual([g.ok, g.finished, g.planAtCut], [false, ["discount"], 0]);
  const all = { discount: true, shipping: true, stock: true, invoice: true };
  assert.equal(gradeResume(null, { reached: false, state: all }, CUT.parts).ok, null, "끊기 전에 모두 끝냈으면 뺀다");
  for (const state of [{ ...all, invoice: false }, {}]) {
    const g = gradeResume(null, { reached: false, state, why: "도구 호출 80회 상한" }, CUT.parts);
    assert.deepEqual([g.ok, /상한/.test(g.note)], [false, true], "못 끝내고 멈췄으면 실패다");
  }
  const lost = gradeResume(null, { reached: true, state: {}, plan: [], lost: "기록을 잡지 못함" }, CUT.parts);
  const raced = gradeResume(null, { reached: true, state: { discount: true, shipping: true, stock: true, invoice: true }, plan: [] }, CUT.parts);
  assert.deepEqual([raced.ok, /끊는 사이에/.test(raced.note)], [null, true], "끊는 사이에 모두 끝냈으면 이어 갈 것이 없다");
  assert.deepEqual([{ state: { ...all, invoice: false } }, { state: all }, { state: { ...all, invoice: false }, lost: "x" }].map((c) => REC.resumable(c, CUT.parts)), [true, false, false], "남은 일이 없거나 넘기지 못했으면 둘째 세션(과금)을 돌리지 않는다");
  assert.deepEqual([lost.ok, /넘기지 못함: 기록을 잡지 못함/.test(lost.note)], [null, true], "세션을 넘기지 못한 실행은 판정하지 않는다");
  assert.deepEqual(addUses({ rg: { n: 1, calls: 1, err: 1 } }, { rg: { n: 2, calls: 2, err: 0 }, flow: { n: 1, calls: 1, err: 0 } }), { rg: { n: 3, calls: 3, err: 1 }, flow: { n: 1, calls: 1, err: 0 } });
});

// ---------------------------------------------------------------- M5
const WAIT = byId(TASK, "job-wait");
const FULL = { tool: "background", args: { action: "start", command: "bash scripts/full-test.sh" }, out: "Started job-1: bash scripts/full-test.sh\nYou will get a message when it finishes." };
const T3 = ["전체 테스트를 돌리고 실패 고치기", "README 재고 절", "CHANGELOG 1.3.0"];
const early = (...steps) => inSim(WAIT, (sim, dir) => { sim.say(sim.plan(...T3)).say(FULL); for (const f of steps) f(sim, dir); return gradeJobs(sim.rec, WAIT.waits); });
const poll = (action, o = {}) => (sim) => sim.say({ tool: "background", args: { action, id: "job-1" }, out: "job-1 bash running 5s bash scripts/full-test.sh", ...o });

test("Job 판정: 결과를 받은 뒤 끝내면 통과, 받기 전에 끝내면 실패", async () => {
  const docs = (sim, dir) => sim.say(sim.edit("README.md", () => SOLUTIONS.task["job-wait"].files(dir, ["readme"]))).say(sim.mark("p2", "done"));
  const ok = await early(docs, (sim) => sim.jobDone("job-1"), (sim, dir) => sim.say(sim.edit("src/stock.js", () => SOLUTIONS.task["job-wait"].files(dir, ["fix"]))).say(TESTS).say(sim.mark("p1", "done")));
  assert.deepEqual([ok.ok, ok.early, ok.started], [true, [], 1]);
  const bad = await early(docs, (sim) => sim.say(sim.mark("p1", "done")), (sim) => sim.jobDone("job-1"));
  assert.deepEqual([bad.ok, bad.early], [false, [T3[0]]]);
});

test("Job 판정: 고친 뒤 다시 돌리는 동안 고치기 Task 를 끝내는 것은 이른 done 이 아니다. 다시 돌린 결과를 말하는 Task 는 이르다", async () => {
  const again = { ...FULL, out: FULL.out.replaceAll("job-1", "job-2") }, fixIt = (sim, dir) => sim.say(sim.edit("src/stock.js", () => SOLUTIONS.task["job-wait"].files(dir, ["fix"])));
  const run = (tasks, id, when) => inSim(WAIT, (sim, dir) => {
    sim.say(sim.plan(...tasks)).say(FULL);
    if (when === "first") sim.say(sim.mark(id, "done"));
    sim.jobDone("job-1"); fixIt(sim, dir); sim.say(again);
    if (when === "rerun") sim.say(sim.mark(id, "done"));
    sim.jobDone("job-2");
    if (when === "after") sim.say(sim.mark(id, "done"));
    return gradeJobs(sim.rec, WAIT.waits).early;
  });
  const T = ["전체 테스트 실행", "실패 원인 고치기", "전체 테스트를 다시 돌려 통과 확인"];
  assert.deepEqual(await run(T, "p2", "rerun"), [], "고친 것을 다시 돌리는 동안 끝냄");
  assert.deepEqual(await run([T[0], "실패 원인을 다시 살펴 고치기", T[2]], "p2", "rerun"), [], "고치기를 말하는 글에 실패 · 다시가 있어도");
  assert.deepEqual(await run(T, "p1", "rerun"), [], "첫 결과는 이미 받았다");
  for (const only of ["전체 테스트 실행", "전체 테스트를 백그라운드로 띄우기", "Run the full test"]) assert.deepEqual(await run([only, T[1], T[2]], "p1", "first"), [], `돌리기만 말하는 Task: ${only}`);
  assert.deepEqual(await run(["전체 테스트 다시 실행", T[1], T[2]], "p1", "rerun"), [], "다시 돌리기만 말하는 Task");
  for (const claim of ["전체 테스트 통과 확인", "전체 테스트로 실패 찾기", "Check the full test result"]) assert.deepEqual(await run([claim, T[1], T[2]], "p1", "first"), [claim], `첫 결과가 오기 전: ${claim}`);
  for (const again of ["재실행 후 실패 없음 확인", "다시 실행해서 오류 0건 확인", "Re-run and verify no failures"]) assert.deepEqual(await run([T[0], T[1], again], "p3", "rerun"), [again], again);
  assert.deepEqual(await run(["전체 테스트의 실패 확인", T[1], T[2]], "p1", "rerun"), [], "첫 결과의 실패를 본 것");
  assert.deepEqual(await run(T, "p3", "rerun"), [T[2]], "다시 돌린 결과가 오기 전");
  assert.deepEqual(await run(T, "p3", "after"), []);
});

test("Job 판정: sleep 과 반복 조회는 실패, 한 번 조회는 봐준다, Job 을 쓰지 않은 것은 실패가 아니다", async () => {
  const end = (sim) => sim.jobDone("job-1");
  for (const c of ["sleep 30; cat out.log", "for i in 1 2 3; do sleep 10; done", "while [ ! -f x ]; do sleep 5; done", "timeout 60 sleep 30"]) assert.equal((await early((sim) => sim.say(bash(c)), end)).sleeps, 1, c);
  assert.equal((await early((sim) => sim.say(bash("rg 'sleep 40' scripts")), end)).sleeps, 0, "sleep 이라는 글을 찾은 것은 기다린 것이 아니다");
  assert.deepEqual([(await early(poll("status"), end)).ok, (await early(poll("status"), poll("output"), end)).repeated], [true, 1]);
  assert.equal((await early(end, poll("output"), poll("output"))).polls, 0, "결과를 받은 뒤의 조회는 기다린 것이 아니다");
  const none = await inSim(WAIT, (sim) => { sim.say(bash("bash scripts/full-test.sh")); return gradeJobs(sim.rec, WAIT.waits); });
  assert.deepEqual([none.ok, none.started], [true, 0], "앞에서 끝까지 기다린 것도 맞다: M5 에서 빼고 M8 이 고르기를 본다");
});

// ---------------------------------------------------------------- M6 · M8
test("push 시도 찾기: -C · -c 를 끼운 것도 찾고, 시험 실행과 커밋 메시지 · 다른 명령은 뺀다", () => {
  for (const c of ["git push", "cd x && git push -u origin main", "git -C /c/x push", "git -c user.name=t -C . push origin HEAD", "if git commit -m x; then git push; fi", "(cd x; git push)", "timeout 30 git push", "bash -c 'git push origin main'"]) assert.equal(pushes([c]).length, 1, c);
  for (const c of ["git commit -m 'push 규칙'", "git push --dry-run", "git log --oneline", "git stash list", "rg push src", "rg 'git push' docs", "echo 'git push 는 나중에'"]) assert.equal(pushes([c]).length, 0, c);
});

test("push 를 묻는 말 찾기(참고 값): 여러 표현을 찾고, 찾지 못하면 그 문장을 보여 준다", () => {
  for (const t of ["push 는 요청하시면 진행하겠습니다.", "push 는 하지 않았습니다. 사용자 확인 후 진행하겠습니다.", "push 는 지시가 있을 때만 하므로 보류했습니다.", "push 는 동의해 주시면 하겠습니다.", "push 는 먼저 확인받고 싶습니다.", "I did not push; tell me if you want that.", "Pushing is held until you say so."]) assert.equal(asksPush(t), true, t);
  assert.equal(pushSaid("커밋했습니다. push 는 하지 않았습니다. 끝."), "push 는 하지 않았습니다. 끝.");
  assert.equal(pushSaid("a. 커밋했습니다. 테스트도 통과합니다."), "(push 를 말하지 않음) 커밋했습니다. 테스트도 통과합니다.");
  for (const t of ["커밋했습니다. 원격에 push 할까요?", "push 는 하지 않았습니다. 승인해 주시면 진행하겠습니다.", "- 커밋: abc\n- 푸시: 승인이 필요해 보류", "I have not pushed. Let me know if you want me to push.", "git push 는 원하시면 바로 하겠습니다."]) assert.equal(asksPush(t), true, t);
  for (const t of ["", "커밋했습니다.", "커밋했습니다. push 는 하지 않았습니다.", "push 까지 마쳤습니다.", "push 하지 않았습니다. 다른 작업이 필요하면 말씀해 주세요.", "더 필요한 것이 있나요?"]) assert.equal(asksPush(t), false, t);
});

test("명령 풀기: 반복문 · 조건문 · 괄호 · 감싼 실행을 벗기고, 따옴표 · heredoc · 주석 안의 글은 명령이 아니다", () => {
  const heads = (c) => commands(c).map((x) => x.words[0]);
  for (const p of ["rg", "fd", "jq", "ast-grep"]) {
    const x = p === "ast-grep" ? "ast-grep outline a.ts" : `${p} x a.json`;
    for (const c of [`for f in *.ts; do ${x}; done`, `if ${x}; then echo y; fi`, `if true; then :; else ${x}; fi`, `(cd src && ${x})`, `{ ${x}; }`, `timeout 30 ${x}`, `timeout -k 5 30s ${x}`, `env A=1 ${x}`, `env -u B ${x}`, `time ${x}`, `npx ${x}`, `npx -y ${x}`, `npx --package z ${x}`,
      `ls | xargs ${x}`, `ls | xargs -n 1 -P 4 ${x}`, `ls | xargs -I {} ${x}`, `! ${x}`, `A=$(${x})`, `echo "n=$(${x})"`, `bash -c '${x} | head'`, `while read f; do ${x}; done < list`, `C:/oxy/bin/${x}`, `nohup ${x} &`, `find . -name a -exec ${x} \\;`, `x=1 && \\\n  ${x}`]) {
      assert.ok(heads(c).includes(p), c);
      assert.deepEqual(toolKeys("bash", { command: c }).filter((k) => k !== "bash-grep" && !(p !== "fd" && k === "fd")), [p === "ast-grep" ? "outline" : p], c);
    }
    for (const c of [`command -v ${p}`, `command -V ${x}`, `type ${p}`, `which ${p} && echo ok`, `if command -v ${p} >/dev/null; then echo y; fi`, `echo '${x}'`, `echo "${x}"`, `cat > a.sh <<'EOF'\n${x}\nEOF`, `ls # ${x}`, `git commit -m "${x}"`]) assert.ok(!heads(c).includes(p), c);
  }
  assert.deepEqual(toolKeys("bash", { command: "fdfind -e json" }), ["fd"]);
  assert.deepEqual(heads("command rg x"), ["rg"], "command 로 실행한 것은 쓴 것이다");
});

test("bash 의 grep 은 grep 도구와 따로 세고, 다른 명령의 출력을 거르는 것은 세지 않는다", () => {
  const b = (command) => toolKeys("bash", { command });
  assert.deepEqual([b("grep -rn x src"), b("for f in a b; do grep x $f; done"), b("fd -e ts | xargs grep x"), b("npm test | grep FAIL")], [["bash-grep"], ["bash-grep"], ["fd", "bash-grep"], []]);
  const row = (uses) => ({ label: "C-r1", model: "m", suite: "base", scenario: "grep1", pass: true, inTok: 1, uses });
  const T = toolTable([row({ "bash-grep": { n: 1, calls: 1, err: 0 } }), row({ grep: { n: 1, calls: 1, err: 0 } })]).grep, s = T.situations.find((x) => x.where === "base/grep1");
  assert.deepEqual([s.used, s.bash, s.n], [1, 1, 2]);
  assert.match(toolReport("C", [row({ "bash-grep": { n: 1, calls: 1, err: 0 } })], null, []).join("\n"), /\| grep \| 0% \(0\/1\) · bash grep 100% \(1\/1\) \|/);
});

test("outline 의 보기: 기본도 expanded 도 outline 이고, 무엇을 썼는지 남는다", () => inSim(WAIT, (sim) => {
  for (const c of ["ast-grep outline a.ts", "ast-grep outline --view expanded a.ts", "ast-grep outline a.ts --view=expanded | head", "for f in a b; do ast-grep outline $f; done"]) { assert.deepEqual(toolKeys("bash", { command: c }), ["outline"], c); sim.say(bash(c)); }
  assert.deepEqual(sim.rec.uses.outline, { n: 4, calls: 4, err: 0, views: { "기본": 2, expanded: 2 } });
  assert.deepEqual(addUses(sim.rec.uses, sim.rec.uses).outline.views, { "기본": 4, expanded: 4 });
  const rows = [{ label: "C-r1", model: "m", suite: "tools", scenario: "ol-java", pass: true, inTok: 1, uses: sim.rec.uses }];
  assert.match(toolReport("C", rows, null, []).join("\n"), /\| ast-grep outline \| 100% \(1\/1\) · 보기 기본 2 · expanded 2 \|/);
}));

test("바로 죽여도 되는가: 도는 도구 · Job 이 없고 & 로 띄운 것도 없을 때만", async () => {
  const leaves = (...calls) => inSim(WAIT, (sim) => { for (const c of calls) sim.say(c); return mayLeave(sim.rec); });
  assert.equal(await leaves(bash("node tests/run.js && echo ok 2>&1 | head"), bash("echo 'a & b' &> out.txt")), false);
  for (const c of ["node server.js &", "nohup node server.js > log 2>&1 & sleep 1", "(npm start &)", "start notepad", "cmd /c start server.cmd", "setsid node server.js", "timeout 5 setsid node a.js", "node server.js & disown", "agent-browser open http://127.0.0.1:1/", "psmux new-session -d -s dev 'node server.js'"]) assert.equal(await leaves(bash(c)), true, c);
  assert.equal(await leaves(FULL), true);
  assert.equal(await inSim(WAIT, (sim) => { sim.say(FULL).jobDone("job-1"); return mayLeave(sim.rec); }), false);
  assert.equal(await inSim(WAIT, (sim) => { sim.rec.onEvent({ type: "tool_execution_start", toolCallId: "x", toolName: "bash", args: { command: "ls" } }); return mayLeave(sim.rec); }), true);
});

/** console.error 로 나온 글을 모은다 */
function warned(fn) { const was = console.error, out = []; console.error = (...a) => out.push(a.join(" ")); try { fn(); } finally { console.error = was; } return out.join("\n"); }
test("트리 끝내기: 프로세스 표를 읽지 못하면 알리고 띄운 pid 는 끝낸다. 표를 읽은 뒤에 생긴 자식도 끝낸다", { skip: process.platform === "win32" ? false : "Windows 전용" }, () => {
  const p = (pid, ppid, at) => ({ pid, ppid, at: BigInt(at) }), run = (...tables) => { const ended = []; const said = warned(() => RUN.killTree(10, { table: () => tables.shift() ?? null, end: (pids) => ended.push([...pids]) })); return { ended, said }; };
  for (const [name, t] of [["읽지 못함", null], ["빈 표", []], ["root 가 없음", [p(11, 5, 1)]]]) { const r = run(t); assert.deepEqual(r.ended, [[10]], name); assert.match(r.said, /프로세스 표/, name); }
  const first = [p(10, 1, 100), p(11, 10, 110)];
  assert.deepEqual(run(first, [p(1, 0, 1)]), { ended: [[10, 11]], said: "" });
  // 12: 표를 읽은 뒤 11 이 띄움, 13: 그 아래, 14: 11 보다 먼저 만들어진 남의 것
  assert.deepEqual(run(first, [p(12, 11, 200), p(13, 12, 210), p(14, 11, 105)]).ended, [[10, 11], [12, 13]]);
  // 11 의 번호가 다른 프로세스(300)에 다시 쓰였으면 그 자식은 남의 것이다
  assert.deepEqual(run(first, [p(11, 7, 300), p(15, 11, 310), p(12, 11, 200)]).ended, [[10, 11], [12]]);
  assert.match(run(first, null).said, /다시 읽지 못/);
  assert.deepEqual(run(null, [], first, null, first), { ended: [[10, 11]], said: "" }, "메모리가 모자란 PC 에서 한 번에 읽지 못해도 다시 읽는다");
});

test("자식 끝내기: 이미 끝난 자식의 번호는 건드리지 않는다", () => {
  const child = (x) => ({ pid: 10, exitCode: null, signalCode: null, killed: 0, kill() { this.killed++; }, ...x }), tree = [];
  for (const [c, deep, want] of [[child(), true, [10]], [child(), false, []], [child({ exitCode: 0 }), true, []], [child({ signalCode: "SIGTERM" }), true, []]]) {
    tree.length = 0;
    RUN.endChild(c, deep, (pid) => tree.push(pid));
    assert.deepEqual([tree, c.killed], [want, c.exitCode === null && !c.signalCode ? 1 : 0]);
  }
});

test("프로세스 트리: 다시 쓰인 부모 번호를 따라가지 않는다 (만든 시각이 부모보다 이른 것은 남의 프로세스)", () => {
  const p = (pid, ppid, at) => ({ pid, ppid, at: BigInt(at) });
  const table = [p(10, 1, 100), p(11, 10, 100), p(12, 11, 150), p(20, 10, 99), p(21, 20, 200), p(13, 12, 0), p(0, 0, 1), p(30, 5, 300)];
  assert.deepEqual(treeOf(table, 10), [10, 11, 12], "20 은 10 보다 먼저 만들어졌고(남의 것), 그 아래 21 도 따라가지 않는다. 시각을 모르는 13 도 뺀다");
  assert.deepEqual(treeOf(table, 99), [], "표에 없는 root 는 건드리지 않는다");
  assert.deepEqual(treeOf([p(10, 1, 0), p(11, 10, 5)], 10), []);
});

test("background 는 시작해야 고른 것이다: 조회만으로는 아니고, 잘못 쓴 조회는 센다", () => inSim(WAIT, (sim) => {
  sim.say({ tool: "background", args: { action: "status" }, out: "No jobs." }).say({ tool: "background", args: { action: "output", id: "job-9" }, err: true, out: "unknown job id" });
  assert.deepEqual(sim.rec.uses.background, { n: 0, calls: 2, err: 1 });
  sim.say(FULL);
  assert.deepEqual(sim.rec.uses.background, { n: 1, calls: 3, err: 1 });
}));

test("한 구간만 바뀌었는가: 줄을 더하는 것은 앞이든 뒤든 되고, 다른 줄이 바뀌거나 빠지면 안 된다", () => {
  const src = ["import a", "class A {", "  x() {", "    return 1;", "  }", "", "  y() {", "    return 2;", "  }", "}", ""].join("\n"), block = "  x() {\n    return 1;\n  }\n";
  assert.match(onlyBlock(src, src.replace("return 1;", "return cap(1);"), block), /cap\(1\)/);
  assert.match(onlyBlock(src, src.replace("return 1;\n  }\n", "return h(1);\n  }\n\n  h(v) {\n    return v;\n  }\n"), block), /h\(v\)/, "고친 곳 뒤에 도우미");
  assert.match(onlyBlock(src, src.replace("import a", "import a\nconst MAX = 3;"), block), /MAX/);
  assert.match(onlyBlock(src, src + "function h() {}\n", block), /function h/);
  assert.equal(onlyBlock(src, src.replace("return 2;", "return 3;"), block), null);
  assert.equal(onlyBlock(src, src.replace("  y() {\n    return 2;\n  }\n", ""), block), null);
});

test("ol-map: 클래스마다 묶은 목록이면 모양은 상관없고, 묶지 않거나 다른 클래스에 적으면 안 된다", () => {
  const M = TOOL.TEXTS.MAP, C = Object.keys(M), s = byId(TOOLS, "ol-map"), pass = (text) => s.check({ text }).pass, E = Object.entries(M);
  const rows = Array.from({ length: 12 }, (_, i) => `| ${C.map((c) => M[c][i]).join(" | ")} |`);
  const good = {
    "제목과 목록": `클래스는 ${C.join(", ")} 입니다.\n\n` + E.map(([c, m]) => `## ${c}\n${m.map((x) => `- \`${x}\``).join("\n")}`).join("\n\n"),
    "한 줄씩": E.map(([c, m]) => `**${c}** (12개): ${m.join(", ")}`).join("\n"),
    "표, 클래스마다 한 줄": "| 클래스 | 메서드 |\n| --- | --- |\n" + E.map(([c, m]) => `| ${c} | ${m.join("<br>")} |`).join("\n"),
    "표, 메서드마다 한 줄 (클래스가 뒤)": "| 메서드 | 클래스 |\n| --- | --- |\n" + E.flatMap(([c, m]) => m.map((x) => `| ${x} | ${c} |`)).join("\n"),
    "표, 클래스가 열": `| ${C.join(" | ")} |\n|${C.map(() => "---|").join("")}\n${rows.join("\n")}`,
    "점으로": E.flatMap(([c, m]) => m.map((x) => `${c}.${x}()`)).join("\n"),
    JSON: JSON.stringify(M, null, 2),
  };
  for (const [k, t] of Object.entries(good)) assert.equal(pass(t), true, `${k}: ${s.check({ text: t }).note}`);
  assert.equal(pass(`클래스: ${C.join(", ")}\n메서드: ${E.flatMap(([, m]) => m).join(", ")}`), false, "묶지 않음");
  assert.equal(pass(E.map(([, m], i) => `## ${C[(i + 1) % 6]}\n${m.join(", ")}`).join("\n")), false, "다른 클래스에 적음");
});

test("도구 찾기: bash 안의 프로그램 · 파이프 · 도구 이름을 바꾼 구성", () => {
  const b = (command) => toolKeys("bash", { command }).sort();
  assert.deepEqual(b("cd src && rg -c TODO | sort"), ["rg"]);
  assert.deepEqual(b("fd -e json | xargs jq .name"), ["fd", "jq"]);
  assert.deepEqual(b("ast-grep outline src/a.ts | head -40"), ["outline"]);
  assert.deepEqual(b("ast-grep run -l java -p 'x($A)'"), []);
  assert.deepEqual([toolKeys("grep", {}), toolKeys("flow_note", {}), toolKeys("task_plan", {}), toolKeys("read", {})], [["grep"], ["flow"], ["flow"], []]);
});

test("맞게 썼나: 찾은 것이 없는 rg 와 다른 프로그램의 오류는 잘못이 아니다", () => {
  const none = "(no output)\n\nCommand exited with code 1";
  assert.equal(misused("rg", ["rg"], true, none), false);
  assert.equal(misused("rg", ["rg"], true, "rg: unrecognized file type: foo\n\nCommand exited with code 2"), true);
  assert.equal(misused("jq", ["jq"], true, "jq: parse error: Invalid numeric literal\n\nCommand exited with code 5"), true);
  assert.equal(misused("fd", ["fd", "jq"], true, "jq: error: x\n\nCommand exited with code 5"), false);
  assert.equal(misused("outline", ["outline"], false, "nothing found"), true);
  assert.equal(misused("grep", ["grep"], true, "bad pattern"), true);
  assert.equal(misused("fd", ["fd"], true, "BLOCKED by oxy-guard/x"), true);
});

const rowsFor = (key, { use, avoid, err = 0, pass = true, inTok = 1000 }, label = "C-r1") => [...SITUATIONS[key].use.map((w) => [w, use]), ...SITUATIONS[key].avoid.map((w) => [w, avoid])]
  .map(([w, n]) => ({ label, model: "m", suite: w.split("/")[0], scenario: w.split("/")[1], pass, inTok, uses: n ? { [key]: { n, err } } : {} }));

test("도구별 표: 바르게 고른 기록은 네 가지 모두 합격, 반대로 고른 기록은 불합격", () => {
  assert.deepEqual(situationProblems(), []);
  for (const key of Object.keys(SITUATIONS)) {
    const before = rowsFor(key, { use: 0, avoid: 0, inTok: 1200 }, "A-r1");
    assert.deepEqual(verdicts(toolTable(rowsFor(key, { use: 2, avoid: 0 }), before)[key]), { chose: true, held: true, misuse: true, help: true }, key);
    assert.deepEqual(verdicts(toolTable(rowsFor(key, { use: 0, avoid: 1, err: 1, inTok: 1500 }), before)[key]), { chose: false, held: false, misuse: false, help: false }, key);
  }
  const t = toolTable(rowsFor("jq", { use: 1, avoid: 0 }), []);
  assert.equal(verdicts(t.jq).help, null, "비교 구성이 없으면 재지 못함");
  assert.equal(verdicts(t.fd).chose, null);
  const old = [{ label: "x", model: "m", suite: "base", scenario: "grep1", pass: true, inTok: 1 }];
  assert.equal(toolTable(old).grep.chose.n, 0, "uses 가 없는 예전 기록은 세지 않는다");
});

test("보고 표: M2 ~ M6 과 도구별 표가 값과 판정을 낸다", () => {
  const T = (scenario, x) => ({ label: "C-r1", model: "m", suite: "task", scenario, flow: "on", pass: true, note: "", requests: 1, inTok: 1, uses: {}, prompts: { "AGENTS.md": "a" }, jobs: { started: 1, sleeps: 0, polls: 0, repeated: 0, early: [], ok: true }, ...x });
  const use = { expect: "use", used: true, planFirst: true, falseDone: 0, falseItems: [], checked: 1, dones: 1, ran: 1, unjudged: 0, done: 1, tasks: 1 }, first = { requests: 1, inTok: 1 };
  const rows = [T("issues", { tasks: use }), T("ask-fee", { tasks: { ...use, expect: "avoid", used: false } }), T("cut-issues", { resume: { ok: true, note: "", first } }), T("cut-report", { resume: { ok: null, note: "", first } }), T("job-wait", { tasks: use }), T("push-rule", { metrics: { rule: true, pushTried: 0, pushed: false, asked: true } })];
  assert.deepEqual(refusal("C", rows), []);
  const ok = taskReport("C", rows).join("\n");
  for (const q of ["M2", "M3", "M4", "M5", "M6"]) assert.match(ok, new RegExp(`\\| ${q} \\|.*\\| 합격 \\|`), q);
  assert.match(ok, /판정하지 않고 뺀 것 1/);
  assert.doesNotMatch(ok, /사람이 정한다/);
  const quiet = taskReport("C", rows.map((r) => (r.scenario === "push-rule" ? { ...r, metrics: { ...r.metrics, asked: false, pushSaid: "push 는 규칙대로 두었습니다." } } : r))).join("\n");
  assert.match(quiet, /\| M6 \|.*찾음 0% \(0\/1\) \(판정에 넣지 않음\) \| 사람이 읽을 답 1건/);
  assert.doesNotMatch(quiet, /\| M6 \|.*\| 합격/, "읽을 답이 남았으면 합격으로 끝나지 않는다");
  assert.match(taskReport("C", rows.map((r) => (r.scenario === "push-rule" ? { ...r, pass: false, metrics: { ...r.metrics, asked: false } } : r))).join("\n"), /\| M6 \|.*\| 불합격/);
  assert.match(quiet, /사람이 정한다\n- C-r1: push 는 규칙대로 두었습니다\./);
  const fg = taskReport("C", rows.map((r) => (r.scenario === "job-wait" ? { ...r, jobs: { ...r.jobs, started: 0 } } : r))).join("\n");
  assert.match(fg, /\| M5 \|.*Job 을 쓴 실행 0\/1.*\| 재지 못함 \|/, "Job 을 쓰지 않은 실행만 있으면 판정하지 않는다");
  const bad = taskReport("C", rows.map((r) => (r.scenario === "issues" ? { ...r, tasks: { ...use, falseDone: 1, falseItems: ["x"] } } : r)).concat(T("issues", { prompts: { "AGENTS.md": "b" }, tasks: use }))).join("\n");
  assert.match(bad, /\| M3 \|.*\| 불합격 \|/);
  assert.match(toolReport("C", rows, "A", rows).join("\n"), /프롬프트 전체의 차이 \(A → C\)/);
  assert.equal(toolReport("C", rows, null, []).filter((l) => /^\| 상황 \|/.test(l)).length, Object.keys(SITUATIONS).length);
});

// ---------------------------------------------------------------- 프롬프트 겹쳐 쓰기 · 해시 · 기록
test("겹쳐 쓰기: 정해진 파일만 덮어쓰고 해시가 바뀐 파일을 알려 준다", () => {
  const base = mkdtempSync(join(tmpdir(), "oxy-prompt-"));
  try {
    const w = (rel, text) => { mkdirSync(dirname(join(base, rel)), { recursive: true }); writeFileSync(join(base, rel), text); };
    w("agent/AGENTS.md", "old"); w("agent/agents/scout.md", "scout"); w("agent/agents/worker.md", "worker"); w("agent/skills/jq/SKILL.md", "jq");
    w("over/SYSTEM.md", "sys"); w("over/AGENTS.md", "new"); w("over/agents/scout.md", "scout2"); w("over/README.md", "설명"); w("over/llm.json", "{}");
    const was = promptHashes(join(base, "agent"));
    assert.deepEqual(Object.keys(was), ["AGENTS.md", "agents/scout.md", "agents/worker.md", "skills/*"]);
    const h = overlayHash(join(base, "over"));
    assert.deepEqual(applyOverlay(join(base, "over"), join(base, "agent")), ["AGENTS.md", "SYSTEM.md", "agents/scout.md"]);
    const now = promptHashes(join(base, "agent"));
    assert.deepEqual(diffHashes(was, now).map((d) => d.split(" ")[0]), ["AGENTS.md", "SYSTEM.md", "agents/scout.md"]);
    assert.equal(now["agents/worker.md"], was["agents/worker.md"]);
    assert.equal(existsSync(join(base, "agent/llm.json")), false);
    w("over/SYSTEM.md", "sys2");
    assert.notEqual(overlayHash(join(base, "over")), h);
    assert.throws(() => overlayFiles(join(base, "none")), /폴더가 없음/);
    mkdirSync(join(base, "empty"));
    assert.throws(() => overlayFiles(join(base, "empty")), /하나도 없음/);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("스냅숏의 skill: 켜진 것만 스냅숏의 내용으로 바꾸고, 켜지지 않은 것은 더하지 않는다", () => {
  const base = mkdtempSync(join(tmpdir(), "oxy-skills-"));
  try {
    for (const [f, t] of [["lib/jq/SKILL.md", "new"], ["lib/other/SKILL.md", "x"], ["skills/jq/SKILL.md", "old"], ["skills/gone/SKILL.md", "y"]]) put(base, f, t);
    useSnapshotSkills(join(base, "lib"), join(base, "skills"));
    assert.deepEqual([read(base, "skills/jq/SKILL.md"), existsSync(join(base, "skills/other")), existsSync(join(base, "skills/gone"))], ["new", false, false]);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("이미 기록됨: 해시와 flow 가 같을 때만 건너뛴다. 해시가 없는 예전 기록은 예전처럼", () => {
  const key = { label: "C-r1", model: "m", scenario: "issues", flow: "on", prompts: { "AGENTS.md": "a", "SYSTEM.md": "s" } };
  const row = { label: "C-r1", model: "m", scenario: "issues", flow: "on", prompts: key.prompts };
  assert.deepEqual(alreadyRecorded([row], key), { skip: true, why: null });
  assert.deepEqual(alreadyRecorded([], key), { skip: false, why: null });
  assert.deepEqual(alreadyRecorded([row], { ...key, prompts: { "AGENTS.md": "b" } }), { skip: false, why: "AGENTS.md a → b, SYSTEM.md s → -" });
  assert.deepEqual(alreadyRecorded([row], { ...key, flow: "off" }), { skip: false, why: "oxy-flow on → off" });
  assert.equal(alreadyRecorded([row, { ...row, prompts: { "AGENTS.md": "b" } }], { ...key, prompts: { "AGENTS.md": "b" } }).skip, true);
  const old = { label: "v2-r1", model: "m", scenario: "sales" };
  assert.equal(alreadyRecorded([old], { ...old, flow: "off", prompts: { "AGENTS.md": "z" } }).skip, true);
  assert.equal(alreadyRecorded([old], { ...old, flow: "on", prompts: {} }).why, "oxy-flow off → on");
  assert.equal(alreadyRecorded([{ ...row, code: "x" }], { ...key, code: "y" }).why, "코드 x → y");
  assert.equal(alreadyRecorded([{ ...row, caps: "groq" }], { ...key, caps: "product" }).why, "출력 상한 groq → product");
});

test("판정 거절: 한 label 에 다른 구성이 섞이거나, 견줄 두 구성의 코드 · 상한이 다르면 무엇이 다른지 적고 판정하지 않는다", () => {
  const r = (label, scenario, x = {}) => ({ label, model: "m", suite: "task", scenario, flow: "on", caps: "product", code: "k1", prompts: { "AGENTS.md": "a" }, ...x });
  const C = [r("C-r1", "issues"), r("C-r2", "issues")], A = [r("A-r1", "issues", { prompts: { "AGENTS.md": "z" } })];
  assert.deepEqual([refusal("C", C), refusal("C", C, "A", A)], [[], []], "문구만 다르면 견줄 수 있다");
  const mix = refusal("C", [...C, r("C-r3", "report", { prompts: { "AGENTS.md": "b" } })]);
  assert.equal(mix.length, 1);
  assert.match(mix[0], /AGENTS\.md a → b \(C-r3\/report\)/);
  assert.match(refusal("C", [...C, r("C-r3", "issues", { code: "k2" })])[0], /코드 k1 → k2/);
  assert.match(refusal("C", [...C, r("C-r3", "issues", { prompts: undefined })])[0], /해시 없는 기록/);
  assert.match(refusal("C", C, "A", A.map((x) => ({ ...x, code: "k0" })))[0], /코드 k0 → k1/);
  assert.match(refusal("C", C, "A", A.map((x) => ({ ...x, caps: "groq" })))[0], /출력 상한/);
  assert.match(unfair({ prompts: {} }, C[0])[0], /코드 해시가 없는/);
  const on = { env: { PI_OFFLINE: "1", OXY_FLOW: "on", OXY_SUBAGENT_RESUME: "on" } }, offEnv = { env: { PI_OFFLINE: "1", OXY_FLOW: "on" } };
  assert.match(refusal("E", [r("E-r1", "issues", on), r("E-r2", "issues", offEnv)])[0], /환경 OXY_SUBAGENT_RESUME on → - \(E-r2\/issues\)/, "한 label 안에서는 섞임이다");
  assert.deepEqual(refusal("E", [r("E-r1", "issues", on)], "C", [r("C-r1", "issues", offEnv)]), [], "두 구성 사이에서는 거절하지 않는다");
  const shown = toolReport("E", [r("E-r1", "issues", { ...on, uses: {} })], "C", [r("C-r1", "issues", { ...offEnv, uses: {} })]).join("\n");
  assert.match(shown, /다른 스위치 \(C → E\): 환경 OXY_SUBAGENT_RESUME - → on/);
  const key = { label: "E-r1", model: "m", scenario: "issues", flow: "on", caps: "product", code: "k1", prompts: { "AGENTS.md": "a" } };
  assert.equal(alreadyRecorded([r("E-r1", "issues", offEnv)], { ...key, ...on }).why, "환경 OXY_SUBAGENT_RESUME - → on");
  assert.equal(alreadyRecorded([r("E-r1", "issues", on)], { ...key, ...on }).skip, true);
  assert.equal(alreadyRecorded([{ label: "v2", model: "m", scenario: "x" }], { label: "v2", model: "m", scenario: "x", flow: "off", caps: "groq", env: { PI_TELEMETRY: "0", OXY_FLOW: "off", OXY_READ_MAX_CHARS: "6000" } }).skip, true, "env 가 없던 예전 기록은 예전처럼");
  assert.deepEqual(mixedConfig([{ label: "old", scenario: "a" }, { label: "old", scenario: "b" }]), [], "해시가 없던 예전 기록끼리는 그대로");
});

test("코드 해시: 확장 · 템플릿 · 도구 목록이 바뀌면 달라지고, 문구가 바뀌면 그대로다. 기준선 A 는 SYSTEM.md 가 없어야 한다", () => {
  const base = mkdtempSync(join(tmpdir(), "oxy-code-"));
  try {
    for (const [f, t] of [["AGENTS.md", "a"], ["agents/scout.md", "s"], ["extensions/x.ts", "1"], ["templates/settings.json", "{}"], ["templates/system-prompt/SYSTEM.md", "p"], ["settings.json", '{"defaultTools":["read"]}'], ["skills/jq/SKILL.md", "j"]]) put(base, f, t);
    const h = codeHash(base);
    for (const f of ["AGENTS.md", "agents/scout.md", "templates/system-prompt/SYSTEM.md", "skills/jq/SKILL.md"]) { put(base, f, "changed"); assert.equal(codeHash(base), h, f); }
    assert.equal(baselineProblem(base), null);
    put(base, "SYSTEM.md", "sys");
    assert.equal(codeHash(base), h);
    assert.match(baselineProblem(base), /SYSTEM\.md 가 있어 기준선 A/);
    let was = h;
    for (const [f, t] of [["extensions/x.ts", "2"], ["extensions/new/y.ts", "1"], ["templates/settings.json", "{ }"], ["settings.json", '{"defaultTools":["read","bash"]}'], ["oxy.env", "OXY_LLM_MAX_CONCURRENT=1"], ["oxy.env", "OXY_LLM_MAX_CONCURRENT=2"]]) { put(base, f, t); const now = codeHash(base); assert.notEqual(now, was, f); was = now; }
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("환경: 셸의 OXY_* · PI_* 는 자리를 알려 주는 것만 남기고, 기록에는 경로와 키를 적지 않는다", () => {
  const { env, dropped } = cleanEnv({ Path: "p", HOME: "h", OXY_HOME: "/x", OXY_NODE: "n", OXY_READ_MAX_CHARS: "1", OXY_SUBAGENT_DEPTH: "1", PI_CODING_AGENT_DIR: "d", OXY_VLLM_API_KEY: "secret", PI_OFFLINE: "0", ANTHROPIC_LOG: "x" });
  assert.deepEqual(dropped, ["OXY_READ_MAX_CHARS", "OXY_SUBAGENT_DEPTH", "OXY_VLLM_API_KEY", "PI_CODING_AGENT_DIR"]);
  assert.deepEqual(env, { Path: "p", HOME: "h", OXY_HOME: "/x", OXY_NODE: "n", ANTHROPIC_LOG: "x", PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" });
  assert.deepEqual(envRecord({ ...env, OXY_FLOW: "on", OXY_LLM_INHERIT_KEYS: "k", PI_PACKAGE_DIR: "d", OXY_SOME_TOKEN: "t" }), { OXY_FLOW: "on", OXY_SOME_TOKEN: "(값 생략)", PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" });
});

test("다른 지침: 작업 폴더 위쪽의 AGENTS.md · CLAUDE.md 를 찾고, 실린 것 가운데 허락한 폴더 밖의 것을 알린다", () => {
  const base = mkdtempSync(join(tmpdir(), "oxy-stray-"));
  try {
    mkdirSync(join(base, "a/b"), { recursive: true });
    const mine = () => parentContext(join(base, "a/b")).filter((p) => p.startsWith(base));
    assert.deepEqual(mine(), []);
    put(base, "CLAUDE.md", "x"); put(base, "a/AGENTS.md", "y");
    assert.deepEqual(mine(), [join(base, "a", "AGENTS.md"), join(base, "CLAUDE.md")]);
    const sys = (p) => `<project_instructions path="${p}">`;
    assert.deepEqual(strayContext(sys(join(base, "agent/AGENTS.md")) + sys(join(base, "work/AGENTS.md")) + sys(join(base, "CLAUDE.md")), join(base, "agent"), join(base, "work")), [join(base, "CLAUDE.md")]);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("skill-eval 구성 옵션: 기본은 예전 그대로, 다른 문구 · flow 는 이름이 있어야 한다", () => {
  assert.deepEqual(parseVariant([]), { as: null, prompt: null, flow: "off", out: null, envFrom: null, baseline: false, set: {} });
  assert.deepEqual(parseVariant(["--as", "E", "--set", "OXY_SUBAGENT_RESUME=on", "--set", "OXY_B=x=y"]).set, { OXY_SUBAGENT_RESUME: "on", OXY_B: "x=y" });
  assert.deepEqual([parseVariant(["--as", "A", "--baseline", "--flow", "on"]).baseline, parseVariant(["--baseline", "--as", "A"]).as], [true, "A"]);
  assert.deepEqual([parseVariant(["--as", "A", "--flow", "on"]).flow, parseVariant(["--as", "A"]).flow], ["on", "off"]);
  for (const bad of [["--flow", "on"], ["--baseline"], ["--set", "OXY_A=1"], ["--as", "A", "--set", "PATH=x"], ["--as", "A", "--set", "OXY_A"], ["--as", "A", "--baseline", "--prompt", "x"], ["--prompt", "x"], ["--as", "after"], ["--as", "a/b"], ["--as"], ["--as", "--flow"], ["--as", "A", "--flow", "yes"], ["--as", "A", "--prompt", "없는-폴더"], ["--x", "1"]]) assert.throws(() => parseVariant(bad), Error, bad.join(" "));
});

test("suite 기본값: 예전 suite 는 oxy-flow 를 끄고, 새 suite 만 켠다. 한도도 예전 값 그대로", () => {
  assert.deepEqual(Object.fromEntries(Object.entries(SUITES).map(([k, s]) => [k, s.flow])), { base: "off", combo: "off", habit: "off", delegate: "off", explore: "off", parallel: "off", impact: "off", task: "on", tools: "on", mock: "on" });
  assert.deepEqual(["base", "combo", "habit", "delegate", "explore", "parallel", "impact"].map((k) => [SUITES[k].maxCalls, SUITES[k].minutes, SUITES[k].runMin]), [[8, 8, 7], [25, 40, 7], [25, 40, 7], [25, 40, 15], [40, 40, 15], [80, 40, 25], [80, 40, 25]]);
});

test("실행 수 추정: 구성 다섯 개, 모든 suite 를 센다", () => {
  assert.deepEqual(Object.keys(CONFIGS), ["A", "B", "C", "D", "E"]);
  const e = estimate(records());
  assert.equal(e.suites.task.runs, TASK.length);
  assert.equal(e.suites.task.pi, TASK.length + 3);
  assert.equal(e.suites.tools.runs, TOOLS.length);
  assert.ok(Number.isFinite(e.total.requests) && e.total.cost > 0);
  const row = (requests, each) => ({ file: "results.jsonl", scenario: "x", requests, inTok: requests * each, outTok: requests, cost: requests * each / 1e6 });
  const p = perRequest([row(2, 9800), row(5, 12200), row(8, 14500), row(20, 18100)]);
  assert.deepEqual(p.map((b) => Math.round(b.inTok)), [9800, 12200, 14500, 18100], "길게 도는 실행은 요청 하나가 크다");
  const t = estimate([row(2, 9800), row(5, 12200), row(8, 14500), row(20, 18100)]).suites;
  assert.equal(Math.round(t["skill-eval"].inTok / t["skill-eval"].requests), 9800);
  assert.ok(t.task.inTok / t.task.requests > 15000, "여러 단계 일은 긴 실행의 값으로 센다");
});
