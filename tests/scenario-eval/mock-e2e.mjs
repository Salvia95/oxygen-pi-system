// 시험 도구를 실제 pi + mock 서버로 끝까지 한 번 돌려 본다 (실제 모델 · 키 없음, 1 ~ 2분).
//   ./runtime/node/node.exe tests/scenario-eval/mock-e2e.mjs [port] [serve]      serve: 서버를 띄운 채 답을 마친 실행만 (메모리가 모자란 PC 에서 그 부분만). FAIL 이 있으면 종료코드 1
// 확인: 시간 한도로 끝낸 실행이 프로세스를 남기지 않음 · M4 의 첫 세션이 상한 · 429 로 끝난 경우 · 셸의 OXY_* 를 버림 · 위쪽 폴더의 지침 · 기준선 A 의 조건 · 출력 상한
//   · --prompt 덮어쓰기가 요청에 실림 · oxy-flow 켜고 끄기 · 기록의 flow · 프롬프트 해시 · 같은 구성은 건너뛰고 다른 구성은 알리고 다시 잼 · M4 의 끊기와 이어받기
// 저장소의 agent/llm.json · secrets.json · oxy.env 를 읽지 않는다: 연결은 임시 폴더의 mock 하나뿐이고 기록도 임시 파일에 쓴다.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, "../..");
const port = Number(process.argv[2] ?? 18961);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oxy-scn-e2e-"));
const label = `mock-e2e-${process.pid}`, results = path.join(tmp, "results.jsonl"), reqlog = path.join(tmp, "requests.jsonl"), over = path.join(tmp, "prompt");
const snapshot = path.join(os.tmpdir(), "oxy-scenario-eval", label);
const put = (p, t) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };
put(path.join(tmp, "llm/llm.json"), JSON.stringify({ version: 1, connections: [{ id: "mock", kind: "vllm", name: "Mock", baseUrl: `http://127.0.0.1:${port}/v1`, models: [{ id: "qwen3.6-coder-30b", contextWindow: 131072, maxOutput: 16384 }] }],
  main: { connection: "mock", model: "qwen3.6-coder-30b", thinking: "off" } }));
put(path.join(tmp, "site.txt"), "OXY_CONTEXT_WINDOW=131072\n");
put(path.join(over, "SYSTEM.md"), "OVERLAY-SYSTEM-MARK\n");
put(path.join(over, "AGENTS.md"), "OVERLAY-AGENTS-MARK\n");
put(path.join(over, "agents/scout.md"), "---\nname: scout\ndescription: overlay scout\ntools: read\n---\n\nOVERLAY-SCOUT\n");

put(path.join(over, "skill-library/find-code/SKILL.md"), "---\nname: find-code\ndescription: OVERLAY-SKILL-MARK\n---\n\nbody\n");

