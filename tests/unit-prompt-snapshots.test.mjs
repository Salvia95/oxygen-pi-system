// 프롬프트 스냅숏 엔진 (installer/prompt-snapshots.mjs, docs/system-prompt-spec.md §3 프롬프트 스냅숏 · 인터넷 설정)
//   node --test tests/unit-prompt-snapshots.test.mjs
// 임시 폴더의 가짜 번들 · 설치 폴더에서만 돌린다. 저장소의 agent/ 나 실제 설치본은 건드리지 않는다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parseEnv } from "../scripts/render-config.mjs";
import {
  KEEP, NETWORK_LINES, applyNetwork, applyNetworkLine, canon, classify, commit, diffSnapshot, hashOf, hold, list, normNetwork, prepare,
  readState, recordInPlace, release, restore,
} from "../installer/prompt-snapshots.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(REPO, "installer", "prompt-snapshots.mjs");

let n = 0;
const at = () => new Date(Date.UTC(2026, 11, 22, 3, 0, ++n));   // 호출마다 1초씩 늘어 스냅숏 이름이 겹치지 않는다
function sandbox(fn) {
  const box = mkdtempSync(join(tmpdir(), "oxy-prompt-"));
  const done = () => rmSync(box, { recursive: true, force: true });
  let r;
  try { r = fn(box); } catch (e) { done(); throw e; }
  return r instanceof Promise ? r.finally(done) : (done(), r);
}
const put = (p, text) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); return p; };
const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);
/** 번들 폴더: files = { "AGENTS.md": "...", "agents/scout.md": "..." } */
function makeBundle(box, name, files) {
  const root = join(box, name);
  for (const [rel, t] of Object.entries(files)) put(join(root, "agent", rel), t);
  return root;
}
const V1 = { "AGENTS.md": "# Env\n- a\n", "agents/scout.md": "scout v1\n", "agents/worker.md": "worker v1\n" };
const V2 = { "AGENTS.md": "# Env\n- a\n- b\n", "agents/scout.md": "scout v2\n", "agents/worker.md": "worker v2\n" };
/** 업데이트 한 번: 스냅숏 → (복사) → 놓기 */
function update(bundle, install, version = "x") {
  const job = prepare({ bundleRoot: bundle, installRoot: install, now: at(), toVersion: version });
  return { job, result: commit(job) };
}
const agentOf = (install) => join(install, "agent");
const snaps = (install) => list(agentOf(install));

test("네트워크 줄: 배포한 두 문구(지금 AGENTS.md · 새 틀)를 설정에 맞추고, 고친 줄은 그대로 둔다", () => {
  assert.deepEqual(["open", " OPEN ", "Open"].map(normNetwork), ["open", "open", "open"]);
  assert.deepEqual(["closed", "", undefined, "yes", "1", "opne", "true"].map(normNetwork), Array(7).fill("closed"));
  for (const style of ["current", "template"]) {
    const { closed, open } = NETWORK_LINES[style];
    const doc = (l) => `# T\n\n${l}\n- other\n`;
    assert.deepEqual(applyNetworkLine(doc(closed), "open"), { text: doc(open), status: "applied" });
    assert.deepEqual(applyNetworkLine(doc(open), "closed"), { text: doc(closed), status: "applied" });
    assert.equal(applyNetworkLine(doc(closed), undefined).status, "same");
    assert.equal(applyNetworkLine(doc(open), "open").status, "same");
    // CRLF 파일은 줄 끝을 유지한다
    assert.equal(applyNetworkLine(doc(closed).replace(/\n/g, "\r\n"), "open").text, doc(open).replace(/\n/g, "\r\n"));
  }
  // 한 글자라도 고쳤으면 그대로 두고 알린다. 줄이 아예 없으면 none
  const edited = NETWORK_LINES.template.closed.replace("closed", "closed (proxy)");
  assert.deepEqual(applyNetworkLine(`${edited}\n`, "open"), { text: `${edited}\n`, status: "kept" });
  assert.equal(applyNetworkLine("- No internet access except the proxy.\n", "open").status, "kept");
  assert.equal(applyNetworkLine("# T\n- Reply in Korean.\n", "open").status, "none");
  // 지금 배포 중인 agent/AGENTS.md 의 실제 줄이 NETWORK_LINES.current.closed 와 같다 (문구가 어긋나면 설정이 아무 일도 하지 않는다)
  assert.equal(applyNetworkLine(readFileSync(join(REPO, "agent", "AGENTS.md"), "utf8"), "closed").status, "same");
  assert.equal(applyNetworkLine(readFileSync(join(REPO, "agent", "templates", "system-prompt", "AGENTS.md"), "utf8"), "closed").status, "same");
});

test("네트워크 줄: 이 줄만 바뀐 AGENTS.md 는 배포한 그대로로 본다 (해시가 같다)", () => {
  const { closed, open } = NETWORK_LINES.template;
  assert.equal(hashOf("AGENTS.md", `# T\n${closed}\n- x\n`), hashOf("AGENTS.md", `# T\n${open}\n- x\n`));
  assert.notEqual(hashOf("AGENTS.md", `# T\n${closed}\n- x\n`), hashOf("AGENTS.md", `# T\n${closed}\n- y\n`));
  assert.notEqual(canon("scout.md", `${closed}\n`), canon("AGENTS.md", `${closed}\n`), "AGENTS.md 에만 적용");
  assert.equal(hashOf("agents/a.md", "x\r\ny\n"), hashOf("agents/a.md", "x\ny\n"), "줄 끝 차이는 고친 것이 아니다");
  sandbox((box) => {
    const dir = join(box, "agent");
    put(join(dir, "AGENTS.md"), `# T\n${closed}\n`);
    assert.equal(applyNetwork(dir, "open"), "applied");
    assert.equal(read(join(dir, "AGENTS.md")), `# T\n${open}\n`);
    assert.equal(applyNetwork(join(box, "없음"), "open"), "none");
  });
});

