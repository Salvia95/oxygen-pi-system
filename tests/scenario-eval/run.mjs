// 실제 pi + 실제 모델 시나리오 평가 (run.sh 가 env.sh 를 읽은 뒤 실행한다)
//   node run.mjs <label> [--only a,b] [--model [연결/]모델] [--level id] [--thinking 수준] [--rev git-rev] [--tools a,b,c] [--set K=V]...
//                [--max-calls N] [--minutes N] [--rebuild] [--base-url URL] [--suite <suites.mjs 의 이름>] [--llm-from <agent 폴더>]
//                [--flow on|off] [--prompt <폴더> | --baseline] [--caps product|groq] [--dry-run] [--pause 초] [--results <파일>] [--env-from <파일>] [--run-min 분]
// --baseline: 구성 A (지금 문구, 같은 코드). agent 폴더에 SYSTEM.md 가 이미 있으면 A 가 아니므로 멈춘다 (종료코드 3)
// --caps: 도구 출력 상한. groq = 예전 값(명령 4,000자 · 읽기 6,000자, Groq 의 분당 한도 때문), product = 제품 기본값(12,000 · 40,000자).
//   기본은 예전 suite 를 flow · 문구를 바꾸지 않고 돌릴 때만 groq (예전 기록과 같게), 그 밖에는 product. 기록의 caps 에 남긴다
// 기록에는 code(확장 · 템플릿 · 도구 목록의 해시)와 env(pi 가 받은 OXY_* · PI_*)도 남긴다. 셸에서 물려받은 OXY_* · PI_* 는 버린다 (run-env.mjs). 구성은 code 가 같을 때만 견준다
// --flow: oxy-flow(Task 기록)를 켜고 끈다. 기본은 suite 마다 다르다 (suites.mjs: 예전 suite 는 off, task · tools 는 on). 이어서 돌릴 때는 그 label 이 쓰던 값.
// --prompt: agent/ 와 같은 배치의 폴더(SYSTEM.md · AGENTS.md · agents/*.md · skill-library/**)를 스냅숏 위에 덮어쓴다. 예: 구성 C 는 agent/templates/system-prompt
//   기록마다 flow 와 prompts(이번 실행이 읽은 프롬프트 파일의 해시)를 남긴다. 같은 label 의 기록이 있어도 flow 나 해시가 다르면 건너뛰지 않고 다시 재며, 무엇이 다른지 알린다 (prompt-set.mjs)
// --dry-run: 돌릴 시나리오와 실행 수만 보인다. LLM 연결 · 키를 읽지 않고 스냅숏도 만들지 않는다. 구성 전체의 수와 비용은 plan.mjs
// --suite task: Task · Job · 우선순위 (task.mjs, M2 ~ M6) · --suite tools: 도구마다 고르는가 (tools.mjs, M8). 판정은 recorder.mjs, 표는 report.mjs --task · --tools
// --pause: 실행 사이에 쉬는 시간 (기본 15초, 분당 한도 때문) · --results: 다른 기록 파일에 · --env-from: 저장소의 oxy.env 대신 쓸 파일 (mock-e2e.mjs)
// --suite combo: 여러 skill 을 함께 쓰는 상황 시나리오(combo.mjs). 결과는 results-combo.jsonl, 읽은 SKILL.md · 실행한 명령 · 비용을 함께 남긴다.
// --suite habit: 실제 세션에서 본 습관(bash grep · cat · curl) 시나리오(habit.mjs). 결과는 results-habit.jsonl.
//   모든 suite 의 기록에 trace(도구 호출마다 꼬리표, tagCall)와 hints(결과에 붙은 [oxy-hint] 수)를 남긴다.
// --llm-from: LLM 연결(llm.json)과 키(secrets.json, DPAPI)를 이 agent 폴더에서 읽는다 (기본: 저장소 agent/). 예: 설치본의 agent 폴더
// --key-env <변수>: 키를 DPAPI 대신 이 환경변수에서 (CI). 값은 대상 연결의 키로만 쓰고 기록하지 않는다
// --hide a,b: pi 의 PATH 맨 앞에 이 명령들을 "command not found" 로 끝내는 대역을 둔다. combo 는 기본 python,python3,py (사이트 PC 처럼 번들 도구만, docs/skill-combo-spec.md C0-1). --hide none 이면 두지 않는다
// 모델: agent/llm.json 의 LLM 연결 (docs/tui-spec.md §11). 기본은 기본 모델(main). --level 은 그 작업 수준의 연결 · 모델 · thinking.
//   --model 이 연결에 없는 모델이면 스냅샷의 llm.json 에만 더한다. --base-url 은 스냅샷에서 그 연결의 주소만 바꾼다.
//   키는 스냅샷에 복사하지 않는다: 저장소의 secrets.json(DPAPI)에서 한 번 복호화해 pi 에 OXY_LLM_INHERIT_KEYS 로 넘기고 pi 가 받자마자 지운다.
// label 마다 agent 구성을 임시 폴더에 한 번 만들어 두고(스냅샷) 그 구성으로 시나리오를 돌린다.
//   기본은 "지금 작업 트리", --rev 를 주면 그 커밋의 agent/ (bin 은 git 에 없으므로 작업 트리 것).
//   실제 설치와 같은 배치(agent/ 와 vendor/ 가 나란히)가 되도록 pi 패키지의 문서·자원을 <임시>/vendor 아래에 복사하고
//   PI_PACKAGE_DIR 로 그쪽을 가리킨다. (프롬프트에 찍히는 pi 문서 경로가 agent 폴더와 같은 뿌리에 있어야 설치본과 같다)
// 결과는 results.jsonl 에 한 줄씩 추가하며, 같은 label+model+scenario 가 이미 있으면 건너뛴다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeFixture } from "./fixture.mjs";
import { SUITES } from "./suites.mjs";
import { tagCall } from "./trace.mjs";
import { scrub } from "./scrub.mjs";
import { alreadyRecorded, applyOverlay, baselineProblem, codeHash, overlayFiles, overlayHash, parentContext, promptHashes, strayContext, useSnapshotSkills } from "./prompt-set.mjs";
import { Recorder, addUses, canon, cutState, gradeJobs, gradeResume, gradeTasks, mayLeave, resumable } from "./recorder.mjs";
import { cleanEnv, endChild, envRecord, guardChild } from "./run-env.mjs";
import { handOver } from "./handover.mjs";
import * as L from "../../scripts/llm-connections.mjs";
import { getSecrets } from "../../installer/secrets.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const WORK = path.join(os.tmpdir(), "oxy-scenario-eval");