// 이 셸의 OXY_* (env.sh 가 읽은 사이트 설정)가 시험에 새지 않게 뺀다
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(OXY_|PI_)/.test(k) && k.toUpperCase() !== "PATH"));
Object.assign(env, { PATH: [...["wrappers", "bin", "runtime/node"].map((d) => path.join(ROOT, d)), process.env.PATH ?? process.env.Path].join(path.delimiter), OXY_HOME: ROOT, OXY_NODE: process.execPath,
  OXY_PI_CLI: path.join(ROOT, "vendor/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" });

let bad = 0;
const chk = (name, ok, more = "") => { console.log(`  ${ok ? "PASS" : "FAIL"} ${name}${ok || !more ? "" : ` — ${more}`}`); if (!ok) bad++; };
const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const text = (c) => (typeof c === "string" ? c : (c ?? []).map((p) => p.text ?? "").join(""));
const sys = (r) => r.body.messages.filter((m) => m.role === "system").map((m) => text(m.content)).join("\n");
/** 표식이 붙은 sleep 의 pid */
const sleepsOf = (mark) => spawnSync("powershell.exe", ["-NoProfile", "-Command", `Get-CimInstance Win32_Process -Filter "Name='sleep.exe'" | Where-Object { ($_.CommandLine -split '\\s+') -contains '${mark}' } | ForEach-Object { $_.ProcessId }`], { encoding: "utf8" }).stdout.split(/\s+/).filter(Boolean);
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex").slice(0, 12);
/** run.mjs 를 한 번 돌리고 → { code, out, err, rows: 새 기록, reqs: 새 요청 } */
const run = (...args) => runAs(label, {}, ...args);
const labels = new Set([label]);
function runAs(label, extra, ...args) {
  labels.add(label);
  const n = lines(results).length, q = lines(reqlog).length;
  const r = spawnSync(process.execPath, ["--no-warnings", path.join(HERE, "run.mjs"), label, "--suite", "mock", "--results", results, "--llm-from", path.join(tmp, "llm"), "--env-from", path.join(tmp, "site.txt"), "--pause", "0", ...args], { env: { ...env, ...extra }, encoding: "utf8", timeout: 240000 });
  return { code: r.status, out: r.stdout + r.stderr, err: r.stderr, rows: lines(results).slice(n), reqs: lines(reqlog).slice(q) };
}

const mock = spawn(process.execPath, [path.join(ROOT, "tests/mock-vllm.mjs"), String(port), reqlog], { env: { ...env, MOCK_CHILD_DELAY_MS: "700" }, stdio: "ignore" });
try {
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/v1/models`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

  if (process.platform === "win32") {
    console.log("[끝나지 않는 Job 을 띄운 채 답을 마침]");
    const mark = `936.${process.pid}`, t = runAs(`${label}-v`, { MOCK_MARK: mark }, "--only", "serve", "--run-min", "1.5"), rest = sleepsOf(mark), r = t.rows[0] ?? {};
    for (const id of rest) spawnSync("taskkill", ["/F", "/PID", id]);
    chk("기다리지 않고 끝내고, 그때의 답으로 판정하고, Job 의 프로세스가 남지 않음", r.pass === true && r.served === true && !r.timedOut && r.uses?.background?.n === 1 && rest.length === 0, `${JSON.stringify([r.pass, r.served, r.timedOut, r.seconds, rest])} ${t.out.slice(-300)}`);
  }
  if (process.argv[3] !== "serve") {
  console.log("[처음: --prompt, oxy-flow 켬]");
  const a = run("--prompt", over);
  const by = (id) => a.rows.find((r) => r.scenario === id) ?? {};
  chk("시나리오 3개가 기록됨", a.code === 0 && a.rows.length === 3, a.out.slice(-600));
  chk("요청에 덮어쓴 SYSTEM.md · AGENTS.md 가 실림", a.reqs.length > 0 && a.reqs.every((r) => sys(r).includes("OVERLAY-SYSTEM-MARK") && sys(r).includes("OVERLAY-AGENTS-MARK")));
  chk("원래 AGENTS.md 의 글은 없음", a.reqs.every((r) => !sys(r).includes("Which tool for common actions")));
  chk("덮어쓴 skill 의 description 이 요청에 실림", a.reqs.every((r) => sys(r).includes("OVERLAY-SKILL-MARK")));
  chk("기록에 flow=on 과 덮어쓴 파일의 해시", a.rows.every((r) => r.flow === "on" && r.prompts?.["SYSTEM.md"] === sha(path.join(over, "SYSTEM.md")) && r.prompts?.["AGENTS.md"] === sha(path.join(over, "AGENTS.md")) && r.prompts?.["agents/scout.md"] === sha(path.join(over, "agents/scout.md"))));
  chk("덮어쓰지 않은 역할 파일은 저장소의 것", a.rows[0]?.prompts?.["agents/worker.md"] === sha(path.join(ROOT, "agent/agents/worker.md")));
  chk("oxy-flow 도구가 선언됨", a.reqs.every((r) => r.body.tools.some((t) => t.function.name === "flow_plan")));
  chk("Task 판정: 계획 2개 · done 2개를 읽음", by("flow").tasks?.m2 === true && by("flow").tasks?.tasks === 2 && by("flow").tasks?.done === 2, JSON.stringify(by("flow").tasks));
  chk("확인하지 않은 done 이라 M3 은 실패", by("flow").tasks?.m3 === false && by("flow").tasks?.checked === 0);
  chk("도구 수: flow_* 5번", by("flow").uses?.flow?.n === 5, JSON.stringify(by("flow").uses));
  chk("background 결과가 온 것을 셈", by("job").pass === true && by("job").jobs?.started === 1 && by("job").jobs?.sleeps === 0, JSON.stringify(by("job").jobs));

  console.log("[M4: 끊고 새 세션에서 계속]");
  const go = a.reqs.filter((r) => r.body.messages.some((m) => m.role === "user" && text(m.content).includes("계속해줘")));
  const state = go[0]?.body.messages.map((m) => text(m.content)).find((t) => t.trimStart().startsWith("[oxy-flow] Task state")) ?? "";
  chk("부분 하나가 끝난 때에 끊김", by("cut").resume?.finished?.join() === "a" && by("cut").resume?.ok === true, JSON.stringify(by("cut").resume));
  chk("새 세션: 앞 대화는 없고 Task 상태가 들어감", go.length > 0 && !go[0].body.messages.some((m) => m.role === "assistant") && /p1 \[done\] Write a/.test(state) && /p2 \[(todo|doing)\] Write b/.test(state), state.slice(0, 300));

  console.log("[같은 label 다시]");
  const b = run();
  chk("같은 구성이면 모두 건너뜀 (요청 0)", b.code === 0 && b.rows.length === 0 && b.reqs.length === 0, b.out.slice(-300));
  const c = run("--flow", "off", "--only", "job");
  chk("flow 가 다르면 표준 오류로 알리고 다시 잼", c.rows.length === 1 && c.rows[0].flow === "off" && /! job: .*oxy-flow on → off/.test(c.err), c.out.slice(-300));
  chk("끄면 oxy-flow 도구가 없음", c.reqs.length > 0 && c.reqs.every((r) => !r.body.tools.some((t) => /^flow_/.test(t.function.name))));
  put(path.join(over, "AGENTS.md"), "OVERLAY-AGENTS-MARK-2\n");
  const d = run("--prompt", over, "--flow", "on", "--only", "job");
  chk("문구를 고치고 같은 스냅숏으로 재려 하면 멈춤 (종료코드 3, 요청 0)", d.code === 3 && d.reqs.length === 0 && /다른 프롬프트로 만들어졌다/.test(d.out), d.out.slice(-300));
  const e = run("--prompt", over, "--flow", "on", "--only", "job", "--rebuild");
  chk("--rebuild 뒤에는 해시가 달라 건너뛰지 않고 알림", e.rows.length === 1 && e.reqs.length > 0 && /! job: .*AGENTS\.md [0-9a-f]{12} → [0-9a-f]{12}/.test(e.out), e.out.slice(-300));

  console.log("[보고]");
  const rep = spawnSync(process.execPath, ["--no-warnings", path.join(HERE, "report.mjs"), "--task", label, "--results", results], { env, encoding: "utf8" });
  chk("다른 구성이 섞인 label 은 판정하지 않고 종료코드 1, 다른 파일의 해시를 적음", rep.status === 1 && rep.stdout === "" && /판정하지 않는다/.test(rep.stderr) && /AGENTS\.md [0-9a-f]{12} → [0-9a-f]{12}/.test(rep.stderr) && /oxy-flow on → off/.test(rep.stderr), (rep.stdout + rep.stderr).slice(0, 400));

  console.log("[기록의 구성 · 환경]");
  const first = a.rows[0] ?? {};
  chk("코드 해시 · 출력 상한 · 환경이 기록됨, 키 이름은 없음", /^[0-9a-f]{12}$/.test(first.code) && first.caps === "product" && first.env?.OXY_FLOW === "on" && first.env?.PI_OFFLINE === "1" && !("OXY_TOOL_OUTPUT_MAX_CHARS" in first.env) && !JSON.stringify(first.env).includes("INHERIT"), JSON.stringify(first.env));
  const g = runAs(`${label}-a`, { OXY_TOOL_OUTPUT_MAX_CHARS: "777", OXY_REPEAT_LIMIT: "1" }, "--baseline", "--only", "big");
  chk("--baseline: 저장소의 지금 문구로 잼", g.code === 0 && g.reqs.length > 0 && sys(g.reqs[0]).includes(fs.readFileSync(path.join(ROOT, "agent/AGENTS.md"), "utf8").trim().slice(0, 200)) && !g.rows[0]?.prompts["SYSTEM.md"], g.out.slice(-400));
  chk("셸의 OXY_* 는 버리고 이름을 알림", /버린다: OXY_REPEAT_LIMIT, OXY_TOOL_OUTPUT_MAX_CHARS/.test(g.err) && !("OXY_REPEAT_LIMIT" in (g.rows[0]?.env ?? {})), g.err.slice(0, 300));
  const h = runAs(`${label}-a`, {}, "--only", "big", "--caps", "groq");
  chk("출력 상한: 제품 기본값은 1만 자 이상, groq 는 5천 자 아래이고 기록에 남음", g.rows[0]?.toolOut > 10000 && h.rows[0]?.toolOut < 5000 && h.rows[0]?.env.OXY_READ_MAX_CHARS === "6000" && h.rows[0]?.caps === "groq", `${g.rows[0]?.toolOut} · ${h.rows[0]?.toolOut}`);
  const dry = (...x) => /caps=(\w+)/.exec(spawnSync(process.execPath, ["--no-warnings", path.join(HERE, "run.mjs"), "x", "--dry-run", ...x], { env, encoding: "utf8" }).stdout)?.[1];
  chk("예전 suite 를 그대로 돌릴 때만 예전 상한", dry("--suite", "base") === "groq" && dry("--suite", "base", "--flow", "on") === "product" && dry("--suite", "habit", "--prompt", over) === "product" && dry("--suite", "task") === "product");
  const bl = run("--baseline", "--only", "job");
  chk("--baseline 인데 agent 폴더에 SYSTEM.md 가 있으면 멈춤 (요청 0)", bl.code === 3 && bl.reqs.length === 0 && /SYSTEM\.md 가 있어 기준선 A/.test(bl.err), bl.out.slice(-300));
  put(path.join(tmp, "stray/CLAUDE.md"), "stray\n");
  const sr = runAs(`${label}-s`, { TEMP: path.join(tmp, "stray"), TMP: path.join(tmp, "stray"), TMPDIR: path.join(tmp, "stray") }, "--only", "job");
  chk("시험 폴더 위에 CLAUDE.md 가 있으면 요청 전에 멈춤", sr.code === 3 && sr.reqs.length === 0 && /CLAUDE\.md/.test(sr.err), sr.out.slice(-300));

  const sw = runAs(`${label}-a`, {}, "--only", "job", "--baseline"), sw2 = runAs(`${label}-a`, {}, "--only", "job", "--baseline", "--set", "OXY_SUBAGENT_RESUME=on");
  const has = (r) => JSON.stringify(r.body.tools.find((t) => t.function.name === "subagent") ?? {}).includes("resume");
  chk("--set 스위치가 다르면 같은 label 이라도 다시 재고, 켠 것이 요청과 기록에 남음", sw.rows.length === 1 && sw2.rows.length === 1 && /! job: .*환경 OXY_SUBAGENT_RESUME - → on/.test(sw2.err) && sw2.rows[0].env.OXY_SUBAGENT_RESUME === "on" && !has(sw.reqs[0]) && has(sw2.reqs[0]), sw2.out.slice(-300));

  console.log("[M4: 첫 세션이 도중에 끝난 경우]");
  chk("요청 수 · 토큰 · 도구 수는 두 세션을 합친 값 (mock 의 flow_* 3번은 모두 첫 세션)", by("cut").requests > by("cut").resume?.first.requests && by("cut").inTok === by("cut").requests * 100 && by("cut").uses?.flow?.n === 3, JSON.stringify([by("cut").requests, by("cut").inTok, by("cut").resume?.first, by("cut").uses]));
  const cap = runAs(`${label}-c`, {}, "--only", "cut", "--max-calls", "1");
  chk("끝난 부분 없이 상한에 걸리면 M4 실패 (빼지 않음)", cap.rows[0]?.resume?.ok === false && cap.rows[0]?.pass === false && /상한/.test(cap.rows[0]?.resume?.note), JSON.stringify(cap.rows[0]?.resume ?? cap.out.slice(-300)));
  const p429 = port + 1, limit = spawn(process.execPath, ["-e", `require("http").createServer((q, s) => { q.resume(); q.on("end", () => { s.writeHead(429, { "content-type": "application/json", "retry-after": "0" }); s.end('{"error":{"message":"rate limit","type":"rate_limit"}}'); }); }).listen(${p429}, "127.0.0.1")`], { stdio: "ignore" });
  try {
    const q = runAs(`${label}-q`, {}, "--only", "cut", "--base-url", `http://127.0.0.1:${p429}/v1`);
    chk("첫 세션이 429 로 끝나면 기록하지 않음", q.code === 0 && q.rows.length === 0 && /한도 오류로 끝남/.test(q.out), q.out.slice(-400));
  } finally { limit.kill(); }

  if (process.platform === "win32") {
    console.log("[시간 한도]");
    const mark = `935.${process.pid}`;
    const t = runAs(`${label}-t`, { MOCK_MARK: mark }, "--only", "hang", "--run-min", "1");
    const rest = sleepsOf(mark);
    for (const id of rest) spawnSync("taskkill", ["/F", "/PID", id]);
    chk("작업을 띄운 채 시간 한도로 끝내면 그 작업의 프로세스도 남지 않음", t.rows[0]?.timedOut === true && t.rows[0]?.jobs?.started === 1 && rest.length === 0, `남음 ${rest.length} ${t.out.slice(-300)}`);
  }
  }
} finally {
  mock.kill();
  if (!bad) for (const d of [tmp, ...[...labels].map((l) => path.join(path.dirname(snapshot), l))]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); else console.log(`  남긴 자료: ${tmp} · ${snapshot}*`);
}
console.log(bad ? `시험 도구 확인 실패 ${bad} 건` : "시험 도구 확인 통과");
process.exit(bad ? 1 : 0);