test("업데이트 동작표 (classify): 배포한 그대로 · 고침 · 지움 · 빠짐 · 붙잡음 · 기록 없음 · AGENTS.md", () => {
  const h = (t) => hashOf("agents/a.md", t);
  const c = (o) => classify({ rel: "agents/a.md", cur: null, nw: null, rec: undefined, ...o });
  assert.equal(c({ cur: "v1", nw: "v2", rec: h("v1") }).action, "replace");
  assert.deepEqual([c({ cur: "mine", nw: "v2", rec: h("v1") }).action, c({ cur: "mine", nw: "v2", rec: h("v1") }).incoming], ["keep", true]);
  assert.equal(c({ cur: "v2", nw: "v2", rec: h("v1") }).action, "current", "이미 새 버전과 같다 (끊긴 업데이트를 이어서)");
  assert.equal(c({ cur: null, nw: "v2", rec: h("v1") }).action, "keep-deleted");
  assert.equal(c({ cur: null, nw: "v2" }).action, "add");
  assert.equal(c({ cur: "mine", nw: "v2" }).action, "keep", "기록 없는 같은 이름 파일은 사용자 것");
  assert.equal(c({ cur: "mine", nw: null }).action, "none", "사용자가 더한 파일");
  assert.equal(c({ cur: "v1", nw: null, rec: h("v1") }).action, "remove");
  assert.deepEqual([c({ cur: "mine", nw: null, rec: h("v1") }).action, c({ cur: "mine", nw: null, rec: h("v1") }).dropRecord], ["keep", true]);
  assert.deepEqual([c({ cur: "old", nw: "v2", rec: h("v1"), held: true }).action, c({ cur: "old", nw: "v2", rec: h("v1"), held: true }).held], ["keep", true]);
  assert.equal(c({ cur: "v1", nw: "v2", legacy: true }).action, "replace");
  assert.equal(c({ cur: null, nw: "v2", legacy: true }).action, "add");
  const a = (o) => classify({ rel: "AGENTS.md", cur: "mine", nw: "new", rec: hashOf("AGENTS.md", "old"), ...o });
  assert.equal(a({ bundleHasSystem: false }).action, "keep", "SYSTEM.md 가 번들에 들어가기 전에는 다른 파일과 같다");
  assert.equal(a({ bundleHasSystem: false, cur: "old" }).action, "replace");
  assert.deepEqual([a({ bundleHasSystem: true, frame: false }).action, a({ bundleHasSystem: true, frame: false }).notice], ["replace", "frame-replaced"], "새 틀로 처음 바뀔 때 한 번");
  assert.equal(a({ bundleHasSystem: true, frame: false, cur: "old" }).notice, undefined, "고치지 않았으면 알릴 것이 없다");
  assert.deepEqual([a({ bundleHasSystem: true, frame: true, cur: "old" }).action, a({ bundleHasSystem: true, frame: true }).notice], ["keep", "kept-agents"], "그 뒤로는 늘 그대로");
  assert.equal(a({ bundleHasSystem: true, frame: true, legacy: true }).action, "replace", "기록이 없으면 새 틀로 한 번");
});

test("설치 → 업데이트: 배포한 그대로인 파일은 스냅숏을 남기고 바꾸고, 고친 파일은 지키며 새 버전은 스냅숏에 넣는다", () => sandbox((box) => {
  const b1 = makeBundle(box, "b1", V1), b2 = makeBundle(box, "b2", V2), inst = join(box, "inst");
  // 새 설치: 모두 놓고 기록만 한다 (바뀐 것이 없으니 스냅숏은 없다)
  const first = update(b1, inst, "1.0").result;
  assert.deepEqual([first.added.length, first.snapshot, first.legacy], [3, null, true]);
  assert.equal(read(join(agentOf(inst), "agents", "scout.md")), "scout v1\n");
  assert.deepEqual(Object.keys(readState(agentOf(inst)).shipped).sort(), ["AGENTS.md", "agents/scout.md", "agents/worker.md"]);
  // 사용자가 scout 를 고친다
  put(join(agentOf(inst), "agents", "scout.md"), "my scout\n");
  const r = update(b2, inst, "2.0").result;
  assert.deepEqual(r.replaced.sort(), ["AGENTS.md", "agents/worker.md"]);
  assert.deepEqual(r.kept, [{ file: "agents/scout.md", notice: "kept-edited" }]);
  assert.equal(read(join(agentOf(inst), "agents", "scout.md")), "my scout\n", "고친 파일은 그대로");
  assert.equal(read(join(agentOf(inst), "agents", "worker.md")), "worker v2\n");
  const [s] = snaps(inst);
  assert.deepEqual([s.id, s.from, s.to, s.incoming], [r.snapshot, "1.0", "2.0", ["agents/scout.md"]]);
  const dir = join(agentOf(inst), "prompt-snapshots", s.id);
  assert.equal(read(join(dir, "agents", "worker.md")), "worker v1\n", "바꾸기 전 파일");
  assert.equal(read(join(dir, "agents", "scout.md")), "my scout\n");
  assert.equal(read(join(dir, "incoming", "agents", "scout.md")), "scout v2\n", "새 버전은 스냅숏에");
  const snap = JSON.parse(read(join(dir, "snapshot.json")));
  assert.equal(snap.files["agents/worker.md"].shipped, hashOf("agents/worker.md", "worker v1\n"), "그때의 배포본 해시");
  // 다음 버전에서도 계속 고친 파일로 본다. 사용자가 새 버전과 같게 만들면 다시 배포본이다
  const b3 = makeBundle(box, "b3", { ...V2, "agents/scout.md": "scout v3\n" });
  assert.deepEqual(update(b3, inst, "3.0").result.kept.map((k) => k.file), ["agents/scout.md"]);
  put(join(agentOf(inst), "agents", "scout.md"), "scout v3\n");
  const b4 = makeBundle(box, "b4", { ...V2, "agents/scout.md": "scout v4\n" });
  assert.deepEqual(update(b4, inst, "4.0").result.replaced, ["agents/scout.md"]);
  // 같은 버전으로 다시 설치해도 스냅숏이 쌓이지 않는다
  const before = snaps(inst).length;
  const again = update(b4, inst, "4.0").result;
  assert.deepEqual([again.snapshot, again.replaced, again.added, snaps(inst).length], [null, [], [], before]);
}));