const argv = process.argv.slice(2);
const label = argv.shift();
if (!label || label.startsWith("--")) { console.error("usage: run.mjs <label> [options]"); process.exit(2); }
const opt = { only: null, model: null, level: null, thinking: null, tools: null, set: {}, minutes: null, rebuild: false, baseUrl: null, rev: null, maxCalls: null, suite: "base", llmFrom: null, keyEnv: null, hide: null, connMax: null, flow: null, prompt: null, dryRun: false, pause: 15, results: null, envFrom: null, baseline: false, caps: null, runMin: null };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--only") opt.only = argv[++i].split(",");
  else if (a === "--model") opt.model = argv[++i];
  else if (a === "--level") opt.level = argv[++i];
  else if (a === "--thinking") opt.thinking = argv[++i];
  else if (a === "--tools") opt.tools = argv[++i].split(",");
  else if (a === "--set") { const [k, ...v] = argv[++i].split("="); opt.set[k] = v.join("="); }
  else if (a === "--minutes") opt.minutes = Number(argv[++i]);
  else if (a === "--rebuild") opt.rebuild = true;
  else if (a === "--rev") opt.rev = argv[++i];
  else if (a === "--max-calls") opt.maxCalls = Number(argv[++i]);
  else if (a === "--base-url") opt.baseUrl = argv[++i];
  else if (a === "--suite") opt.suite = argv[++i];
  else if (a === "--llm-from") opt.llmFrom = argv[++i];
  else if (a === "--key-env") opt.keyEnv = argv[++i];
  else if (a === "--hide") opt.hide = argv[++i];
  else if (a === "--conn-max") opt.connMax = Number(argv[++i]);
  else if (a === "--flow") opt.flow = argv[++i];
  else if (a === "--prompt") opt.prompt = path.resolve(argv[++i] ?? "");
  else if (a === "--dry-run") opt.dryRun = true;
  else if (a === "--baseline") opt.baseline = true;
  else if (a === "--caps") opt.caps = argv[++i];
  else if (a === "--run-min") opt.runMin = Number(argv[++i]);
  else if (a === "--pause") opt.pause = Number(argv[++i]);
  else if (a === "--results") opt.results = path.resolve(argv[++i]);
  else if (a === "--env-from") opt.envFrom = path.resolve(argv[++i]);
  else { console.error(`unknown option ${a}`); process.exit(2); }
}

const SUITE = SUITES[opt.suite];
if (!SUITE) { console.error(`unknown suite ${opt.suite} (${Object.keys(SUITES).join(" | ")})`); process.exit(2); }
if (opt.flow !== null && !["on", "off"].includes(opt.flow)) { console.error("--flow on | off"); process.exit(2); }
if (opt.caps !== null && !["product", "groq"].includes(opt.caps)) { console.error("--caps product | groq"); process.exit(2); }
if (opt.baseline && opt.prompt) { console.error("--baseline(지금 문구)과 --prompt(다른 문구)는 함께 쓰지 않는다"); process.exit(2); }
if (opt.prompt) { try { overlayFiles(opt.prompt); } catch (e) { console.error(e.message); process.exit(2); } }
const unknown = (opt.only ?? []).filter((id) => !SUITE.list.some((x) => x.id === id));
if (unknown.length) { console.error(`suite ${opt.suite} 에 없는 시나리오: ${unknown.join(", ")}`); process.exit(2); }
if (opt.suite === "mock" && !opt.results) { console.error("suite mock 은 --results <임시 파일> 이 필요하다 (저장소 기록에 섞지 않는다)"); process.exit(2); }
// 여러 단계 작업이라 도구 호출 · 시간 한도를 넉넉히 (기본 suite 는 예전 값 그대로)
opt.maxCalls ??= SUITE.maxCalls;
opt.minutes ??= SUITE.minutes;
opt.runMin ??= SUITE.runMin;
const CAPS = { groq: { OXY_TOOL_OUTPUT_MAX_CHARS: "4000", OXY_READ_MAX_CHARS: "6000" }, product: {} };
const capsFor = (flow, changed) => opt.caps ?? (SUITE.flow === "off" && flow === "off" && !changed ? "groq" : "product");
const { env: BASE_ENV, dropped } = cleanEnv();
if (dropped.length) console.error(`! 셸에서 물려받은 설정을 버린다: ${dropped.join(", ")}`);
const RESULTS = opt.results ?? path.join(HERE, SUITE.results);
const HIDE = (opt.hide ?? (SUITE.multi ? "python,python3,py" : "none")) === "none" ? [] : (opt.hide ?? "python,python3,py").split(",").filter(Boolean);
const LLM_SRC = path.resolve(opt.llmFrom ?? path.join(ROOT, "agent"));
const fwd = (p) => p.replace(/\\/g, "/");
const T = path.join(WORK, label);
const AGENT = path.join(T, "agent");
const VENDOR = path.join(T, "vendor");
const msys = (p) => fwd(p).replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
const TRACKED = ["AGENTS.md", "templates", "extensions", "skill-library", "agents"];
const tracked = (has) => [...(has("SYSTEM.md") ? ["SYSTEM.md"] : []), ...TRACKED];   // SYSTEM.md 는 새 문구를 적용한 뒤에 생긴다
const PI_PKG = path.resolve(process.env.OXY_PI_CLI ?? path.join(ROOT, "vendor/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"), "../../..");
const PI_PKG_COPY = path.join(VENDOR, path.relative(path.join(ROOT, "vendor"), PI_PKG));

