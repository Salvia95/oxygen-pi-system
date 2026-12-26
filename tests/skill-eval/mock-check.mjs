// 구성 옵션(--as · --prompt · --flow)을 실제 pi + mock 서버로 확인한다 (실제 모델 · 키 없음, 1분쯤).
//   ./runtime/node/node.exe tests/skill-eval/mock-check.mjs      FAIL 이 있으면 종료코드 1
// 확인: 기본(before · after)은 oxy-flow 를 끄고 덮어쓰지 않음 · 구성은 덮어쓴 문구와 skill 이 pi 가 만든 요청에 실림 · 기록에 flow 와 해시 · 다른 구성은 건너뛰지 않음
// 저장소의 agent/llm.json · secrets.json · oxy.env 를 읽지 않고, 요청 파일과 기록도 임시 폴더에 쓴다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promptHashes } from "../scenario-eval/prompt-set.mjs";

const E = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(E, "../..");
const PORT = 18963, tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oxy-skill-check-")), as = `check-${process.pid}`, snapshot = path.join(os.tmpdir(), "oxy-skill-eval", as);
const put = (rel, t) => { const p = path.join(tmp, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); return p; };
put("llm/llm.json", JSON.stringify({ version: 1, connections: [{ id: "mock", kind: "anthropic", name: "Mock", baseUrl: "http://127.0.0.1:1", models: [{ id: "claude-haiku-5-5", contextWindow: 128000, maxOutput: 16384 }] }], main: { connection: "mock", model: "claude-haiku-5-5", thinking: "low" } }));
const site = put("site.txt", "OXY_CONTEXT_WINDOW=131072\n"), over = path.join(tmp, "prompt"), out = path.join(tmp, "out"), results = path.join(tmp, "results.json");
put("prompt/SYSTEM.md", "OVERLAY-SYSTEM-MARK\n");
put("prompt/AGENTS.md", "OVERLAY-AGENTS-MARK\n");
put("prompt/skill-library/find-code/SKILL.md", "---\nname: find-code\ndescription: OVERLAY-SKILL-MARK\n---\n\nbody\n");

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(OXY_|PI_|SKILL_EVAL_)/.test(k) && k.toUpperCase() !== "PATH"));
Object.assign(env, { PATH: [...["wrappers", "bin", "runtime/node"].map((d) => path.join(ROOT, d)), process.env.PATH ?? process.env.Path].join(path.delimiter), OXY_HOME: ROOT, OXY_NODE: process.execPath,
  OXY_PI_CLI: path.join(ROOT, "vendor/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" });
let bad = 0;
const chk = (name, ok, more = "") => { console.log(`  ${ok ? "PASS" : "FAIL"} ${name}${ok || !more ? "" : ` — ${more}`}`); if (!ok) bad++; };
const node = (args, extra = {}) => { const r = spawnSync(process.execPath, ["--no-warnings", ...args], { cwd: ROOT, env: { ...env, ...extra }, encoding: "utf8", timeout: 200000 }); return { code: r.status, out: r.stdout + r.stderr }; };
const captureWith = (extra, ...a) => node([path.join(E, "capture-claude.mjs"), path.join(tmp, "llm"), "mock/claude-haiku-5-5:low", "--out", out, "--env-from", site, ...a], extra);
const capture = (...a) => captureWith({}, ...a);
const request = (v) => { const b = JSON.parse(fs.readFileSync(path.join(out, `${v}-claude-request.json`), "utf8")); return { ...b, sys: typeof b.system === "string" ? b.system : b.system.map((x) => x.text ?? "").join(""), names: b.tools.map((t) => t.name) }; };
const evaluate = () => node([path.join(E, "eval.mjs"), results, "--all", `${as}-r1=${path.join(out, `${as}-claude-request.json`)}`], { OXY_VLLM_BASE_URL: `http://127.0.0.1:${PORT}/v1`, OXY_VLLM_API_KEY: "k", OXY_MODEL_CODER: "mock-model" });
const rows = () => JSON.parse(fs.readFileSync(results, "utf8"));

const mock = spawn(process.execPath, [path.join(ROOT, "tests/mock-vllm.mjs"), String(PORT), path.join(tmp, "requests.jsonl")], { env, stdio: "ignore" });
try {
  console.log("[기본: before · after]");
  const d = captureWith({ OXY_PROMPT_TRIM: "off" });
  chk("두 요청을 잡음", d.code === 0, d.out.slice(-500));
  const b = request("before"), agents = fs.readFileSync(path.join(ROOT, "agent/AGENTS.md"), "utf8").replace(/\r/g, "").trim();
  chk("저장소의 AGENTS.md 가 그대로 실리고 oxy-flow 도구는 없음", b.sys.includes(agents) && !b.names.some((n) => /^flow_/.test(n)));
  chk("저장소의 CLAUDE.md 가 실리지 않음 (임시 폴더에서 돈다)", (b.sys.match(/<project_instructions /g) ?? []).length === 1 && !b.sys.includes("Oxygen Pi System — a lightweight Windows coding agent"));
  chk("셸의 OXY_* 는 버림", /버린다: OXY_PROMPT_TRIM/.test(d.out) && !b.sys.includes("Additional docs:"));
  chk("__meta: flow off · 코드 해시 · 저장소 파일의 해시", b.__meta.flow === "off" && /^[0-9a-f]{12}$/.test(b.__meta.code) && b.__meta.prompts["AGENTS.md"] === promptHashes(path.join(ROOT, "agent"))["AGENTS.md"] && !b.__meta.overlay);
  chk("after 는 후보 description 만 다름", request("after").sys !== b.sys && request("after").sys.includes(agents));

  console.log("[구성: --as · --prompt · --flow on]");
  const c = capture("--as", as, "--prompt", over, "--flow", "on");
  chk("요청을 잡음", c.code === 0, c.out.slice(-500));
  const r = request(as);
  chk("덮어쓴 SYSTEM.md · AGENTS.md · skill 이 실림", ["OVERLAY-SYSTEM-MARK", "OVERLAY-AGENTS-MARK", "OVERLAY-SKILL-MARK"].every((m) => r.sys.includes(m)));
  chk("저장소의 AGENTS.md · CLAUDE.md 는 없음", !r.sys.includes("Which tool for common actions") && (r.sys.match(/<project_instructions /g) ?? []).length === 1);
  chk("oxy-flow 도구가 선언됨", r.names.includes("flow_plan"));
  chk("__meta: 실제로 읽은 파일의 해시", r.__meta.flow === "on" && JSON.stringify(r.__meta.prompts) === JSON.stringify(promptHashes(path.join(snapshot, "agent"))) && Boolean(r.__meta.prompts["SYSTEM.md"]));
  chk("--as 없이는 거절 (예전 기록과 섞이지 않게)", capture("--prompt", over).code === 2 && capture("--flow", "on").code === 2 && capture("--as", "before", "--flow", "on").code === 2 && capture("--baseline").code === 2);
  const sw = capture("--as", `${as}-e`, "--prompt", over, "--flow", "on", "--set", "OXY_SUBAGENT_RESUME=on"), rs = request(`${as}-e`), sub = (x) => JSON.stringify(x.tools.find((t) => t.name === "subagent"));
  chk("--set 스위치가 pi 의 요청과 __meta 에 남음", sw.code === 0 && rs.__meta.env.OXY_SUBAGENT_RESUME === "on" && sub(rs).includes("resume") && !sub(r).includes("resume"), sw.out.slice(-300));
  put("stray/CLAUDE.md", "stray\n");
  const st = path.join(tmp, "stray"), s = captureWith({ TEMP: st, TMP: st, TMPDIR: st }, "--as", as);
  chk("임시 폴더 위에 CLAUDE.md 가 있으면 멈춤", s.code === 1 && /다른 지침이 섞임/.test(s.out), s.out.slice(-300));

  console.log("[기록]");
  const e1 = evaluate();
  chk("36문장이 flow · prompts · model 과 함께 기록됨", e1.code === 0 && rows().length === 36 && rows().every((x) => x.flow === "on" && x.prompts["SYSTEM.md"] === r.__meta.prompts["SYSTEM.md"] && x.model === "mock-model"), e1.out.slice(-400));
  const sent = fs.readFileSync(path.join(tmp, "requests.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).body);
  chk("보낸 본문에는 __meta 가 없고 덮어쓴 문구가 있음", sent.length === 36 && sent.every((x) => !("__meta" in x) && JSON.stringify(x).includes("OVERLAY-SYSTEM-MARK")));
  evaluate();
  chk("같은 구성은 건너뜀", rows().length === 36);
  put("prompt/AGENTS.md", "OVERLAY-AGENTS-MARK-2\n");
  capture("--as", as, "--prompt", over, "--flow", "on");
  const e3 = evaluate();
  chk("문구가 바뀌면 알리고 다시 잼, 앞 기록은 남음", rows().length === 72 && /다시 잰다 \(AGENTS\.md [0-9a-f]{12} → [0-9a-f]{12}\)/.test(e3.out), e3.out.slice(0, 300));
  chk("표는 마지막 것만 셈", /전체 \d+\/36 /.test(e3.out), e3.out.slice(-300));
  fs.writeFileSync(results, JSON.stringify(rows().filter((x, i) => i < 36 || x.id <= 5)));   // 다시 재다가 멈춘 것처럼: 5문장만 새 문구
  const e4 = node([path.join(E, "eval.mjs"), results, "--all"], { OXY_VLLM_BASE_URL: "http://127.0.0.1:1/v1", OXY_VLLM_API_KEY: "k", OXY_MODEL_CODER: "mock-model" });
  chk("한 구성에 다른 문구가 섞이면 합계를 내지 않고 종료코드 1", e4.code === 1 && /판정하지 않음 — .*AGENTS\.md/.test(e4.out) && !/전체 \d+\/36/.test(e4.out), e4.out.slice(-300));
} finally {
  mock.kill();
  if (!bad) for (const d of [tmp, snapshot, `${snapshot}-e`]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); else console.log(`  남긴 자료: ${tmp} · ${snapshot}`);
}
console.log(bad ? `skill-eval 구성 확인 실패 ${bad} 건` : "skill-eval 구성 확인 통과");
process.exit(bad ? 1 : 0);