test("기록이 없는 예전 설치본: 한 번만 지금 파일을 스냅숏에 남기고 새 버전으로 바꾼다", () => sandbox((box) => {
  const b2 = makeBundle(box, "b2", V2), inst = join(box, "inst");
  put(join(agentOf(inst), "AGENTS.md"), "# 예전\n");
  put(join(agentOf(inst), "agents", "scout.md"), "내가 고침\n");
  assert.equal(readState(agentOf(inst)), null);
  const r = update(b2, inst, "2.0").result;
  assert.equal(r.legacy, true);
  assert.deepEqual(r.replaced.sort(), ["AGENTS.md", "agents/scout.md"]);
  assert.deepEqual(r.added, ["agents/worker.md"]);
  assert.ok(r.kept.every((k) => k.notice === "legacy-replaced"));
  const dir = join(agentOf(inst), "prompt-snapshots", r.snapshot);
  assert.equal(read(join(dir, "agents", "scout.md")), "내가 고침\n", "예전 파일은 스냅숏에");
  assert.equal(read(join(agentOf(inst), "agents", "scout.md")), "scout v2\n");
  // 이제 기록이 있으므로 두 번째부터는 고친 파일을 지킨다
  put(join(agentOf(inst), "agents", "scout.md"), "또 고침\n");
  const r2 = update(makeBundle(box, "b3", { ...V2, "agents/scout.md": "scout v3\n" }), inst, "3.0").result;
  assert.deepEqual([r2.legacy, r2.replaced, r2.kept.map((k) => k.notice)], [false, [], ["kept-edited"]]);
}));

test("AGENTS.md: 번들에 SYSTEM.md 가 들어가면 새 틀로 한 번 바꾸고, 그 뒤로는 늘 그대로 둔다", () => sandbox((box) => {
  const inst = join(box, "inst");
  update(makeBundle(box, "b1", V1), inst, "1.0");
  put(join(agentOf(inst), "AGENTS.md"), "# 예전 원칙 + 내가 고침\n");
  const b2 = makeBundle(box, "b2", { ...V1, "AGENTS.md": "# This PC\n- new frame\n", "SYSTEM.md": "system\n" });
  const r = update(b2, inst, "2.0").result;
  assert.deepEqual(r.replaced, ["AGENTS.md"]);
  assert.deepEqual(r.added, ["SYSTEM.md"]);
  assert.deepEqual(r.kept, [{ file: "AGENTS.md", notice: "frame-replaced" }], "고친 파일이었음을 알린다");
  assert.equal(read(join(agentOf(inst), "AGENTS.md")), "# This PC\n- new frame\n");
  assert.equal(read(join(agentOf(inst), "prompt-snapshots", r.snapshot, "AGENTS.md")), "# 예전 원칙 + 내가 고침\n");
  assert.equal(readState(agentOf(inst)).frame, true);
  // 새 틀 이후: 이 PC 의 파일이므로 사용자가 안 고쳤어도 새 번들의 AGENTS.md 로 바꾸지 않는다
  const b3 = makeBundle(box, "b3", { ...V1, "AGENTS.md": "# This PC\n- newer\n", "SYSTEM.md": "system 2\n" });
  const r3 = update(b3, inst, "3.0").result;
  assert.deepEqual([r3.replaced, r3.kept], [["SYSTEM.md"], [{ file: "AGENTS.md", notice: "kept-agents" }]]);
  assert.equal(read(join(agentOf(inst), "AGENTS.md")), "# This PC\n- new frame\n");
  assert.equal(read(join(agentOf(inst), "prompt-snapshots", r3.snapshot, "incoming", "AGENTS.md")), "# This PC\n- newer\n");
}));

test("파일 상황: 사용자가 더한 역할 파일 · 지운 파일 · 새 버전에서 빠진 배포 파일", () => sandbox((box) => {
  const inst = join(box, "inst"), A = agentOf(inst);
  update(makeBundle(box, "b1", { ...V1, "agents/old.md": "old v1\n", "agents/old2.md": "old2 v1\n" }), inst, "1.0");
  put(join(A, "agents", "mine.md"), "내 역할\n");               // 사용자가 더한 파일
  writeFileSync(join(A, "agents", "old2.md"), "old2 고침\n");     // 빠질 파일을 고쳤다
  rmSync(join(A, "agents", "worker.md"));                         // 사용자가 지웠다
  const r = update(makeBundle(box, "b2", V2), inst, "2.0").result;
  assert.equal(read(join(A, "agents", "mine.md")), "내 역할\n", "더한 파일은 건드리지 않는다");
  assert.ok(!existsSync(join(A, "agents", "worker.md")), "지운 파일은 되살리지 않는다");
  assert.deepEqual(r.removed, ["agents/old.md"]);
  assert.ok(!existsSync(join(A, "agents", "old.md")), "고치지 않은 빠진 배포 파일은 지운다");
  assert.equal(read(join(A, "agents", "old2.md")), "old2 고침\n", "고친 파일은 빠져도 둔다");
  assert.deepEqual(r.kept.map((k) => `${k.file}:${k.notice}`).sort(), ["agents/old2.md:kept-removed", "agents/worker.md:kept-deleted"]);
  const dir = join(A, "prompt-snapshots", r.snapshot);
  assert.equal(read(join(dir, "agents", "old.md")), "old v1\n", "지운 파일은 스냅숏에 있다");
  assert.equal(read(join(dir, "agents", "mine.md")), "내 역할\n");
  assert.equal(read(join(dir, "incoming", "agents", "worker.md")), "worker v2\n");
  const state = readState(A);
  assert.deepEqual(Object.keys(state.shipped).sort(), ["AGENTS.md", "agents/scout.md", "agents/worker.md"]);
}));

