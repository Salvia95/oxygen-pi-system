// Windows 에서 다른 프로세스가 파일을 잡았을 때(EPERM · EACCES · EBUSY) 이름 바꾸기를 다시 시도하는 공용 코드를 점검한다.
//   scripts/fs-retry.mjs · saveLlm (scripts/llm-connections.mjs) · installOptional (installer/components.mjs)
//   node --test tests/unit-fs-retry.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renameRetry, writeAtomic } from "../scripts/fs-retry.mjs";
import { saveLlm, loadLlm } from "../scripts/llm-connections.mjs";
import { PARTIAL_MARK, installOptional, isInstalled, moveDir } from "../installer/components.mjs";
import { explainError } from "../installer/tui.mjs";

const err = (code) => Object.assign(new Error(`${code}: simulated`), { code });
const noSleep = () => {};
const tempDir = (t) => { const d = mkdtempSync(join(tmpdir(), "oxy-fsretry-")); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
/** 처음 n 번은 code 로 실패하고 그 뒤로는 성공하는 rename. calls 로 부른 횟수를 센다 */
function flaky(n, code) { const f = { calls: 0, rename() { f.calls++; if (f.calls <= n) throw err(code); } }; return f; }

test("renameRetry: EPERM 으로 두 번 실패한 뒤 성공하면 세 번째 시도로 끝난다", () => {
  const f = flaky(2, "EPERM");
  renameRetry("a", "b", { rename: f.rename, sleep: noSleep });
  assert.equal(f.calls, 3);
});

test("renameRetry: EACCES · EBUSY 도 다시 시도한다", () => {
  for (const code of ["EACCES", "EBUSY"]) {
    const f = flaky(1, code);
    renameRetry("a", "b", { rename: f.rename, sleep: noSleep });
    assert.equal(f.calls, 2, code);
  }
});

test("renameRetry: 계속 EBUSY 이면 tries 번 시도한 뒤 그 오류를 던진다", () => {
  const f = flaky(Infinity, "EBUSY");
  assert.throws(() => renameRetry("a", "b", { tries: 5, rename: f.rename, sleep: noSleep }), { code: "EBUSY" });
  assert.equal(f.calls, 5);
});

test("renameRetry: ENOENT 같은 다른 오류는 다시 시도하지 않고 바로 던진다", () => {
  const f = flaky(Infinity, "ENOENT");
  assert.throws(() => renameRetry("a", "b", { rename: f.rename, sleep: noSleep }), { code: "ENOENT" });
  assert.equal(f.calls, 1);
});

test("renameRetry: 실패할 때마다 쉬는 시간이 늘고 100ms 를 넘지 않는다", () => {
  const f = flaky(Infinity, "EPERM");
  const waits = [];
  assert.throws(() => renameRetry("a", "b", { tries: 30, rename: f.rename, sleep: (ms) => waits.push(ms) }));
  assert.equal(waits.length, 29);
  assert.deepEqual(waits.slice(0, 3), [5, 10, 15]);
  assert.equal(Math.max(...waits), 100);
});

test("renameRetry: 실제 파일 이름을 바꾼다 (오류가 없으면 동작이 그대로)", (t) => {
  const d = tempDir(t);
  writeFileSync(join(d, "a"), "x");
  renameRetry(join(d, "a"), join(d, "b"));
  assert.equal(readFileSync(join(d, "b"), "utf8"), "x");
  assert.equal(existsSync(join(d, "a")), false);
});

test("writeAtomic(.mjs): 끝까지 실패하면 오류를 던지고 임시 파일을 남기지 않는다", (t) => {
  const d = tempDir(t);
  const file = join(d, "x.json");
  assert.throws(() => writeAtomic(file, "1", { rename: flaky(Infinity, "EPERM").rename, sleep: noSleep }), { code: "EPERM" });
  assert.deepEqual(readdirSync(d), []);
});

test("saveLlm: 이름 바꾸기가 한 번 EPERM 으로 실패해도 저장된다", (t) => {
  const d = tempDir(t);
  const llm = { version: 1, connections: [] };
  let calls = 0;
  const rename = (a, b) => { if (calls++ === 0) throw err("EPERM"); renameSync(a, b); };
  saveLlm(d, llm, { rename, sleep: noSleep });
  assert.equal(calls, 2);
  assert.deepEqual(readdirSync(d), ["llm.json"]);
  assert.deepEqual(loadLlm(d), llm);
});

test("saveLlm: 끝까지 실패하면 오류를 던지고 llm.json.*.tmp 를 남기지 않는다", (t) => {
  const d = tempDir(t);
  assert.throws(() => saveLlm(d, { version: 1, connections: [] }, { rename: flaky(Infinity, "EBUSY").rename, sleep: noSleep }), { code: "EBUSY" });
  assert.deepEqual(readdirSync(d), []);
});

test("saveLlm: 오류가 없으면 llm.json 을 쓰고 읽을 수 있다", (t) => {
  const d = tempDir(t);
  saveLlm(d, { version: 1, connections: [] });
  assert.deepEqual(readdirSync(d), ["llm.json"]);
  assert.deepEqual(loadLlm(d), { version: 1, connections: [] });
});

// ---------------------------------------------------------------- installOptional / moveDir
const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
const winOnly = { skip: process.platform !== "win32" || !existsSync(tar) };

/** sqlcl 압축 파일처럼 보이는 작은 zip (sqlcl/bin/sql) 을 temp 에 만든다 */
function makeSqlclZip(d) {
  const src = join(d, "zipsrc", "sqlcl", "bin");
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, "sql"), "echo");
  const zip = join(d, "sqlcl-test.zip");
  const r = spawnSync(tar, ["-a", "-cf", zip, "-C", join(d, "zipsrc"), "sqlcl"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return zip;
}

test("moveDir: 이름 바꾸기가 끝까지 EPERM 이면 폴더를 복사해 옮기고, 원본은 두고, 복사 표식은 남기지 않는다", (t) => {
  const d = tempDir(t);
  mkdirSync(join(d, "src", "sub"), { recursive: true });
  writeFileSync(join(d, "src", "sub", "f.txt"), "hi");
  moveDir(join(d, "src"), join(d, "dest"), "SQLcl", { rename: flaky(Infinity, "EPERM").rename, tries: 3, sleep: noSleep });
  assert.equal(readFileSync(join(d, "dest", "sub", "f.txt"), "utf8"), "hi");
  assert.equal(readFileSync(join(d, "src", "sub", "f.txt"), "utf8"), "hi");
  assert.equal(existsSync(join(d, "dest", PARTIAL_MARK)), false);
});

test("moveDir: 잠금이 아닌 복사 오류(ENOENT)는 안내 문구 없이 그대로 던지고 덜 복사된 폴더를 남기지 않는다", (t) => {
  const d = tempDir(t);
  assert.throws(
    () => moveDir(join(d, "none"), join(d, "dest"), "SQLcl", { rename: flaky(Infinity, "EBUSY").rename, tries: 2, sleep: noSleep }),
    (e) => e.code === "ENOENT" && e.why === undefined && !/옮기지 못했습니다/.test(e.message),
  );
  assert.equal(existsSync(join(d, "dest")), false);
});

test("moveDir: 잠금이 아닌 이름 바꾸기 오류(ENOSPC)는 복사로 넘어가지 않고 그대로 던진다", (t) => {
  const d = tempDir(t);
  assert.throws(() => moveDir("a", join(d, "b"), "SQLcl", { rename: flaky(Infinity, "ENOSPC").rename, sleep: noSleep }), { code: "ENOSPC" });
  assert.equal(existsSync(join(d, "b")), false);
});

test("isInstalled: 복사 표식이 있으면 확인 파일이 이미 복사됐어도 설치되지 않은 것이다", (t) => {
  const d = tempDir(t);
  mkdirSync(join(d, "runtime", "sqlcl", "bin"), { recursive: true });
  writeFileSync(join(d, "runtime", "sqlcl", "bin", "sql"), "x");
  assert.equal(isInstalled("sqlcl", d), true);
  writeFileSync(join(d, "runtime", "sqlcl", PARTIAL_MARK), "");
  assert.equal(isInstalled("sqlcl", d), false);
});

test("explainError: 잠금 때문에 옮기지 못한 오류는 TUI 에서도 같은 원인 · 해결 방법을 보인다", winOnly, (t) => {
  const d = tempDir(t);
  const zip = makeSqlclZip(d);
  const root = join(d, "root");
  mkdirSync(join(root, "runtime", "sqlcl", "bin"), { recursive: true });
  writeFileSync(join(root, "runtime", "sqlcl", "bin", "sql"), "old");
  let err;
  try { installOptional("sqlcl", zip, root, { rename: flaky(Infinity, "EBUSY").rename, tries: 2, sleep: noSleep }); } catch (e) { err = e; }
  assert.ok(err, "던져야 한다");
  const why = "기존 Oracle SQLcl 폴더를 치우지 못했습니다 (EBUSY)";
  const fix = "다른 프로그램(보안 프로그램 등)이 파일을 사용하는 중일 수 있습니다. 잠시 뒤 다시 설치하세요";
  assert.deepEqual(explainError(err), { cause: why, fix });
  assert.equal(err.message, `${why}: ${fix}`);
  // 옛 설치는 그대로 있다
  assert.equal(readFileSync(join(root, "runtime", "sqlcl", "bin", "sql"), "utf8"), "old");
  assert.deepEqual(readdirSync(join(root, "runtime")), ["sqlcl"]);
});

test("installOptional: 이름 바꾸기가 계속 EPERM 이어도 복사로 설치되고 .oxy-tmp 가 남지 않는다", winOnly, (t) => {
  const d = tempDir(t);
  const zip = makeSqlclZip(d);
  const root = join(d, "root");
  mkdirSync(root, { recursive: true });
  installOptional("sqlcl", zip, root, { rename: flaky(Infinity, "EPERM").rename, tries: 3, sleep: noSleep });
  assert.equal(isInstalled("sqlcl", root), true);
  assert.deepEqual(readdirSync(root).filter((n) => n.startsWith(".oxy-tmp")), []);
});

test("installOptional: 오류가 없으면 이전과 같이 설치된다", winOnly, (t) => {
  const d = tempDir(t);
  const zip = makeSqlclZip(d);
  const root = join(d, "root");
  mkdirSync(root, { recursive: true });
  installOptional("sqlcl", zip, root);
  assert.equal(isInstalled("sqlcl", root), true);
  assert.deepEqual(readdirSync(root).filter((n) => n.startsWith(".oxy-tmp")), []);
});

test("installOptional: 설치돼 있던 폴더를 바꿔 넣고, 치운 옛 폴더와 이전 실행의 임시 폴더를 남기지 않는다", winOnly, (t) => {
  const d = tempDir(t);
  const zip = makeSqlclZip(d);
  const root = join(d, "root");
  mkdirSync(join(root, "runtime", "sqlcl", "bin"), { recursive: true });
  writeFileSync(join(root, "runtime", "sqlcl", "old-only.txt"), "old");
  writeFileSync(join(root, "runtime", "sqlcl", "bin", "sql"), "old");
  mkdirSync(join(root, ".oxy-tmp-sqlcl-1"), { recursive: true });
  mkdirSync(join(root, "runtime", "sqlcl.oxy-old-1"), { recursive: true });
  installOptional("sqlcl", zip, root);
  assert.equal(isInstalled("sqlcl", root), true);
  assert.equal(existsSync(join(root, "runtime", "sqlcl", "old-only.txt")), false);
  assert.deepEqual(readdirSync(join(root, "runtime")), ["sqlcl"]);
  assert.deepEqual(readdirSync(root).filter((n) => n.startsWith(".oxy-tmp")), []);
});

// ---------------------------------------------------------------- 복사 대체 경로의 실패 분기
const FIX = "다른 프로그램(보안 프로그램 등)이 파일을 사용하는 중일 수 있습니다. 잠시 뒤 다시 설치하세요";
const busy = (code) => () => { throw err(code); };
/** src 폴더에 bin/sql (확인 파일) 과 lib/a.jar 를 둔다 */
function makeSrc(d) {
  mkdirSync(join(d, "src", "bin"), { recursive: true });
  mkdirSync(join(d, "src", "lib"), { recursive: true });
  writeFileSync(join(d, "src", "bin", "sql"), "new");
  writeFileSync(join(d, "src", "lib", "a.jar"), "jar");
  return join(d, "src");
}

test("moveDir: 확인 파일은 맨 마지막에 복사하고, 그 복사가 잠금으로 막히면 확인 파일도 남지 않고 안내 오류를 던진다", (t) => {
  const d = tempDir(t);
  const src = makeSrc(d);
  const dest = join(d, "dest");
  let n = 0;
  const cp = (a, b, o) => {
    if (++n === 1) { cpSync(a, b, o); assert.equal(existsSync(join(dest, "bin", "sql")), false, "확인 파일보다 먼저 나머지를 복사한다"); return; }
    writeFileSync(join(dest, "bin", "sql"), "partial");
    throw err("EBUSY");
  };
  let e;
  try { moveDir(src, dest, "SQLcl", { checkRel: join("bin", "sql"), rename: busy("EPERM"), tries: 2, sleep: noSleep, cp }); } catch (x) { e = x; }
  assert.ok(e);
  assert.equal(n, 2);
  assert.deepEqual(explainError(e), { cause: "SQLcl 폴더를 옮기지 못했습니다 (EBUSY)", fix: FIX });
  assert.equal(existsSync(join(dest, "bin", "sql")), false);
  assert.equal(existsSync(dest), false); // 폴더째 지워져 표식도 없다
  assert.equal(readFileSync(join(src, "bin", "sql"), "utf8"), "new");
});

test("moveDir: 표식을 못 지우면 복사를 마무리하지 못했다는 안내 오류를 던지고 확인 파일을 남기지 않는다", (t) => {
  const d = tempDir(t);
  const src = makeSrc(d);
  const dest = join(d, "dest");
  const opts = { checkRel: join("bin", "sql"), rename: busy("EPERM"), tries: 2, sleep: noSleep };
  let e;
  try { moveDir(src, dest, "SQLcl", { ...opts, rm: busy("EPERM") }); } catch (x) { e = x; }
  assert.deepEqual(explainError(e), { cause: "SQLcl 복사를 마무리하지 못했습니다 (EPERM)", fix: FIX });
  assert.equal(existsSync(join(dest, "bin", "sql")), false);
  // 잠금이 아닌 오류는 안내 문구 없이 그대로
  assert.throws(() => moveDir(src, dest, "SQLcl", { ...opts, rm: busy("ENOENT") }), (x) => x.code === "ENOENT" && x.why === undefined);
});

test("installOptional: 새 설치가 실패하면 치워 둔 옛 설치를 제자리에 돌려놓는다", winOnly, (t) => {
  const d = tempDir(t);
  const zip = makeSqlclZip(d);
  const root = join(d, "root");
  mkdirSync(join(root, "runtime", "sqlcl", "bin"), { recursive: true });
  writeFileSync(join(root, "runtime", "sqlcl", "bin", "sql"), "old");
  // 옛 폴더를 치우는 이름 바꾸기는 되고, 풀어 둔 새 폴더를 옮기는 것만 막힌다
  const rename = (a, b) => { if (a.includes(".oxy-tmp-")) throw err("EPERM"); renameSync(a, b); };
  assert.throws(() => installOptional("sqlcl", zip, root, { rename, tries: 2, sleep: noSleep, cp: busy("EBUSY") }),
    (e) => e.why === "Oracle SQLcl 폴더를 옮기지 못했습니다 (EBUSY)" && e.fix === FIX);
  assert.equal(readFileSync(join(root, "runtime", "sqlcl", "bin", "sql"), "utf8"), "old");
  assert.equal(isInstalled("sqlcl", root), true);
  assert.deepEqual(readdirSync(join(root, "runtime")), ["sqlcl"]);
});

test("installOptional: 옛 설치를 돌려놓지 못하면 옆에 남기고 다음 실행도 지우지 않는다", winOnly, (t) => {
  const d = tempDir(t);
  const zip = makeSqlclZip(d);
  const root = join(d, "root");
  mkdirSync(join(root, "runtime", "sqlcl", "bin"), { recursive: true });
  writeFileSync(join(root, "runtime", "sqlcl", "bin", "sql"), "old");
  let renames = 0;
  const rename = (a, b) => { if (renames++ === 0) renameSync(a, b); else throw err("EPERM"); }; // 처음(옛 폴더 치우기)만 된다
  const run = () => assert.throws(() => installOptional("sqlcl", zip, root, { rename, tries: 2, sleep: noSleep, cp: busy("EBUSY") }));
  run();
  const aside = readdirSync(join(root, "runtime")).filter((n) => n.includes(".oxy-old-"));
  assert.equal(aside.length, 1);
  run(); // dest 가 없는 채로 다시 실행해도 치워 둔 옛 설치를 지우지 않는다
  assert.equal(readFileSync(join(root, "runtime", aside[0], "bin", "sql"), "utf8"), "old");
});

test("moveDir: 확인 파일을 제자리로 옮기는 이름 바꾸기가 잠금으로 막히면 확인 파일 이름의 파일이 없다", (t) => {
  const d = tempDir(t);
  const src = makeSrc(d);
  const dest = join(d, "dest");
  let seen = null;
  const renamePart = (a, b) => { seen = [a, b]; assert.equal(readFileSync(a, "utf8"), "new"); assert.equal(existsSync(b), false); throw err("EPERM"); };
  assert.throws(() => moveDir(src, dest, "SQLcl", { checkRel: join("bin", "sql"), rename: busy("EPERM"), renamePart, tries: 2, sleep: noSleep }),
    (e) => e.why === "SQLcl 폴더를 옮기지 못했습니다 (EPERM)" && e.fix === FIX);
  assert.ok(seen[0].endsWith(".oxy-part") && seen[1] === join(dest, "bin", "sql"));
  assert.equal(existsSync(join(dest, "bin", "sql")), false);
  assert.equal(existsSync(dest), false);
});

test("installOptional: 복사 도중 끊겨 표식이 남은 dest 와 치워 둔 옛 설치가 있으면 옛 설치를 되돌려 놓고 지우지 않는다", winOnly, (t) => {
  const d = tempDir(t);
  const zip = makeSqlclZip(d);
  const root = join(d, "root");
  const rt = join(root, "runtime");
  mkdirSync(join(rt, "sqlcl", "bin"), { recursive: true });
  writeFileSync(join(rt, "sqlcl", "bin", "sql"), "partial");
  writeFileSync(join(rt, "sqlcl", PARTIAL_MARK), "");
  mkdirSync(join(rt, "sqlcl.oxy-old-1", "bin"), { recursive: true });
  writeFileSync(join(rt, "sqlcl.oxy-old-1", "bin", "sql"), "old");
  // 이번 설치는 막혀서 실패한다 → 끝났을 때 dest 는 되돌려 놓은 옛 설치여야 한다
  const rename = (a, b) => { if (a.includes(".oxy-tmp-")) throw err("EPERM"); renameSync(a, b); };
  assert.throws(() => installOptional("sqlcl", zip, root, { rename, tries: 2, sleep: noSleep, cp: busy("EBUSY") }));
  assert.equal(readFileSync(join(rt, "sqlcl", "bin", "sql"), "utf8"), "old");
  assert.equal(existsSync(join(rt, "sqlcl", PARTIAL_MARK)), false);
  assert.deepEqual(readdirSync(rt), ["sqlcl"]);
});

test("installOptional: 압축 파일에 확인 파일이 없으면 옛 설치를 건드리지 않고 오류를 던진다", winOnly, (t) => {
  const d = tempDir(t);
  const srcDir = join(d, "zipsrc", "sqlcl");
  mkdirSync(srcDir, { recursive: true });
  writeFileSync(join(srcDir, "readme.txt"), "x");
  const zip = join(d, "wrong.zip");
  assert.equal(spawnSync(tar, ["-a", "-cf", zip, "-C", join(d, "zipsrc"), "sqlcl"]).status, 0);
  const root = join(d, "root");
  mkdirSync(join(root, "runtime", "sqlcl", "bin"), { recursive: true });
  writeFileSync(join(root, "runtime", "sqlcl", "bin", "sql"), "old");
  assert.throws(() => installOptional("sqlcl", zip, root), /압축 파일 안에 sqlcl\/bin\/sql 파일이 없습니다/);
  assert.equal(readFileSync(join(root, "runtime", "sqlcl", "bin", "sql"), "utf8"), "old");
  assert.deepEqual(readdirSync(join(root, "runtime")), ["sqlcl"]);
  assert.deepEqual(readdirSync(root).filter((n) => n.startsWith(".oxy-tmp")), []);
});

// ---------------------------------------------------------------- settleAside (installOptional 첫머리에서 돈다)
/** 확인 파일이 없는 압축 파일: installOptional 이 settleAside 뒤 바로 던지므로 정리 결과만 남는다 */
function makeWrongZip(d) {
  mkdirSync(join(d, "wrongsrc", "sqlcl"), { recursive: true });
  writeFileSync(join(d, "wrongsrc", "sqlcl", "readme.txt"), "x");
  const zip = join(d, "wrong.zip");
  assert.equal(spawnSync(tar, ["-a", "-cf", zip, "-C", join(d, "wrongsrc"), "sqlcl"]).status, 0);
  return zip;
}
/** runtime/<name> 폴더. body: 확인 파일 내용 (null 이면 확인 파일 없음), mark: 복사 표식 */
function putDir(rt, name, body, mark = false) {
  mkdirSync(join(rt, name, "bin"), { recursive: true });
  if (body !== null) writeFileSync(join(rt, name, "bin", "sql"), body);
  if (mark) writeFileSync(join(rt, name, PARTIAL_MARK), "");
}
const settle = (d, opts) => { try { installOptional("sqlcl", makeWrongZip(d), join(d, "root"), opts); } catch { /* 엉뚱한 압축 파일이라 던진다 */ } };

test("settleAside: dest 가 없고 치워 둔 옛 설치만 있으면 제자리로 돌려놓는다", winOnly, (t) => {
  const d = tempDir(t);
  const rt = join(d, "root", "runtime");
  putDir(rt, "sqlcl.oxy-old-5", "old");
  settle(d);
  assert.equal(readFileSync(join(rt, "sqlcl", "bin", "sql"), "utf8"), "old");
  assert.deepEqual(readdirSync(rt), ["sqlcl"]);
});

test("settleAside: 옛 설치가 여럿이면 온전한 것을 고르고, 수정 시각은 온전한 것끼리만 가른다", winOnly, (t) => {
  const d = tempDir(t);
  const rt = join(d, "root", "runtime");
  putDir(rt, "sqlcl.oxy-old-1", null);          // 불완전 (가장 최근)
  putDir(rt, "sqlcl.oxy-old-2", "two");         // 온전, 더 오래됨
  putDir(rt, "sqlcl.oxy-old-3", "three", true); // 표식이 있어 불완전
  putDir(rt, "sqlcl.oxy-old-4", "four");        // 온전, 가장 오래됨
  const at = (n, sec) => utimesSync(join(rt, n), sec, sec);
  at("sqlcl.oxy-old-1", 4000); at("sqlcl.oxy-old-2", 3000); at("sqlcl.oxy-old-3", 5000); at("sqlcl.oxy-old-4", 1000);
  settle(d);
  assert.equal(readFileSync(join(rt, "sqlcl", "bin", "sql"), "utf8"), "two");
  assert.deepEqual(readdirSync(rt).sort(), ["sqlcl", "sqlcl.oxy-old-1", "sqlcl.oxy-old-3", "sqlcl.oxy-old-4"]);
});

test("settleAside: 표식이 있는 dest 는 지우고 온전한 옛 설치를 돌려놓는다 (확인 파일만 남지 않는다)", winOnly, (t) => {
  const d = tempDir(t);
  const rt = join(d, "root", "runtime");
  putDir(rt, "sqlcl", "partial", true);
  putDir(rt, "sqlcl.oxy-old-1", "old");
  settle(d);
  assert.equal(readFileSync(join(rt, "sqlcl", "bin", "sql"), "utf8"), "old");
  assert.equal(existsSync(join(rt, "sqlcl", PARTIAL_MARK)), false);
  assert.deepEqual(readdirSync(rt), ["sqlcl"]);
});

test("settleAside: 돌려놓지 못하면 dest 도 옛 설치도 그대로 두고 아무것도 지우지 않는다", winOnly, (t) => {
  const d = tempDir(t);
  const rt = join(d, "root", "runtime");
  putDir(rt, "sqlcl.oxy-old-1", "old");
  settle(d, { rename: busy("EPERM"), tries: 2, sleep: noSleep });
  assert.equal(existsSync(join(rt, "sqlcl")), false);
  assert.equal(readFileSync(join(rt, "sqlcl.oxy-old-1", "bin", "sql"), "utf8"), "old");
});

test("settleAside: 표식 없는 불완전한 dest 는 건드리지 않고 옛 설치도 그대로 둔다", winOnly, (t) => {
  const d = tempDir(t);
  const rt = join(d, "root", "runtime");
  putDir(rt, "sqlcl", null);
  putDir(rt, "sqlcl.oxy-old-1", "old");
  settle(d);
  assert.equal(existsSync(join(rt, "sqlcl", "bin", "sql")), false);
  assert.equal(readFileSync(join(rt, "sqlcl.oxy-old-1", "bin", "sql"), "utf8"), "old");
});

test("settleAside: dest 가 온전하면 치워 둔 옛 설치를 모두 지운다", winOnly, (t) => {
  const d = tempDir(t);
  const rt = join(d, "root", "runtime");
  putDir(rt, "sqlcl", "cur");
  putDir(rt, "sqlcl.oxy-old-1", "old");
  putDir(rt, "sqlcl.oxy-old-2", null);
  settle(d);
  assert.deepEqual(readdirSync(rt), ["sqlcl"]);
  assert.equal(readFileSync(join(rt, "sqlcl", "bin", "sql"), "utf8"), "cur");
});