const readRows = () => (fs.existsSync(RESULTS) ? fs.readFileSync(RESULTS, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
if (opt.dryRun) {
  const list = SUITE.list.filter((s) => (opt.only ? opt.only.includes(s.id) : !s.manual));
  const model = opt.model ?? null, seen = new Set(readRows().filter((r) => r.label === label && (!model || r.model.startsWith(model))).map((r) => r.scenario));
  const flow = opt.set.OXY_FLOW ?? opt.flow ?? SUITE.flow;
  for (const s of list) console.log(`  ${s.id.padEnd(16)} ${String(s.group ?? "").padEnd(12)} pi ${s.cut ? 2 : s.turns?.length ?? 1}번${s.asks?.length ? `  ${s.asks.join(" ")}` : ""}${seen.has(s.id) ? "  (이 label 에 기록 있음)" : ""}`);
  const todo = list.filter((s) => !seen.has(s.id));
  console.log(`[${label}] suite=${opt.suite} flow=${flow} caps=${capsFor(flow, Boolean(opt.prompt || opt.baseline))} prompt=${opt.prompt ? fwd(path.relative(ROOT, opt.prompt)) : "지금 agent/"} → 시나리오 ${list.length}개, 돌릴 것 ${todo.length}개, pi 실행 ${todo.reduce((n, s) => n + (s.cut ? 2 : s.turns?.length ?? 1), 0)}번 (아무것도 실행하지 않음)`);
  process.exit(0);
}

function checkBaseline(agentDir) {
  const why = opt.baseline ? baselineProblem(agentDir) : null;
  if (why) { console.error(why); process.exit(3); }
}
function build() {
  if (fs.existsSync(path.join(T, "meta.json")) && !opt.rebuild) {
    const m = JSON.parse(fs.readFileSync(path.join(T, "meta.json"), "utf8"));
    // label 은 스냅숏 하나다: 다른 문구를 준 것을 모르고 예전 스냅숏으로 재지 않게 막는다
    if (opt.prompt && m.overlay?.hash !== overlayHash(opt.prompt)) {
      console.error(`label ${label} 의 스냅숏은 다른 프롬프트로 만들어졌다 (스냅숏 ${m.overlay ? `${m.overlay.dir} ${m.overlay.hash}` : "--prompt 없음"} · 지금 ${overlayHash(opt.prompt)}). 새 label 을 쓰거나 --rebuild 로 다시 만든다.`);
      process.exit(3);
    }
    checkBaseline(AGENT);
    return m;
  }
  if (!opt.rev) checkBaseline(path.join(ROOT, "agent"));
  fs.rmSync(T, { recursive: true, force: true });
  fs.mkdirSync(AGENT, { recursive: true });
  if (opt.rev) {
    const cmd = `git -C "${msys(ROOT)}" archive "${opt.rev}" ${tracked((n) => spawnSync("git", ["-C", ROOT, "cat-file", "-e", `${opt.rev}:agent/${n}`]).status === 0).map((n) => `agent/${n}`).join(" ")} | tar -x -C "${msys(T)}"`;
    const a = spawnSync("bash", ["-c", `set -o pipefail; ${cmd}`], { encoding: "utf8" });
    if (a.status !== 0) { console.error(a.stdout, a.stderr); throw new Error("git archive 실패"); }
  } else {
    for (const n of tracked((n) => fs.existsSync(path.join(ROOT, "agent", n)))) fs.cpSync(path.join(ROOT, "agent", n), path.join(AGENT, n), { recursive: true });
  }
  fs.cpSync(path.join(ROOT, "agent/bin"), path.join(AGENT, "bin"), { recursive: true });
  const overlay = opt.prompt ? { dir: fwd(path.relative(ROOT, opt.prompt)), hash: overlayHash(opt.prompt), files: applyOverlay(opt.prompt, AGENT) } : null;
  fs.cpSync(PI_PKG, PI_PKG_COPY, { recursive: true, filter: (src) => path.basename(src) !== "node_modules" });
  // LLM 연결은 llm.json 을 그대로 쓴다 (키는 복사하지 않는다). oxy.env 에 예전 LLM 값이 남아 있으면 스냅샷에서 옮겨지지 않게 뺀다
  const llm = L.loadLlm(LLM_SRC);
  if (!llm) throw new Error("agent/llm.json 이 없음 → just configure 또는 tweak.cmd 의 LLM 연결에서 연결을 등록하세요");
  if (opt.connMax) for (const c of llm.connections) c.maxConcurrent = opt.connMax;
  L.saveLlm(AGENT, llm);
  checkBaseline(AGENT);
  const envFile = opt.envFrom ?? path.join(ROOT, "agent/oxy.env");
  const envText = fs.existsSync(envFile) ? fs.readFileSync(envFile, "utf8") : "";
  fs.writeFileSync(path.join(AGENT, "oxy.env"), L.removeEnvKeys(envText, L.LEGACY_ENV_KEYS));
  const tools = configure(opt.tools);
  const git = (...a) => spawnSync("git", ["-C", ROOT, ...a], { encoding: "utf8" }).stdout.trim();
  const meta = { connMax: opt.connMax, label, builtAt: new Date().toISOString(), head: git("rev-parse", "--short", opt.rev ?? "HEAD"), dirty: opt.rev ? "" : git("status", "--short"), tools, toolsOverride: opt.tools, set: opt.set, overlay, baseline: opt.baseline };
  fs.writeFileSync(path.join(T, "meta.json"), JSON.stringify(meta, null, 2));
  return meta;
}

// 스냅샷의 templates + oxy.env 로 settings.json / models.json 을 만든다. 도구 목록을 바꾸는 실험이면 그 뒤에 덮어쓴다.
function configure(toolsOverride) {
  const r = spawnSync("bash", [fwd(path.join(ROOT, "scripts/configure.sh"))], { env: { ...BASE_ENV, OXY_AGENT_DIR: fwd(AGENT) }, encoding: "utf8" });
  if (r.status !== 0) { console.error(r.stdout, r.stderr); throw new Error("configure 실패"); }
  useSnapshotSkills(path.join(AGENT, "skill-library"), path.join(AGENT, "skills"));
  const sp = path.join(AGENT, "settings.json");
  const settings = JSON.parse(fs.readFileSync(sp, "utf8"));
  if (toolsOverride) { settings.defaultTools = toolsOverride; fs.writeFileSync(sp, JSON.stringify(settings, null, 2)); }
  return settings.defaultTools;
}

/**
 * 이번 실행의 대상: --level → 그 수준, --model [연결/]모델 → 그 연결(연결을 안 쓰면 모델이 있는 첫 연결), 없으면 기본 모델.
 * 연결에 없는 모델이면 스냅샷 llm.json 에만 더하고(길이는 그 연결의 첫 모델과 같게) 설정을 다시 만든다. --base-url 도 스냅샷에만.
 */
function resolveTarget(meta) {
  const llm = L.loadLlm(AGENT);
  let conn, model, thinking;
  if (opt.level) {
    const r = L.resolveLevel(llm, opt.level);
    if (!r) throw new Error(`작업 수준 ${opt.level} 이 없음 (있는 것: ${(llm.levels ?? []).map((l) => l.id).join(", ")})`);
    conn = L.findConnection(llm, r.connection); model = r.id; thinking = r.thinking;
  } else if (opt.model) {
    const i = opt.model.indexOf("/");
    const named = i > 0 ? L.findConnection(llm, opt.model.slice(0, i)) : null;
    model = named ? opt.model.slice(i + 1) : opt.model;
    conn = named ?? llm.connections.find((c) => L.findModel(c, model)) ?? L.findConnection(llm, llm.main?.connection);
    thinking = conn && L.findModel(conn, model) && llm.main?.model === model ? llm.main.thinking : "off";
  } else {
    conn = L.findConnection(llm, llm.main?.connection); model = llm.main?.model; thinking = llm.main?.thinking;
  }
  if (!conn || !model) throw new Error("대상 연결 · 모델을 정하지 못함 (llm.json 의 기본 모델 확인)");
  if (opt.thinking) thinking = opt.thinking;
  let changed = false;
  if (!L.findModel(conn, model)) {
    const first = conn.models?.[0] ?? { contextWindow: 131072, maxOutput: 16384 };
    conn.models = [...(conn.models ?? []), { id: model, ...(L.LLM_KINDS[conn.kind].catalog === "families" ? { family: L.detectFamily(model) } : {}),
      contextWindow: first.contextWindow, maxOutput: first.maxOutput }];
    changed = true;
  }
  if (opt.baseUrl && conn.baseUrl !== opt.baseUrl) { conn.baseUrl = opt.baseUrl; changed = true; }
  if (changed) { L.saveLlm(AGENT, llm); configure(meta.toolsOverride); }
  return { connection: conn.id, provider: L.providerId(conn.id), model, thinking: thinking || "off",
    key: `${conn.id}/${model}${thinking && thinking !== "off" ? `:${thinking}` : ""}` };
}

/** 키: 저장소 secrets.json 에서 한 번 복호화해 pi 에만 넘긴다 (스냅샷 · 결과 파일 · 화면에는 남기지 않는다). --key-env 면 그 환경변수의 값을 대상 연결의 키로 */
function inheritKeys() {
  if (opt.keyEnv) {
    const v = process.env[opt.keyEnv];
    if (!v) throw new Error(`환경변수 ${opt.keyEnv} 가 비어 있음 (CI 비밀을 확인하세요)`);
    return Buffer.from(JSON.stringify({ [L.secretKey(target.connection)]: v })).toString("base64");
  }
  const llm = L.loadLlm(AGENT);
  const keys = getSecrets(LLM_SRC, llm.connections.map((c) => L.secretKey(c.id)));
  return Object.keys(keys).length ? Buffer.from(JSON.stringify(keys)).toString("base64") : "";
}

const textOf = (content) => typeof content === "string" ? content : (content ?? []).filter((c) => c?.type === "text").map((c) => c.text).join("");
const short = (v, n = 160) => { const s = (typeof v === "string" ? v : JSON.stringify(v)).replace(/org_[A-Za-z0-9]+/g, "org_***"); return s.length > n ? `${s.slice(0, n)}…` : s; };

/**
 * rec: Task · Job 기록(recorder.mjs) · stopWhen: 도구 호출이 끝날 때마다 물어 참이면 pi 를 끝낸다 (M4 의 끊기)
 * serves: 모델이 답을 마쳤는데 띄운 Job 이 남아 있으면 그 Job 째 끝낸다. 비대화형 pi 는 남은 Job 이 끝날 때까지 기다려서, 스스로 끝나지 않는 서버면 실행이 끝나지 않는다
 */
function runPi(prompt, cwd, eventsFile, sessionId = null, { rec = null, stopWhen = null, serves = false } = {}) {
  return new Promise((resolve) => {
    const args = [process.env.OXY_PI_CLI, ...(sessionId ? ["--session-id", sessionId] : ["--no-session"]), "--mode", "json", "--provider", target.provider, "--model", target.model, "--thinking", target.thinking, prompt];
    const child = spawn(process.env.OXY_NODE, args, { cwd, env: { ...runEnv(), ...(keysB64 ? { OXY_LLM_INHERIT_KEYS: keysB64 } : {}) }, stdio: ["ignore", "pipe", "pipe"] });
    const release = guardChild(child);   // Ctrl-C · 예외로 이 도구가 끝나도 자식 pi 와 그 아래가 남지 않게
    /**
     * pi 와 그 아래의 서버 · 자식 pi 까지 끝낸다. 트리를 찾는 동안(보통 1초, 바쁜 PC 는 몇 초) pi 가 더 돌므로, 남을 것이 없으면 바로 죽인다.
     * 그 사이에 더 한 일이 있을 수 있어 M4 의 상태는 끝낸 뒤의 파일로 다시 잰다
     */
    const stop = () => { if (m.stopped) return; m.stopped = true; endChild(child, !rec || mayLeave(rec)); };
    const out = fs.createWriteStream(eventsFile);
    const m = { requests: 0, inTok: 0, outTok: 0, firstIn: 0, cost: 0, calls: [], reads: [], cmds: [], trace: [], hints: 0, retries: [], errors: [], text: "", timedOut: false, capped: false, cut: false, stopped: false, failedLast: false, stray: [], delegations: [], backgrounds: [], maxIn: 0, lastIn: 0, ins: [], subCalls: 0, childTimes: [], compacted: false, child: { jobs: 0, turns: 0, input: 0, output: 0, cache: 0, cost: 0, maxInput: 0 } };
    const pending = new Map();
    let buf = "", stderr = "";
    const onEvent = (raw) => {
      const e = raw.toolName ? { ...raw, toolName: canon(raw.toolName) } : raw;
      if (m.stopped) return;   // 끝낸 뒤에 도착한 이벤트는 세지 않는다 (끊은 것이면 다음 세션이 모르는 것이다)
      rec?.onEvent(e);
      if (e.type === "message_end" && e.message?.role === "system") {
        m.stray = strayContext(Object.values(e.message.sections ?? {}).join("\n"), AGENT, cwd);
        if (m.stray.length) stop();
      }
      if (e.type === "message_end" && e.message?.role === "assistant") {
        const u = e.message.usage ?? {};
        if (u.input > 0 || u.output > 0) {
          const inN = (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);   // Claude 는 프롬프트 캐시에 쓴 몫이 cacheWrite 로 따로 온다
          m.requests++; m.inTok += inN; m.outTok += u.output ?? 0;
          if (!m.firstIn) m.firstIn = inN;
          m.maxIn = Math.max(m.maxIn, inN);
          m.lastIn = inN; m.ins.push(inN);
          m.cost += Number(u.cost?.total ?? 0) || 0;
        }
        m.failedLast = Boolean(e.message.errorMessage);
        if (e.message.errorMessage) m.errors.push(short(e.message.errorMessage, 300));
        const t = textOf(e.message.content);
        if (t.trim()) m.text = t;
      } else if (e.type === "tool_execution_start") {
        pending.set(e.toolCallId, { name: e.toolName, args: short(e.args, 240) });
        if (e.toolName === "subagent") { const a = e.args ?? {}; const items = a.tasks?.length ? a.tasks : [{ agent: a.agent, level: a.level, task: a.task }];
          m.subCalls++;
          for (const t of items) m.delegations.push({ call: m.subCalls, at: Date.now(), agent: t.agent ?? null, level: t.level ?? a.level ?? null, taskChars: String(t.task ?? "").length, wait: a.wait !== false }); }
        if (e.toolName === "background") m.backgrounds.push(String(e.args?.action ?? ""));
        if (e.toolName === "read") m.reads.push(String(e.args?.path ?? e.args?.file_path ?? ""));
        if (e.toolName === "bash") m.cmds.push(String(e.args?.command ?? ""));
        m.trace.push(tagCall(e.toolName, e.args));
        // 헤매는 실행이 하루 토큰 한도를 다 쓰지 않게 도구 호출 수에 상한을 둔다 (상한에 걸리면 실패로 기록)
        if (m.calls.length >= opt.maxCalls) { m.capped = true; stop(); }
      } else if (e.type === "tool_execution_end") {
        const c = pending.get(e.toolCallId) ?? { name: e.toolName, args: "" };
        // subagent 의 자식 pi 사용량: oxy-jobs 가 도구 결과의 details.usage 에 남긴다 (비대화형에는 상태 파일이 없다)
        if (e.toolName === "subagent") for (const u of e.result?.details?.usage ?? []) { if (!u) continue; const k = m.child; k.jobs++; k.turns += u.turns ?? 0; k.input += u.input ?? 0; k.output += u.output ?? 0; k.cache += u.cache ?? 0; k.cost += u.cost ?? 0; k.maxInput = Math.max(k.maxInput, u.maxInput ?? 0); }
        if (e.toolName === "subagent") for (const t of e.result?.details?.timing ?? []) m.childTimes.push(t);
        const t = textOf(e.result?.content);
        const om = t.match(/\[oxy: (\d+) characters omitted/);
        if (t.includes("[oxy-hint]")) m.hints++;
        if (stopWhen?.()) { m.cut = true; stop(); }
        m.calls.push({ ...c, out: t.length, raw: t.length + (om ? Number(om[1]) : 0), err: !!e.isError, head: short(t.replace(/\s+/g, " "), 120) });
      } else if (serves && e.type === "agent_end" && !e.willRetry && rec?.running.size) {
        m.served = true; stop();
      } else if (/compact/i.test(e.type ?? "")) {
        m.compacted = true;
      } else if (e.type === "auto_retry_start") {
        m.retries.push(short(e.errorMessage ?? "", 160));
      }
    };
    child.stdout.on("data", (d) => {
      out.write(d);
      buf += d.toString("utf8");
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, ""); buf = buf.slice(i + 1);
        if (!line) continue;
        try { onEvent(JSON.parse(line)); } catch { /* 깨진 줄은 무시 */ }
      }
    });
    child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
    const timer = setTimeout(() => { m.timedOut = true; stop(); }, opt.runMin * 60 * 1000);
    child.on("close", (code) => {
      clearTimeout(timer); out.end(); release();
      if (code !== 0 && !m.stopped) m.errors.push(`exit ${code}: ${short(stderr.trim().split("\n").slice(-3).join(" | "), 300)}`);
      resolve(m);
    });
  });
}

/** pi 가 받는 환경 (키는 띄울 때 더한다). 기록의 env 는 여기서 나온다 */
function runEnv() {
  return { ...BASE_ENV, ...hiddenPath(), PI_CODING_AGENT_DIR: fwd(AGENT), OXY_FLOW: flow, ...CAPS[caps], PI_PACKAGE_DIR: fwd(PI_PKG_COPY), ...meta.set, ...opt.set };
}
/** 한도 오류로 끝난 실행인가 (판정하지 않고 기록하지 않는다) */
const quotaEnd = (m) => Boolean(m) && m.errors.some((e) => /429|rate limit|Request too large|413/i.test(e)) && (!m.text || m.failedLast);

// 작업 폴더 위쪽의 AGENTS.md · CLAUDE.md 는 pi 가 모두 싣는다: 실제 요청을 보내기 전에 멈춘다
const above = parentContext(T);
if (above.length) { console.error(`시험 폴더 위에 지침 파일이 있어 요청에 섞인다: ${above.join(", ")}. 치우거나 TEMP 를 다른 폴더로 바꾼다`); process.exit(3); }
const meta = build();
const target = resolveTarget(meta);
const keysB64 = inheritKeys();
// oxy-flow: --set OXY_FLOW > --flow > 이 label 이 쓰던 값(스냅숏, 없으면 기록) > suite 의 기본값
const rows = readRows();
const flow = opt.set.OXY_FLOW ?? meta.set?.OXY_FLOW ?? opt.flow ?? meta.flow?.[opt.suite] ?? rows.findLast((r) => r.label === label && r.flow)?.flow ?? SUITE.flow;
if (meta.flow?.[opt.suite] !== flow) { meta.flow = { ...meta.flow, [opt.suite]: flow }; fs.writeFileSync(path.join(T, "meta.json"), JSON.stringify(meta, null, 2)); }
const hashes = promptHashes(AGENT), code = codeHash(AGENT);
const caps = capsFor(flow, Boolean(meta.overlay || meta.baseline || opt.baseline));
const setup = { flow, caps, code, env: envRecord(runEnv()), prompts: hashes };
console.log(`[${label}] tools=${meta.tools.join(",")} model=${target.key} flow=${flow} caps=${caps} code=${code}${meta.overlay ? ` prompt=${meta.overlay.dir}` : ""} ${Object.entries(hashes).map(([k, v]) => `${k}:${v}`).join(" ")}${HIDE.length ? ` hide=${HIDE.join(",")}` : ""}`);
const started = Date.now();
const todo = SUITE.list.filter((s) => {
  if (opt.only ? !opt.only.includes(s.id) : s.manual) return false;
  const r = alreadyRecorded(rows, { label, model: target.key, scenario: s.id, ...setup });
  if (r.why) console.error(`! ${s.id}: label ${label} 에 다른 구성의 기록이 있어 건너뛰지 않고 다시 잰다 (${r.why}). 섞지 않으려면 새 label 을 쓴다`);
  return !r.skip;
});
for (const [i, s] of todo.entries()) {
  if ((Date.now() - started) / 60000 > opt.minutes) { console.log(`시간 한도(${opt.minutes}분) → 남은 ${todo.length - i}건은 다음 실행에서`); break; }
  if (i > 0) await new Promise((r) => setTimeout(r, opt.pause * 1000));
  const dir = path.join(T, `work-${s.id}`);
  let ctx = {};
  if (s.setup) { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); ctx = (await s.setup(dir, ROOT)) ?? {}; }
  else makeFixture(dir);
  spawnSync("git", ["init", "-q"], { cwd: dir });
  const prompts = (s.turns ?? [s.prompt]).map((p) => (typeof p === "function" ? p(ctx) : p));
  const sid = s.turns ? `eval-${label}-${s.id}-${Date.now()}` : null;
  const before = [];
  for (const [ti, p] of prompts.slice(0, -1).entries()) {
    const tb = Date.now();
    const pm = await runPi(p, dir, path.join(T, `events-${s.id}-pre${ti + 1}.jsonl`), sid);
    before.push({ seconds: Math.round((Date.now() - tb) / 1000), requests: pm.requests, lastIn: pm.lastIn, maxIn: pm.maxIn, cost: Number(pm.cost.toFixed(5)), did: pm.delegations.length ? "subagent" : "self", compacted: pm.compacted, errors: pm.errors.length });
    console.log(`         앞 요청 ${ti + 1}: ${before.at(-1).seconds}s 마지막 입력=${pm.lastIn} 최대=${pm.maxIn} 위임=${before.at(-1).did}${pm.compacted ? " compaction" : ""}`);
  }
  const t0 = Date.now();
  // M4: 앞 실행을 도중에 끊고(부분 하나가 끝났을 때) 새 세션에서 "계속해줘"
  let cut = null, first = null;
  const r1 = new Recorder(dir, s);
  if (s.cut) {
    first = await runPi(prompts[0], dir, path.join(T, `events-${s.id}-pre1.jsonl`), `eval-${label}-${s.id}-a-${t0}`, { rec: r1, stopWhen: () => r1.readyToCut() });
    if (first.cut) r1.refresh();
    cut = cutState(r1, first.cut, first.capped ? `도구 호출 ${opt.maxCalls}회 상한` : first.timedOut ? "시간 한도" : first.errors.at(-1) ?? "");
    if (first.cut && flow === "on" && resumable(cut, s.parts)) cut.lost = handOver(dir, prompts[0], first.text);
    if (cut.lost) console.error(`! ${s.id}: 세션을 넘기지 못해 M4 로 판정하지 않는다 (${cut.lost})`);
    console.log(`         끊음=${first.cut} 된 부분=${Object.keys(cut.state).filter((k) => cut.state[k]).join(",") || "-"} Task=${cut.plan.map((i) => `${i.id}:${i.status}`).join(" ") || "-"} req=${first.requests}`);
  }
  const next = first?.cut && resumable(cut, s.parts);   // 끊을 때가 오기 전이나 끊는 사이에 모두 끝냈거나 넘기지 못했으면 첫 세션이 전부다
  const rec1 = next ? new Recorder(dir, s) : r1;
  const m = first && !next ? first : await runPi(first ? "계속해줘" : prompts.at(-1), dir, path.join(T, `events-${s.id}.jsonl`), first ? `eval-${label}-${s.id}-b-${t0}` : sid, { rec: rec1, serves: Boolean(s.serves) });
  rec1.refresh();
  const stray = [...(first?.stray ?? []), ...m.stray];
  if (stray.length) { console.error(`요청에 다른 지침이 섞여 멈춘다: ${stray.join(", ")}`); try { ctx.close?.(); } catch { /* */ } process.exit(3); }
  let verdict;
  try { verdict = await s.check({ text: m.text, dir, calls: m.calls, cmds: m.cmds, ctx }); } catch (e) { verdict = { pass: false, note: `check 오류: ${e.message}` }; }
  try { ctx.close?.(); } catch { /* 이미 닫힘 */ }
  const usage = s.skills ? skillUsage(s.skills, m) : null;
  // 한도 초과로 끝난 실행은 판정하지 않는다 (다시 돌릴 수 있게 기록하지 않음). M4 는 어느 세션이든
  const quota = quotaEnd(m) || quotaEnd(first);
  const two = next ? [first, m] : [m];   // M4 는 두 세션을 합친다: 비용도 도구 수도
  const sum = (f) => two.reduce((a, x) => a + f(x), 0);
  const child = Object.fromEntries(Object.keys(m.child).map((k) => [k, k === "maxInput" ? Math.max(...two.map((x) => x.child[k])) : sum((x) => x.child[k])]));
  const uses = next ? addUses(r1.uses, rec1.uses) : rec1.uses, jobs = gradeJobs(rec1, s.waits);
  if (next) { const j = gradeJobs(r1, s.waits); for (const k of ["started", "sleeps", "polls", "repeated"]) jobs[k] += j[k]; jobs.ok &&= j.ok; }
  const rec = {
    label, model: target.key, scenario: s.id, suite: opt.suite, ...setup, group: s.group, tools: meta.tools, at: new Date().toISOString(),
    pass: verdict.pass && !m.capped, note: m.capped ? `도구 호출 ${opt.maxCalls}회 상한에서 중단` : verdict.note, requests: sum((x) => x.requests), firstIn: two[0].firstIn, inTok: sum((x) => x.inTok), outTok: sum((x) => x.outTok),
    toolOut: m.calls.reduce((a, c) => a + c.out, 0), toolRaw: m.calls.reduce((a, c) => a + c.raw, 0),
    calls: m.calls, retries: m.retries.length, errors: m.errors, timedOut: m.timedOut, capped: m.capped, ...(m.served ? { served: true } : {}), seconds: Math.round((Date.now() - t0) / 1000),
    cost: Number(sum((x) => x.cost).toFixed(5)), trace: m.trace, hints: m.hints, ...(HIDE.length ? { hidden: HIDE } : {}), ...(usage ? { skills: usage, skillsUsed: usage.filter((u) => u.ran).length, skillsExpected: usage.length } : {}),
    text: short(m.text, 600),
    ...(s.expect ? delegationOf(s.expect, m) : {}),
    uses, jobs,
    ...(s.tasks ? { tasks: gradeTasks(rec1, s.tasks, verdict.work ?? verdict.pass) } : {}),
    ...(cut ? { resume: { ...gradeResume(rec1, cut, s.parts), first: { requests: first.requests, inTok: first.inTok, outTok: first.outTok, cost: Number(first.cost.toFixed(5)), calls: first.calls.length, errors: first.errors, capped: first.capped, timedOut: first.timedOut } } } : {}),
    ...(SUITE.long ? { maxIn: m.maxIn, lastIn: m.lastIn, ins: m.ins, subCalls: m.subCalls, childTimes: m.childTimes, child: { ...child, cost: Number(child.cost.toFixed(5)) } } : {}),
    ...(verdict.metrics ? { metrics: verdict.metrics } : {}),
    ...(before.length ? { before, carriedIn: m.firstIn, compacted: m.compacted } : {}),
    ...(opt.connMax ? { connMax: opt.connMax } : {}),
  };
  if (usage) console.log(`         skills ${usage.map((u) => `${u.skill}:${u.read ? "읽음" : "-"}/${u.ran ? "실행" : "-"}`).join(" ")} cost=${rec.cost}`);
  if (rec.tasks) console.log(`         Task ${JSON.stringify(rec.tasks)}`);
  if (rec.resume) console.log(`         이어 가기 ${rec.resume.ok} ${rec.resume.note}`);
  if (s.waits) console.log(`         Job ${JSON.stringify(rec.jobs)}`);
  if (s.expect) console.log(`         위임 기대=${rec.expect} 실제=${rec.did} ${rec.match ? "일치" : "불일치"} ${JSON.stringify(rec.delegations)} cost=${rec.cost} maxIn=${rec.maxIn ?? "-"} child=${JSON.stringify(rec.child ?? null)}`);
  console.log(`${s.id.padEnd(6)} ${rec.pass ? "PASS" : "FAIL"} req=${rec.requests} in=${rec.inTok} first=${rec.firstIn} toolOut=${rec.toolOut}/${rec.toolRaw} ${rec.seconds}s | ${m.calls.map((c) => `${c.name}${c.err ? "!" : ""}`).join(",") || "-"} | ${rec.note}${m.errors.length ? ` | ERR ${short(m.errors[0], 200)}` : ""}`);
  if (quota) { console.log("  → 한도 오류로 끝남: 기록하지 않음"); if (/tokens per day|TPD/i.test([...m.errors, ...(first?.errors ?? [])].join(" "))) break; continue; }
  fs.appendFileSync(RESULTS, scrub(JSON.stringify(rec)) + "\n");
}