test("붙잡기 (hold · release): 붙잡은 파일은 업데이트가 건드리지 않고, 붙잡은 스냅숏은 지우지 않는다", () => sandbox((box) => {
  const inst = join(box, "inst"), A = agentOf(inst);
  update(makeBundle(box, "b1", V1), inst, "1.0");
  const s1 = update(makeBundle(box, "b2", V2), inst, "2.0").result.snapshot;           // worker v1 이 든 스냅숏
  const h = hold(A, s1, "agents/worker.md", { now: at() });
  assert.equal(read(join(A, "agents", "worker.md")), "worker v1\n", "스냅숏의 내용으로 되돌려 붙잡는다");
  assert.equal(readState(A).holds["agents/worker.md"], s1);
  assert.ok(h.before, "바꾸기 전 상태를 먼저 남긴다");
  const r = update(makeBundle(box, "b3", { ...V2, "agents/worker.md": "worker v3\n" }), inst, "3.0").result;
  assert.equal(read(join(A, "agents", "worker.md")), "worker v1\n", "붙잡은 파일은 그대로");
  assert.ok(r.kept.some((k) => k.file === "agents/worker.md" && k.notice === "held"));
  assert.equal(read(join(A, "prompt-snapshots", r.snapshot, "incoming", "agents", "worker.md")), "worker v3\n");
  // 스냅숏을 많이 만들어도 붙잡은 것은 남는다
  for (let i = 4; i < 4 + KEEP + 3; i++) update(makeBundle(box, `b${i}`, { ...V2, "agents/scout.md": `scout ${i}\n`, "agents/worker.md": `worker ${i}\n` }), inst, `${i}.0`);
  const ids = snaps(inst).map((s) => s.id);
  assert.ok(ids.includes(s1), "붙잡은 스냅숏은 지우지 않는다");
  assert.equal(ids.filter((id) => id !== s1).length, KEEP, "나머지는 최근 5개");
  assert.equal(read(join(A, "agents", "worker.md")), "worker v1\n");
  // 놓으면 다음 업데이트부터 해시로 판단한다 (스냅숏의 배포본 해시를 되살렸으므로 배포한 그대로 → 바뀐다)
  release(A, "agents/worker.md");
  assert.equal(readState(A).holds["agents/worker.md"], undefined);
  assert.throws(() => release(A, "agents/worker.md"), /붙잡은 파일이 아닙니다/);
  assert.ok(update(makeBundle(box, "bz", { ...V2, "agents/worker.md": "worker z\n" }), inst, "9.0").result.replaced.includes("agents/worker.md"));
}));

test("복사가 실패하면 파일은 그대로, 중간에 끊기면 완전한 새 파일이거나 그대로: 다시 실행하면 이어서 끝난다", () => sandbox((box) => {
  const inst = join(box, "inst"), A = agentOf(inst);
  update(makeBundle(box, "b1", V1), inst, "1.0");
  put(join(A, "agents", "scout.md"), "내 scout\n");
  const b2 = makeBundle(box, "b2", V2);
  // 1) 복사 단계가 실패해 commit 을 부르지 못함: prepare 만 끝났다 → 파일은 하나도 바뀌지 않고 스냅숏만 있다
  const job = prepare({ bundleRoot: b2, installRoot: inst, now: at(), toVersion: "2.0" });
  assert.ok(job.snapshotId);
  assert.equal(read(join(A, "agents", "worker.md")), "worker v1\n");
  assert.equal(read(join(A, "agents", "scout.md")), "내 scout\n");
  assert.equal(readState(A).bundleVersion, "1.0", "기록은 commit 에서만 바뀐다");
  // 2) commit 도중 실패: 새 역할 파일 자리에 폴더가 있어 이름 바꾸기가 막힌다. 앞의 파일은 완전히 바뀌고 사용자 파일은 그대로, 반쪽 파일 없음
  put(join(b2, "agent", "agents", "extra.md"), "extra v2\n");
  mkdirSync(join(A, "agents", "extra.md", "dir"), { recursive: true });
  writeFileSync(join(A, "agents", "extra.md", "dir", "f"), "x");
  assert.throws(() => commit(prepare({ bundleRoot: b2, installRoot: inst, now: at(), toVersion: "2.0" })));
  assert.equal(read(join(A, "AGENTS.md")), V2["AGENTS.md"], "앞에서 놓은 파일은 완전한 새 파일");
  assert.equal(read(join(A, "agents", "scout.md")), "내 scout\n");
  assert.equal(read(join(A, "agents", "worker.md")), "worker v1\n", "아직 못 놓은 파일은 예전 그대로");
  assert.deepEqual(readdirSync(join(A, "agents")).filter((f) => f.endsWith(".tmp")), [], "반쪽 임시 파일이 남지 않는다");
  assert.equal(readState(A).bundleVersion, "1.0");
  // 3) 막힌 것을 치우고 다시 실행: 이미 바뀐 AGENTS.md 는 current 로 넘어가고 사용자 파일은 여전히 그대로
  rmSync(join(A, "agents", "extra.md"), { recursive: true });
  const r = update(b2, inst, "2.0").result;
  assert.deepEqual([r.added, r.replaced], [["agents/extra.md"], ["agents/worker.md"]]);
  assert.equal(read(join(A, "agents", "worker.md")), "worker v2\n");
  assert.equal(read(join(A, "agents", "extra.md")), "extra v2\n");
  assert.equal(read(join(A, "agents", "scout.md")), "내 scout\n");
  assert.equal(readState(A).bundleVersion, "2.0");
}));

