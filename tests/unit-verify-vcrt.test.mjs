// scripts/vcrt.sh 의 VC++ 런타임 점검 (README 준비물 · 선택 도구 ast-grep, hurl, obscura)
//   node --test tests/unit-verify-vcrt.test.mjs
// 임시 OXY_HOME · SYSTEMROOT 에서 vcrt.sh 만 source 하므로 저장소의 bin/ 이나 이 PC 의 System32 에 기대지 않는다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "vcrt.sh");

// layout: { "<temp 기준 상대 폴더>": [DLL 이름...] }. 점검 결과(없는 DLL 문자열)를 돌려준다.
function missing(label, layout) {
  const tmp = mkdtempSync(join(tmpdir(), "oxy-vcrt-"));
  try {
    for (const dir of ["home/bin", "win/System32", "win/Sysnative"]) mkdirSync(join(tmp, dir), { recursive: true });
    for (const [dir, dlls] of Object.entries(layout)) for (const dll of dlls) writeFileSync(join(tmp, dir, dll), "");
    const r = spawnSync("bash", ["-c", 'source "$1"; vcrt_missing "$2"', "_", script, label], {
      env: { ...process.env, OXY_HOME: join(tmp, "home"), SYSTEMROOT: join(tmp, "win") },
      encoding: "utf8",
      timeout: 20000,
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const BOTH = ["VCRUNTIME140.dll", "VCRUNTIME140_1.dll"];

test("VC++ 점검: 어디에도 DLL 이 없으면 도구마다 필요한 DLL 이름을 알린다", () => {
  assert.equal(missing("hurl", {}), "VCRUNTIME140.dll");
  assert.equal(missing("ast-grep", {}), "VCRUNTIME140.dll");
  assert.equal(missing("obscura", {}), "VCRUNTIME140.dll, VCRUNTIME140_1.dll");
});

test("VC++ 점검: 시스템 폴더 · 번들 bin/ · Sysnative 어디든 있으면 통과한다", () => {
  assert.equal(missing("obscura", { "win/System32": BOTH }), "");
  assert.equal(missing("obscura", { "home/bin": BOTH }), "");
  assert.equal(missing("obscura", { "win/Sysnative": BOTH }), "");
});

test("VC++ 점검: obscura 는 둘 중 없는 DLL 만 알린다", () => {
  assert.equal(missing("obscura", { "win/System32": ["VCRUNTIME140.dll"] }), "VCRUNTIME140_1.dll");
});

test("VC++ 점검: 표에 없는 도구는 점검하지 않는다", () => {
  assert.equal(missing("just", {}), "");
});

// 대소문자를 가리지 않는 것은 Windows 파일 시스템의 성질이다 (Linux 에서는 다른 파일)
test("VC++ 점검: 소문자 DLL 이름도 찾는다", { skip: process.platform === "win32" ? false : "대소문자를 가리는 파일 시스템" }, () => {
  assert.equal(missing("obscura", { "win/System32": ["vcruntime140.dll", "vcruntime140_1.dll"] }), "");
});