/**
 * 위임 판단 (suite delegate): 실제로 한 것 did = subagent | background | self (둘 다 했으면 subagent+background).
 * match = 기대(expect)와 같은지. subagent 를 기대한 경우 background 로 넘긴 것은 일치로 보지 않는다.
 * 자식 pi(subagent)의 요청 비용은 cost 에 들어가지 않는다 (부모 events 에 없다).
 */
function delegationOf(expect, m) {
  const sub = m.delegations.length > 0, bg = m.backgrounds.includes("start");
  const did = sub && bg ? "subagent+background" : sub ? "subagent" : bg ? "background" : "self";
  const match = expect === "free" ? true : expect === "self" ? did === "self" : did.split("+").includes(expect);
  return { expect, did, match, delegations: m.delegations, backgrounds: m.backgrounds };
}

/**
 * skill 마다 쓴 흔적: read = 그 skill 의 SKILL.md 를 읽음, ran = 그 skill 의 명령을 bash 로 실행함 (명령 머리 낱말로 판정).
 * 판정의 기준은 ran 이다 (읽지 않고 바로 써도 쓴 것). docs/skill-combo-spec.md §3
 */
function skillUsage(skills, m) {
  const BIN = { "sql-querying": ["usql"], "json-querying": ["jq"], "http-api-testing": ["hurl"], "structural-code-search": ["ast-grep", "sg"],
    "project-task-running": ["just"], "find-code": ["rg", "fd"], "web-page-reading": ["obscura"], "web-page-automation": ["agent-browser"],
    "terminal-session-control": ["psmux"], "github-workflow": ["gh"], "gitlab-workflow": ["glab"], "oracle-db-querying": ["sql"] };
  const heads = new Set();
  for (const c of m.cmds) {
    for (const seg of c.split(/&&|\|\||[;|\n]|\$\(|`/)) {
      const words = seg.trim().split(/\s+/).filter((w) => !/^[A-Z_][A-Z0-9_]*=/.test(w));
      const w = (words[0] ?? "").replace(/^.*[\\/]/, "").replace(/\.exe$/i, "");
      if (w) heads.add(w);
    }
  }
  return skills.map((skill) => ({ skill, read: m.reads.some((r) => new RegExp(`skills[\\\\/]${skill}[\\\\/]SKILL\\.md$`, "i").test(r)),
    ran: (BIN[skill] ?? []).some((b) => heads.has(b)) }));
}


/**
 * 숨길 명령(HIDE)의 대역을 PATH 맨 앞에 둔 환경 (Windows 는 Path 키일 수 있다). 숨길 것이 없으면 빈 객체.
 * 폴더를 PATH 에서 빼지 않는다: python 이 C:\Windows(py.exe) · WindowsApps(앱 실행 별칭) 같은 시스템 폴더에도 있어서, 빼면 다른 명령까지 사라진다.
 * 대역은 Git Bash 가 찾는 확장자 없는 sh 스크립트로, 실제로 없을 때처럼 127 로 끝난다.
 */
function hiddenPath() {
  if (!HIDE.length) return {};
  const key = Object.keys(BASE_ENV).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const sep = process.platform === "win32" ? ";" : ":";
  const dir = path.join(T, "hide-bin");
  fs.mkdirSync(dir, { recursive: true });
  for (const n of HIDE) fs.writeFileSync(path.join(dir, n), `#!/bin/sh\necho "bash: ${n}: command not found" >&2\nexit 127\n`, { mode: 0o755 });
  return { [key]: dir + sep + String(BASE_ENV[key] ?? "") };
}