test("번들 폴더 자신에 설치(복사 없음): 지금 파일을 배포본으로 기록만 하고 스냅숏 · 교체는 없다", () => sandbox((box) => {
  const root = makeBundle(box, "inplace", V1);
  assert.equal(recordInPlace({ installRoot: root, version: "1.0" }), true);
  assert.deepEqual(Object.keys(readState(agentOf(root)).shipped).sort(), ["AGENTS.md", "agents/scout.md", "agents/worker.md"]);
  assert.deepEqual(snaps(root), []);
  put(join(agentOf(root), "agents", "scout.md"), "고침\n");
  assert.equal(recordInPlace({ installRoot: root, version: "1.1" }), false, "이미 기록이 있으면 그대로");
  assert.equal(readState(agentOf(root)).shipped["agents/scout.md"], hashOf("agents/scout.md", "scout v1\n"));
  assert.equal(read(join(agentOf(root), "agents", "scout.md")), "고침\n");
}));

test("되돌리기 (restore): 먼저 지금 상태를 스냅숏으로 남기고, 스냅숏의 파일로 되돌린다. 더한 파일은 지우지 않는다", () => sandbox((box) => {
  const inst = join(box, "inst"), A = agentOf(inst);
  update(makeBundle(box, "b1", V1), inst, "1.0");
  put(join(A, "agents", "scout.md"), "내 scout\n");
  const s = update(makeBundle(box, "b2", V2), inst, "2.0").result.snapshot;
  put(join(A, "agents", "mine.md"), "더한 파일\n");
  put(join(A, "agents", "worker.md"), "worker 를 고침\n");
  const r = restore(A, s, { now: at() });
  assert.deepEqual(r.restored.sort(), ["AGENTS.md", "agents/worker.md"]);       // scout 는 이미 같다
  assert.equal(read(join(A, "agents", "worker.md")), "worker v1\n");
  assert.equal(read(join(A, "AGENTS.md")), V1["AGENTS.md"]);
  assert.equal(read(join(A, "agents", "mine.md")), "더한 파일\n");
  assert.equal(read(join(A, "prompt-snapshots", r.before, "agents", "worker.md")), "worker 를 고침\n", "되돌리기 전 상태가 스냅숏에 있다");
  // 되돌린 파일은 그때의 배포본으로 기록되므로 다음 업데이트가 새 버전으로 바꾼다 (고친 파일로 굳지 않는다)
  const next = update(makeBundle(box, "b3", { ...V2, "agents/worker.md": "worker v3\n" }), inst, "3.0").result;
  assert.ok(next.replaced.includes("agents/worker.md") && next.replaced.includes("AGENTS.md"));
  assert.throws(() => restore(A, "20990101-000000"), /스냅숏을 찾을 수 없습니다/);
  assert.throws(() => restore(A, "../x"), /올바르지 않습니다/);
}));

test("비교 (diff): 스냅숏과 지금 파일, 스냅숏에 넣어 둔 새 버전과 지금 파일", () => sandbox((box) => {
  const inst = join(box, "inst"), A = agentOf(inst);
  update(makeBundle(box, "b1", V1), inst, "1.0");
  put(join(A, "agents", "scout.md"), "내 scout\n두 줄\n");
  const s = update(makeBundle(box, "b2", V2), inst, "2.0").result.snapshot;
  const states = Object.fromEntries(diffSnapshot(A, { id: s }).map((d) => [d.file, d.state]));
  assert.deepEqual(states, { "AGENTS.md": "changed", "agents/scout.md": "same", "agents/worker.md": "changed" });
  const w = diffSnapshot(A, { file: "agents/worker.md" })[0];
  assert.match(w.diff, /^-worker v1$/m);
  assert.match(w.diff, /^\+worker v2$/m);
  const inc = diffSnapshot(A, { id: s, incoming: true });
  assert.deepEqual(inc.map((d) => d.file), ["agents/scout.md"]);
  assert.match(inc[0].diff, /^\+내 scout$/m);
  assert.match(inc[0].diff, /^-scout v2$/m);
  assert.throws(() => diffSnapshot(A, { file: "settings.json" }), /대상 파일이 아닙니다/);
}));

