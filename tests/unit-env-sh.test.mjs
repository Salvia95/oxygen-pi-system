// env.sh 가 OXY_NETWORK 에 맞춰 npm 의 오프라인 환경변수를 정한다 (oxy.env 를 source 한 뒤에).
//   node --test tests/unit-env-sh.test.mjs
// 임시 폴더에 env.sh 만 복사한 가짜 OXY_HOME 에서 돌린다. 저장소의 agent/oxy.env 나 실제 설치본은 읽지 않는다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { normNetwork } from "../installer/prompt-snapshots.mjs";
import { parseEnv } from "../scripts/render-config.mjs";

const ENV_SH = join(dirname(fileURLToPath(import.meta.url)), "..", "env.sh");

/** oxyEnv: 가짜 agent/oxy.env 내용 (null 이면 파일 없음). → env.sh 를 source 한 셸이 본 npm_config_offline */
function offlineWith(oxyEnv, inherited = {}) {
  const home = mkdtempSync(join(tmpdir(), "oxy-envsh-"));
  try {
    copyFileSync(ENV_SH, join(home, "env.sh"));
    if (oxyEnv !== null) { mkdirSync(join(home, "agent")); writeFileSync(join(home, "agent", "oxy.env"), oxyEnv); }
    const env = { ...process.env, ...inherited };
    delete env.OXY_NETWORK; delete env.npm_config_offline;
    Object.assign(env, inherited);
    const r = spawnSync("bash", ["-c", `source "${home.replace(/\\/g, "/")}/env.sh" >/dev/null 2>&1; printf '%s' "$npm_config_offline"`], { encoding: "utf8", env });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  } finally { rmSync(home, { recursive: true, force: true }); }
}

test("env.sh: OXY_NETWORK=open 이면 npm 을 오프라인으로 두지 않고 (false), 그 밖에는 모두 오프라인 (true)", () => {
  assert.equal(offlineWith("OXY_NETWORK=open\n"), "false");
  assert.equal(offlineWith("OXY_NETWORK=closed\n"), "true");
  assert.equal(offlineWith(""), "true", "설정이 없으면 closed");
  assert.equal(offlineWith(null), "true", "oxy.env 가 없어도 closed");
  for (const v of ["bogus", "yes", "1", "true", "opne"]) assert.equal(offlineWith(`OXY_NETWORK=${v}\n`), "true", v);
});

test("env.sh: OXY_NETWORK 읽기는 installer 의 normNetwork 와 같다 (대소문자 · 앞뒤 공백 · 따옴표 · export · 뒤의 주석)", () => {
  for (const [line, want] of [
    ["OXY_NETWORK=OPEN", "open"], ["OXY_NETWORK=' Open '", "open"], ['OXY_NETWORK="open"', "open"], ["export OXY_NETWORK=open", "open"],
    ["OXY_NETWORK=open # 인터넷 있음", "open"], ["OXY_NETWORK=open\r", "open"], ["OXY_NETWORK=' closed '", "closed"], ["OXY_NETWORK=open2", "closed"],
  ]) {
    assert.equal(normNetwork(parseEnv(line).OXY_NETWORK), want, `parseEnv + normNetwork ${line}`);
    assert.equal(offlineWith(`${line}\n`), want === "open" ? "false" : "true", line);
  }
});

test("env.sh: 셸이 이미 OXY_NETWORK 를 갖고 있고 oxy.env 에 없으면 그 값을 따른다", () => {
  assert.equal(offlineWith("", { OXY_NETWORK: "open" }), "false");
  assert.equal(offlineWith("", { OXY_NETWORK: "closed" }), "true");
});