test("명령줄: list · diff · hold · release · restore · network, 범위는 그 설치의 agent 폴더뿐", () => sandbox((box) => {
  const inst = join(box, "inst"), A = agentOf(inst);
  update(makeBundle(box, "b1", V1), inst, "1.0");
  put(join(A, "agents", "scout.md"), "내 scout\n");
  const s = update(makeBundle(box, "b2", V2), inst, "2.0").result.snapshot;
  put(join(A, "oxy.env"), "OXY_NETWORK=open\n");
  put(join(A, "settings.json"), "{}\n");
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args, "--agent", A], { encoding: "utf8", stdin: "ignore" });
  const ok = (r) => { assert.equal(r.status, 0, r.stderr); return r.stdout; };
  assert.match(ok(run("list")), new RegExp(`^${s}  update  1\\.0 에서 2\\.0  교체 \\d+  유지 1`, "m"));
  assert.equal(JSON.parse(ok(run("list", "--json")))[0].id, s);
  assert.match(ok(run("diff", s, "agents/worker.md")), /^-worker v1$/m);
  assert.match(ok(run("diff", "--incoming")), /^-scout v2$/m);
  // 확인할 수 없는 환경(stdin 이 TTY 가 아님)에서는 --yes 가 필요하다. 파일은 바뀌지 않는다
  const noYes = run("restore", s);
  assert.equal(noYes.status, 1);
  assert.match(noYes.stderr, /--yes/);
  assert.equal(read(join(A, "agents", "worker.md")), "worker v2\n");
  assert.match(ok(run("restore", s, "--dry-run")), /바뀜 {2}agents\/worker\.md/);
  assert.equal(read(join(A, "agents", "worker.md")), "worker v2\n");
  assert.match(ok(run("restore", s, "--yes")), /되돌렸습니다: .*agents\/worker\.md/);
  assert.equal(read(join(A, "agents", "worker.md")), "worker v1\n");
  assert.match(ok(run("hold", s, "agents/worker.md", "--yes")), /붙잡았습니다/);
  assert.match(ok(run("list")), /붙잡음: agents\/worker\.md/);
  assert.match(ok(run("release", "agents/worker.md", "--yes")), /놓았습니다/);
  // 범위 밖은 모두 거부한다
  for (const bad of ["settings.json", "../x.md", "agents/../AGENTS.md", "agents/a/b.md", "oxy.env", "C:/x.md", "agents/.md"]) {
    const r = run("hold", s, bad, "--yes");
    assert.equal(r.status, 1, bad);
    assert.match(r.stderr, /대상 파일이 아닙니다/, bad);
  }
  assert.equal(read(join(A, "settings.json")), "{}\n");
  assert.equal(run("nope").status, 2);
  assert.equal(run("restore").status, 2);
  // network: oxy.env 의 OXY_NETWORK 을 따른다. 되돌리기도 그 설정에 맞춘다
  put(join(A, "AGENTS.md"), `# T\n${NETWORK_LINES.template.closed}\n`);
  assert.match(ok(run("network")), /설정에 맞췄습니다 \(OXY_NETWORK=open\)/);
  assert.equal(read(join(A, "AGENTS.md")), `# T\n${NETWORK_LINES.template.open}\n`);
  assert.match(ok(run("network", "--value", "bogus")), /\(OXY_NETWORK=closed\)/);
  assert.equal(read(join(A, "AGENTS.md")), `# T\n${NETWORK_LINES.template.closed}\n`);
}));

test("복사가 모델이 읽는 글을 덮어쓰지 않는다 (copyBundle 제외 목록), 패키지에도 스냅숏 폴더는 들어가지 않는다", async () => {
  const { createSystem } = await import("../installer/system.mjs");
  await sandbox(async (box) => {
    const root = makeBundle(box, "bundle", { ...V2, "SYSTEM.md": "system new\n" });
    put(join(root, "agent", "prompt-snapshots", "state.json"), "{}");
    put(join(root, "agent", "oxy.env.example"), "X=1\n");
    const dest = join(box, "install");
    put(join(dest, "agent", "AGENTS.md"), "내 AGENTS\n");
    put(join(dest, "agent", "agents", "scout.md"), "내 scout\n");
    put(join(dest, "agent", "SYSTEM.md"), "내 SYSTEM\n");
    await createSystem({ root, sandbox: join(box, "sb") }).copyBundle(dest, () => {});
    assert.equal(read(join(dest, "agent", "AGENTS.md")), "내 AGENTS\n");
    assert.equal(read(join(dest, "agent", "agents", "scout.md")), "내 scout\n");
    assert.equal(read(join(dest, "agent", "SYSTEM.md")), "내 SYSTEM\n");
    assert.ok(!existsSync(join(dest, "agent", "agents", "worker.md")), "역할 파일은 엔진만 놓는다");
    assert.ok(!existsSync(join(dest, "agent", "prompt-snapshots")));
    assert.equal(read(join(dest, "agent", "oxy.env.example")), "X=1\n", "그 밖의 agent 파일은 지금처럼 복사");
  });
  assert.match(readFileSync(join(REPO, "scripts", "package-bundle.sh"), "utf8"), /--exclude="\$base\/agent\/prompt-snapshots"/);
});

test("단위 테스트 목록: justfile · tests/precommit.sh · tests/upgrade-check/run.mjs 가 같은 파일을 돌린다", () => {
  const files = (text) => [...text.matchAll(/tests\/unit-[\w-]+\.test\.(?:ts|mjs)/g)].map((m) => m[0]);
  const just = readFileSync(join(REPO, "justfile"), "utf8").split("\n").filter((l) => l.includes("--test tests/unit-")).flatMap(files);
  const pre = readFileSync(join(REPO, "tests", "precommit.sh"), "utf8").split("\n").filter((l) => /^\s+tests\/unit-/.test(l)).flatMap(files);
  const run = readFileSync(join(REPO, "tests", "upgrade-check", "run.mjs"), "utf8").split("\n").filter((l) => l.includes('case "unit"')).flatMap(files);
  assert.ok(just.includes("tests/unit-prompt-snapshots.test.mjs"));
  assert.deepEqual(pre, just);
  assert.deepEqual(run, just);
});

// ------------------------------------------------------------------ 리뷰 반영 (바이트 · 끝 정리 · 명령줄 · env)
const putBytes = (p, buf) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, buf); };
const readBytes = (p) => (existsSync(p) ? readFileSync(p) : null);
const CP949 = Buffer.from([0xb0, 0xa1, 0xb3, 0xaa, 0x0a]);                  // "가나\n" (CP949)
const UTF16 = Buffer.from("\ufeff내 지침\r\n", "utf16le");                  // PowerShell 5 의 >> 가 만드는 모양

test("UTF-8 이 아닌 파일 (CP949 · UTF-16): 기록 없는 예전 설치에서도 고친 파일로 보고 지키며, 스냅숏에는 바이트 그대로 남는다", () => sandbox((box) => {
  const inst = join(box, "inst"), A = agentOf(inst);
  putBytes(join(A, "agents", "scout.md"), CP949);
  putBytes(join(A, "agents", "worker.md"), UTF16);
  put(join(A, "AGENTS.md"), "# 예전\n");
  const { result: r } = update(makeBundle(box, "b2", V2), inst, "2.0");
  assert.equal(r.legacy, true);
  assert.deepEqual(r.replaced, ["AGENTS.md"], "UTF-8 인 파일만 예전 설치 규칙대로 바뀐다");
  assert.deepEqual(r.kept.filter((k) => k.notice === "kept-edited").map((k) => k.file).sort(), ["agents/scout.md", "agents/worker.md"]);
  assert.ok(readBytes(join(A, "agents", "scout.md")).equals(CP949));
  assert.ok(readBytes(join(A, "agents", "worker.md")).equals(UTF16));
  const dir = join(A, "prompt-snapshots", r.snapshot);
  assert.ok(readBytes(join(dir, "agents", "scout.md")).equals(CP949), "스냅숏도 바이트 그대로");
  assert.ok(readBytes(join(dir, "agents", "worker.md")).equals(UTF16));
  assert.equal(read(join(dir, "incoming", "agents", "scout.md")), "scout v2\n", "새 버전은 스냅숏에");
  // 네트워크 줄을 맞추는 쓰기도 UTF-8 이 아닌 AGENTS.md 를 망가뜨리지 않는다
  putBytes(join(A, "AGENTS.md"), Buffer.concat([Buffer.from([0xb0, 0xa1, 0x0a]), Buffer.from(NETWORK_LINES.current.closed + "\n")]));
  const before = readBytes(join(A, "AGENTS.md"));
  assert.equal(applyNetwork(A, "open"), "kept");
  assert.ok(readBytes(join(A, "AGENTS.md")).equals(before));
}));

test("UTF-8 이 아닌 파일: 설치 기록이 있어도 지키고, restore · hold 가 바이트 그대로 되돌린다", () => sandbox((box) => {
  const inst = join(box, "inst"), A = agentOf(inst);
  update(makeBundle(box, "b1", V1), inst, "1.0");
  putBytes(join(A, "agents", "scout.md"), CP949);
  const r = update(makeBundle(box, "b2", V2), inst, "2.0").result;
  assert.deepEqual(r.kept.map((k) => [k.file, k.notice]), [["agents/scout.md", "kept-edited"]]);
  assert.ok(readBytes(join(A, "agents", "scout.md")).equals(CP949));
  put(join(A, "agents", "scout.md"), "덮어씀\n");
  restore(A, r.snapshot, { now: at() });
  assert.ok(readBytes(join(A, "agents", "scout.md")).equals(CP949), "restore 는 바이트 그대로");
  put(join(A, "agents", "scout.md"), "덮어씀\n");
  hold(A, r.snapshot, "agents/scout.md", { now: at() });
  assert.ok(readBytes(join(A, "agents", "scout.md")).equals(CP949), "hold 도 바이트 그대로");
  const d = diffSnapshot(A, { id: r.snapshot, file: "agents/scout.md" });
  assert.equal(d[0].state, "same");
}));

test("끝 정리가 실패해도 파일이 놓인 업데이트는 실패하지 않고 알림만 남는다 (오래된 스냅숏 · 빠진 파일 · 네트워크 줄)", () => sandbox((box) => {
  const inst = join(box, "inst"), A = agentOf(inst);
  const busy = () => { throw Object.assign(new Error("busy"), { code: "EBUSY" }); };
  for (let v = 1; v <= 7; v++) update(makeBundle(box, `b${v}`, { ...V1, "agents/scout.md": `scout ${v}\n` }), inst, `${v}.0`);
  const b8 = makeBundle(box, "b8", { ...V1, "agents/scout.md": "scout 8\n" });
  const out = commit(prepare({ bundleRoot: b8, installRoot: inst, now: at(), toVersion: "8.0" }), { rm: busy });
  assert.ok(out.kept.some((k) => k.notice === "prune-failed"));
  assert.equal(read(join(A, "agents", "scout.md")), "scout 8\n");
  assert.equal(readState(A).bundleVersion, "8.0", "기록은 그래도 남는다");
  // 새 버전에서 빠진 파일을 못 지우면 그대로 두고 알린다. 기록은 남겨 다음 업데이트가 다시 시도한다
  const b9 = makeBundle(box, "b9", { "AGENTS.md": V1["AGENTS.md"], "agents/scout.md": "scout 8\n" });
  const out9 = commit(prepare({ bundleRoot: b9, installRoot: inst, now: at(), toVersion: "9.0" }), { rm: busy });
  assert.ok(out9.kept.some((k) => k.file === "agents/worker.md" && k.notice === "remove-failed"));
  assert.ok(existsSync(join(A, "agents", "worker.md")));
  assert.ok(readState(A).shipped["agents/worker.md"]);
  assert.deepEqual(update(b9, inst, "9.0").result.removed, ["agents/worker.md"]);
  // 네트워크 줄을 못 써도 던지지 않는다
  put(join(A, "AGENTS.md"), `# T\n${NETWORK_LINES.current.closed}\n`);
  assert.equal(applyNetwork(A, "open", { write: busy }), "failed");
  assert.equal(read(join(A, "AGENTS.md")), `# T\n${NETWORK_LINES.current.closed}\n`);
}));

test("prepare 와 commit 사이에 사용자가 고친 파일은 덮어쓰지 않는다", () => sandbox((box) => {
  const inst = join(box, "inst"), A = agentOf(inst);
  update(makeBundle(box, "b1", V1), inst, "1.0");
  const job = prepare({ bundleRoot: makeBundle(box, "b2", V2), installRoot: inst, now: at(), toVersion: "2.0" });
  assert.equal(job.plan["agents/scout.md"].action, "replace");
  put(join(A, "agents", "scout.md"), "복사 도중에 고침\n");
  const out = commit(job);
  assert.equal(read(join(A, "agents", "scout.md")), "복사 도중에 고침\n");
  assert.ok(out.kept.some((k) => k.file === "agents/scout.md" && k.notice === "changed-meanwhile"));
  assert.ok(!out.replaced.includes("agents/scout.md"));
  assert.equal(read(join(A, "agents", "worker.md")), "worker v2\n", "나머지는 그대로 진행");
}));

test("hold · restore: 프롬프트 파일이 하나도 없는 설치 폴더에서도 지금 상태를 스냅숏으로 남기고 되돌린다", () => sandbox((box) => {
  const inst = join(box, "inst"), A = agentOf(inst);
  update(makeBundle(box, "b1", V1), inst, "1.0");
  const s = update(makeBundle(box, "b2", V2), inst, "2.0").result.snapshot;
  const wipe = () => { rmSync(join(A, "AGENTS.md"), { force: true }); rmSync(join(A, "agents"), { recursive: true, force: true }); };
  wipe();
  assert.ok(hold(A, s, "agents/worker.md", { now: at() }).before);
  assert.equal(read(join(A, "agents", "worker.md")), "worker v1\n");
  wipe();
  assert.ok(restore(A, s, { now: at() }).before);
  assert.equal(read(join(A, "agents", "worker.md")), "worker v1\n");
}));

test("명령줄: --root · --agent · --value 에 값이 없으면 오류 (사용법 종료 코드 2)", () => {
  for (const args of [["list", "--root"], ["list", "--agent"], ["list", "--agent", "--json"], ["network", "--value"]]) {
    const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", stdin: "ignore" });
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, new RegExp(args.at(-1) === "--json" ? "--agent" : args.at(-1)), args.join(" "));
  }
});

test("OXY_NETWORK 읽기: export · 뒤의 주석 · 따옴표를 셸이 읽는 대로 읽는다 (parseEnv 하나로)", () => sandbox((box) => {
  assert.deepEqual(parseEnv("export A=open # 메모\nB='x # y'\nC=\"q\" # c\nD=a#b\nE='it'\\''s'\n"), { A: "open", B: "x # y", C: "q", D: "a#b", E: "it's" });
  const A = join(box, "agent");
  put(join(A, "AGENTS.md"), `# T\n${NETWORK_LINES.current.closed}\n`);
  for (const line of ["OXY_NETWORK=open # 인터넷 있음", "export OXY_NETWORK=open", "OXY_NETWORK=\"open\"  # x", "OXY_NETWORK=' Open '"]) {
    put(join(A, "oxy.env"), `${line}\n`);
    const r = spawnSync(process.execPath, [CLI, "network", "--agent", A], { encoding: "utf8", stdin: "ignore" });
    assert.match(r.stdout, /\(OXY_NETWORK=open\)/, line);
    put(join(A, "AGENTS.md"), `# T\n${NETWORK_LINES.current.closed}\n`);
  }
}));

test("열린 네트워크 문구: 가드가 묻는 것은 패키지 설치뿐이므로 그 밖의 내려받기는 알리기만 한다 (한 곳 NETWORK_LINES 에서만 정한다)", () => {
  assert.equal(NETWORK_LINES.template.open, "- Network: open. Internet access is available. Package installs (`npm install`, `pip install`) run only after the user confirms. Before any other download, tell the user what will be fetched.");
  assert.equal(NETWORK_LINES.current.open, "- **Internet access is available.** Package installs (`npm install`, `pip install`) run only after the user confirms. Before any other download, tell the user what will be fetched.");
});

test("network · restore: 네트워크 줄을 쓰지 못하면 network 는 종료 코드 1 로 알리고, restore 는 되돌린 뒤 그 사실을 알린다 (configure.sh 는 경고만 하고 계속)", () => sandbox((box) => {
  const A = join(box, "agent");
  put(join(A, "AGENTS.md"), `# T\n${NETWORK_LINES.current.closed}\n`);
  put(join(A, "oxy.env"), "OXY_NETWORK=open\n");
  // 파일 자리를 폴더로 막아 쓰기(이름 바꾸기)가 끝내 실패하게 한다: AGENTS.md 를 읽을 수는 없으므로 대신 쓰기 직전에 막는 환경 변수 없이,
  // 읽기는 되고 쓰기만 안 되는 상태가 필요하다 → 읽기 전용 파일은 Windows 의 이름 바꾸기가 거부한다
  chmodSync(join(A, "AGENTS.md"), 0o444);
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args, "--agent", A], { encoding: "utf8", stdin: "ignore" });
  const r = run("network");
  chmodSync(join(A, "AGENTS.md"), 0o666);
  if (read(join(A, "AGENTS.md")).includes("Internet access is available")) return;   // 이 파일 시스템은 읽기 전용을 막지 않는다: 아래 단위 시험이 같은 경로를 덮는다
  assert.equal(r.status, 1);
  assert.match(r.stderr, /쓰지 못했습니다/);
  assert.doesNotMatch(r.stdout, /맞췄습니다/);
}));

test("network 명령 상태 코드: failed 는 1 (stderr 에 알림), 나머지는 0", async () => {
  const { networkExit } = await import("../installer/prompt-snapshots.mjs");
  assert.deepEqual(networkExit("failed"), { code: 1, stream: "err" });
  for (const st of ["applied", "same", "kept", "none"]) assert.equal(networkExit(st).code, 0, st);
});

test("configure.sh: 네트워크 줄을 못 맞춰도 경고만 하고 끝까지 간다 (die 하지 않는다)", () => {
  const sh = readFileSync(join(REPO, "scripts", "configure.sh"), "utf8");
  const block = sh.slice(sh.indexOf("prompt-snapshots.mjs"), sh.indexOf("완료"));
  assert.doesNotMatch(block, /\|\| die/);
  assert.match(block, /warn /);
});
