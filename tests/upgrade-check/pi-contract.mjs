// pi 계약 검사 (docs/upgrade-check-spec.md §3 C1): extension 이 기대는 pi 의 이름 · 이벤트 · 필드 · 프롬프트 문구가 번들 pi 에 그대로 있는지 본다.
// §8.3 C5: defaultTools · subagent tools 의 도구 이름이 pi 내장 · extension 등록 도구에 있는지. §8.2 C4: 번들 Node 가 pi · dbhub 의 engines.node 를 만족하는지.
//   node --experimental-strip-types --no-warnings tests/upgrade-check/pi-contract.mjs [extension 폴더] [pi node_modules 폴더]
// 기대는 것의 목록은 extension 소스에서 읽는다 (손으로 적지 않는다). 필드 · 메서드는 pi 의 .d.ts 어딘가에 선언돼 있는지만 본다 (느슨한 검사: 이름이 없어지거나 바뀐 것을 잡는다).
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readLock } from "../../installer/components.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..", "..");

function walk(dir, ext) {
  const out = [];
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) { if (n !== "node_modules") out.push(...walk(p, ext)); }
    else if (ext.some((e) => n.endsWith(e))) out.push(p);
  }
  return out;
}

const PI_MODULE = /^(@earendil-works\/[^/"']+|typebox)$/;

/** 소스들 → { 모듈: Set(값 이름) }. `import type {…}` 와 `type X` 는 빼고, `a as b` 는 a */
export function collectImports(sources) {
  const out = {};
  for (const src of sources) {
    for (const m of src.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
      if (m[1] || !PI_MODULE.test(m[3])) continue;
      for (let name of m[2].split(",")) {
        name = name.trim();
        if (!name || name.startsWith("type ")) continue;
        (out[m[3]] ??= new Set()).add(name.split(/\s+as\s+/)[0].trim());
      }
    }
  }
  return out;
}

/** 소스들 → [{ event, fields: Set }]. 처리 함수의 첫 인자 이름으로 그 처리 함수 안(다음 pi.on 앞까지)의 `인자.필드` 를 모은다 */
export function collectEvents(sources) {
  const byEvent = new Map();
  for (const src of sources) {
    const hits = [...src.matchAll(/pi\.on\(\s*["']([a-z_]+)["']\s*,\s*(?:async\s*)?\(?\s*([A-Za-z_$][\w$]*)?/g)];
    hits.forEach((h, i) => {
      const fields = byEvent.get(h[1]) ?? new Set();
      byEvent.set(h[1], fields);
      const param = h[2];
      if (!param || param === "async") return;
      const body = src.slice(h.index, hits[i + 1]?.index ?? src.length);
      for (const f of body.matchAll(new RegExp(`(?<![\\w$.])${param.replace(/\$/g, "\\$")}\\??\\.([A-Za-z_]\\w*)`, "g"))) fields.add(f[1]);
    });
  }
  return [...byEvent].map(([event, fields]) => ({ event, fields }));
}

/** 소스들 → { pi: Set, ctx: Set, "ctx.ui": Set, "ctx.sessionManager": Set } (부르는 메서드 · 읽는 필드 이름)
 *  pi extension API 를 가져오는 파일만 본다 (brand.ts 의 색 이름 `pi.purple` 같은 다른 `pi` 를 빼려고) */
export function collectApi(sources) {
  const out = { pi: new Set(), ctx: new Set(), "ctx.ui": new Set(), "ctx.sessionManager": new Set() };
  for (const src of sources.filter((s) => /from\s*["']@earendil-works\/pi-coding-agent["']/.test(s))) {
    for (const m of src.matchAll(/(?<![\w$.])pi\.([A-Za-z_]\w*)/g)) out.pi.add(m[1]);
    for (const m of src.matchAll(/(?<![\w$.])ctx\??\.([A-Za-z_]\w*)(?:\??\.([A-Za-z_]\w*))?/g)) {
      out.ctx.add(m[1]);
      if (m[2] && (m[1] === "ui" || m[1] === "sessionManager")) out[`ctx.${m[1]}`].add(m[2]);
    }
  }
  return out;
}

/** .d.ts 글에 그 이름이 속성 · 메서드로 선언돼 있는가 */
export const declared = (dts, name) => new RegExp(`(?<![\\w$])(?:readonly\\s+)?${name}\\??\\s*[:(<]`).test(dts);

/** pi 가 만든 시스템 프롬프트 → prompt-trim 이 기대는 것 중 없는 것 */
export async function promptProblems(prompt, sections) {
  const { docsPointer } = await import(pathToFileURL(join(ROOT, "agent", "extensions", "oxy-prompt-trim.ts")).href);
  const out = [];
  if (!docsPointer(prompt)) out.push("prompt-trim: 시스템 프롬프트에 `- Additional docs: <경로>` 줄이 없다 (prompt-trim 이 조용히 꺼진다)");
  if (sections && !("docs" in sections)) out.push(`prompt-trim: 프롬프트 섹션에 docs 가 없다 (있는 것: ${Object.keys(sections).join(", ")})`);
  return out;
}

/**
 * 사용자 지정 시스템 프롬프트(SYSTEM.md)가 바꾸는 것 · 남기는 것 (docs/system-prompt-spec.md §3 · §7 단계 2, oxy-system-prompt 가 기대는 것) → "PASS …" | "FAIL …" 줄
 *   sp: pi 의 system-prompt 모듈 · src: { resourceLoader, args } 소스 글 (--system-prompt 가 경로를 받는지, SYSTEM.md 를 어디서 찾는지)
 */
export function customPromptLines(sp, src = {}) {
  const lines = [];
  const pass = (m) => lines.push(`PASS ${m}`);
  const fail = (m) => lines.push(`FAIL ${m}`);
  const cwd = join(tmpdir(), "oxy-contract-cwd");
  const input = {
    cwd, customPrompt: "CUSTOM-PREAMBLE", selectedTools: ["read", "bash"], hiddenTools: [], toolSnippets: { read: "READ-SNIPPET" },
    appendSystemPrompt: "APPENDED", contextFiles: [{ path: "/p/AGENTS.md", content: "CTX" }],
    skills: [{ name: "s1", description: "d1", filePath: "/s/SKILL.md", baseDir: "/s", disableModelInvocation: false }],
    sections: { tools: "OXY-TOOLS", cli_programs: "OXY-CLI", docs: "OXY-DOCS" },
  };
  let s = null;
  try { s = sp.buildSystemPromptSections(input); } catch (err) { fail(`SYSTEM.md: 프롬프트 섹션을 만들지 못함 (${String(err?.message ?? err).split("\n")[0]})`); return lines; }
  const wrap = (n, c) => `<${n}>\n${c}\n</${n}>`;
  const bad = [];
  if (s.preamble !== "CUSTOM-PREAMBLE") bad.push("사용자 지정 프롬프트가 preamble 이 아님");
  for (const n of ["rules"]) if (n in s) bad.push(`pi 의 ${n} 섹션이 사용자 지정 프롬프트에도 남음`);
  if (s.tools !== wrap("tools", "OXY-TOOLS")) bad.push("확장이 넣은 tools 가 pi 의 기본 tools 를 대신하지 않음");
  if (s.docs !== wrap("docs", "OXY-DOCS")) bad.push("확장이 넣은 docs 가 pi 의 기본 docs 를 대신하지 않음");
  if (s.cli_programs !== wrap("cli_programs", "OXY-CLI")) bad.push("확장이 정한 이름의 섹션(cli_programs)이 붙지 않음");
  for (const n of ["addendum", "project_context", "skills", "cwd"]) if (!(n in s)) bad.push(`${n} 섹션이 사라짐`);
  if (s.project_context && !s.project_context.includes("CTX")) bad.push("project_context 에 AGENTS.md 글이 없음");
  if (s.skills && !s.skills.includes("<name>s1</name>")) bad.push("skills 에 skill 목록이 없음");
  if (bad.length) bad.forEach((m) => fail(`SYSTEM.md: ${m}`));
  else pass("SYSTEM.md: 사용자 지정 프롬프트 = preamble, rules 없음, 확장의 tools · docs · cli_programs 가 붙고 addendum · project_context · skills · cwd 가 남음");

  // 확장의 tools 섹션은 getter 다: 같은 입력으로 두 번 만들고 그 사이에 값을 바꿨을 때 두 번째 결과가 바뀌어야 한다
  //   (섹션을 처음 한 번 읽어 굳히는 pi 는 켜진 도구를 따라가지 못한다). 한계: 모델의 둘째 걸음부터는 pi 가 getter 를 글로 굳힌다 (oxy-system-prompt.ts 머리말)
  let value = "before";
  const live = { ...input, sections: Object.defineProperty({ ...input.sections }, "tools", { get: () => value, enumerable: true, configurable: true }) };
  const first = sp.buildSystemPromptSections(live).tools;
  value = "after";
  const second = sp.buildSystemPromptSections(live).tools;
  if (first !== wrap("tools", "before") || second !== wrap("tools", "after")) fail("SYSTEM.md: 섹션을 getter 로 주면 pi 가 프롬프트를 만들 때마다 읽어야 하는데 그렇지 않음 (oxy-system-prompt 의 tools 가 켜진 도구를 따라가지 못한다)");
  else pass("SYSTEM.md: getter 로 준 섹션은 프롬프트를 만들 때마다 읽힘");
  if (src.dts !== undefined) {
    const lack = [["getActiveTools", declared(src.dts, "getActiveTools")], ["before_agent_start 이벤트", src.dts.includes('on(event: "before_agent_start"')], ["systemPromptOptions", declared(src.dts, "systemPromptOptions")]].filter(([, ok]) => !ok).map(([n]) => n);
    if (lack.length) fail(`SYSTEM.md: pi 의 선언에 없음: ${lack.join(", ")} (oxy-system-prompt 가 기댄다)`);
    else pass("SYSTEM.md: pi 가 getActiveTools · before_agent_start 이벤트 · systemPromptOptions 를 선언함");
  }

  const o = typeof sp.normalizeBuildSystemPromptOptions === "function" ? sp.normalizeBuildSystemPromptOptions(input) : null;
  const need = ["customPrompt", "selectedTools", "hiddenTools", "toolSnippets", "skills", "sections"];
  const lack = o ? need.filter((k) => !(k in o)) : need;
  if (lack.length) fail(`SYSTEM.md: systemPromptOptions 에 없는 필드 ${lack.join(", ")} (oxy-system-prompt 가 읽는다)`);
  else pass(`SYSTEM.md: systemPromptOptions 필드 ${need.join(" · ")} 있음`);

  const loader = src.resourceLoader ?? "";
  if (!/function resolvePromptInput[\s\S]*?existsSync\(input\)[\s\S]*?readFileSync\(input/.test(loader)) fail("SYSTEM.md: --system-prompt 가 파일 경로를 읽는 처리(resolvePromptInput)가 없음 (역할 프롬프트를 파일로 넘긴다)");
  else pass("SYSTEM.md: --system-prompt 는 파일 경로를 받으면 그 글을 읽음");
  if (!/arg === "--system-prompt"/.test(src.args ?? "")) fail("SYSTEM.md: --system-prompt 인자가 없음");
  else pass("SYSTEM.md: --system-prompt 인자 있음");
  if (!/discoverSystemPromptFile\(\)[\s\S]*?join\(this\.agentDir, "SYSTEM\.md"\)/.test(loader)) fail("SYSTEM.md: pi 가 <agentDir>/SYSTEM.md 를 찾지 않음");
  else pass("SYSTEM.md: pi 는 <agentDir>/SYSTEM.md 를 찾음");
  return lines;
}

/** C4 (§8.2): 번들 Node 가 npm 패키지마다 engines.node 를 만족하는지 → "PASS …" | "FAIL …" | "SKIP …" 줄
 *  packages: [{ label, version, engines, present }] · satisfies: semver.satisfies */
export function enginesLines(nodeVersion, packages, satisfies) {
  return packages.map(({ label, version, engines, present }) => {
    if (!present) return `SKIP ${label}: 받지 않음`;
    if (!engines) return `PASS ${label} engines 없음`;
    return satisfies(nodeVersion, engines)
      ? `PASS Node ${nodeVersion} → ${label} engines ${engines}`
      : `FAIL Node ${nodeVersion} 는 ${label} ${version} 의 engines "${engines}" 를 만족하지 않습니다 → manifest/tools.lock.tsv 의 node 행도 올리세요`;
  });
}

/** C5 (§8.3): settings 의 defaultTools 와 subagent 머리말의 tools: → [{ name, where }]
 *  settings: [{ file, text }] (JSON) · agents: [{ file, text }] (md, 맨 앞 --- … --- 머리말만 본다) */
export function collectToolRefs({ settings = [], agents = [] }) {
  const out = [];
  for (const { file, text } of settings) {
    for (const name of JSON.parse(text).defaultTools ?? []) out.push({ name, where: `${file} 의 defaultTools` });
  }
  for (const { file, text } of agents) {
    const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
    const line = /^tools:\s*(.+)$/m.exec(head)?.[1] ?? "";
    for (const name of line.split(",").map((s) => s.trim()).filter(Boolean)) out.push({ name, where: `${file} 의 tools` });
  }
  return out;
}

/** extension 소스들 → pi.registerTool({ name: "<이름>" … }) 로 등록하는 도구 이름 */
export function collectRegisteredTools(sources) {
  const out = new Set();
  for (const src of sources) {
    for (const m of src.matchAll(/registerTool\(\s*\{\s*name:\s*["']([\w-]+)["']/g)) out.add(m[1]);
  }
  return out;
}

/** 도구 이름마다 pi 내장(builtins) 또는 extension 등록(registered) 에 있는지 → "PASS …" | "FAIL …" 줄 */
export function toolNameLines(refs, builtins, registered) {
  const where = new Map();
  for (const r of refs) where.set(r.name, [...(where.get(r.name) ?? []), r.where]);
  const missing = [...where].filter(([name]) => !builtins.has(name) && !registered.has(name));
  if (!missing.length) return [`PASS 도구 이름 ${where.size}개 (pi 내장 · extension)`];
  return missing.map(([name, ws]) => `FAIL 도구 이름 ${name}: ${ws.join(" · ")} 에 있으나 pi 내장 도구에도 extension 도구에도 없습니다`);
}

/** oxy-bash-override 가 기대는 pi 의 같은 이름 도구 다시 등록 · 실행 층 교체 (createBashToolDefinition · createLocalBashOperations) → "PASS …" | "FAIL …" 줄 */
export function bashOverrideLines(mod, cwd) {
  const def = typeof mod?.createBashToolDefinition === "function" ? mod.createBashToolDefinition(cwd) : null;
  const ops = typeof mod?.createLocalBashOperations === "function" ? mod.createLocalBashOperations() : null;
  const missing = [];
  if (!def) missing.push("createBashToolDefinition");
  else {
    if (def.name !== "bash") missing.push("정의의 name=bash");
    for (const k of ["description", "promptSnippet", "parameters"]) if (!def[k]) missing.push(`정의의 ${k}`);
    if (typeof def.execute !== "function") missing.push("정의의 execute");
  }
  if (!ops) missing.push("createLocalBashOperations");
  else if (typeof ops.exec !== "function") missing.push("operations.exec");
  return missing.length
    ? [`FAIL bash 도구 다시 등록(oxy-bash-override): pi 에 없거나 모양이 다름: ${missing.join(", ")}`]
    : ["PASS bash 도구 다시 등록(oxy-bash-override): createBashToolDefinition · createLocalBashOperations 의 모양이 기대와 같음"];
}

/** vendor/<이름>/node_modules/<패키지> 의 version · engines.node (받지 않았으면 present: false) */
function npmPackage(label, pkgDir) {
  const file = join(pkgDir, "package.json");
  if (!existsSync(file)) return { label, present: false };
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  return { label, version: pkg.version, engines: pkg.engines?.node, present: true };
}

function entryOf(modules, spec) {
  const dir = join(modules, ...spec.split("/"));
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const e = pkg.exports?.["."] ?? pkg.exports;
  const rel = typeof e === "string" ? e : e?.import ?? e?.default ?? pkg.module ?? pkg.main ?? "index.js";
  return { dir, file: join(dir, typeof rel === "string" ? rel : rel.default), version: pkg.version };
}

/** 검사 전체 → { lines: ["PASS …" | "FAIL …"], failed } */
export async function checkContract({
  extDir = join(ROOT, "agent", "extensions"),
  modules = join(ROOT, "vendor", "pi", "node_modules"),
  dbhubModules = join(ROOT, "vendor", "dbhub", "node_modules"),
  root = ROOT,
} = {}) {
  const lines = [];
  const pass = (m) => lines.push(`PASS ${m}`);
  const fail = (m) => lines.push(`FAIL ${m}`);
  const sources = walk(extDir, [".ts"]).map((f) => readFileSync(f, "utf8"));
  const coding = entryOf(modules, "@earendil-works/pi-coding-agent");
  lines.push(`INFO pi ${coding.version} (${coding.dir})`);

  // 1) 가져다 쓰는 값 이름
  const imports = collectImports(sources);
  for (const [spec, names] of Object.entries(imports)) {
    let mod;
    try { mod = await import(pathToFileURL(entryOf(modules, spec).file).href); }
    catch (err) { fail(`${spec}: 불러오지 못함 (${String(err?.message ?? err).split("\n")[0]})`); continue; }
    const missing = [...names].filter((n) => !(n in mod));
    if (missing.length) fail(`${spec}: 없는 이름 ${missing.join(", ")}`);
    else pass(`${spec}: 가져다 쓰는 이름 ${names.size}개 (${[...names].join(", ")})`);
  }

  // 2) 이벤트 이름 · 이벤트 필드 (pi 와 같이 오는 @earendil-works/* 의 .d.ts 전부)
  const ew = join(modules, "@earendil-works");
  const dts = readdirSync(ew).filter((p) => existsSync(join(ew, p, "dist"))).flatMap((p) => walk(join(ew, p, "dist"), [".d.ts"])).map((f) => readFileSync(f, "utf8")).join("\n");
  const events = collectEvents(sources);
  const noEvent = events.filter((e) => !dts.includes(`on(event: "${e.event}"`)).map((e) => e.event);
  if (noEvent.length) fail(`이벤트 없음: ${noEvent.join(", ")}`);
  else pass(`이벤트 ${events.length}종이 ExtensionAPI.on 에 있음`);
  const noField = events.flatMap((e) => [...e.fields].filter((f) => f !== "type" && !declared(dts, f)).map((f) => `${e.event}.${f}`));
  if (noField.length) fail(`이벤트 필드 선언 없음: ${noField.join(", ")}`);
  else pass(`이벤트 필드 ${events.reduce((n, e) => n + e.fields.size, 0)}개가 선언돼 있음`);

  // 3) pi · ctx 의 메서드 · 필드
  const api = collectApi(sources);
  const noApi = Object.entries(api).flatMap(([who, names]) => [...names].filter((n) => !declared(dts, n)).map((n) => `${who}.${n}`));
  if (noApi.length) fail(`API 선언 없음: ${noApi.join(", ")}`);
  else pass(`API ${Object.values(api).reduce((n, s) => n + s.size, 0)}개 (pi · ctx · ctx.ui · ctx.sessionManager) 가 선언돼 있음`);

  // 4) prompt-trim 이 읽는 시스템 프롬프트 문구
  let sp = null;
  for (const f of [coding.file, join(coding.dir, "dist", "core", "system-prompt.js")]) {
    try { const m = await import(pathToFileURL(f).href); if (typeof m.buildSystemPrompt === "function") { sp = m; break; } } catch { /* 다음 후보 */ }
  }
  if (!sp) fail("시스템 프롬프트를 만드는 함수(buildSystemPrompt)를 찾지 못함 — E2E 의 prompt-trim 검사로 확인");
  else {
    const cwd = mkdtempSync(join(tmpdir(), "oxy-contract-"));
    try {
      const input = { cwd, selectedTools: ["read", "bash", "edit", "write"] };
      const problems = await promptProblems(sp.buildSystemPrompt(input), sp.buildSystemPromptSections?.(input));
      if (problems.length) problems.forEach(fail);
      else pass("prompt-trim: `- Additional docs:` 줄 · docs 섹션 있음");
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  }

  // 4b) SYSTEM.md (사용자 지정 프롬프트)가 바꾸는 것 · 남기는 것: oxy-system-prompt · oxy-jobs 의 조립이 기대는 것
  if (sp) {
    const dist = (...p) => { try { return readFileSync(join(coding.dir, "dist", ...p), "utf8"); } catch { return ""; } };
    lines.push(...customPromptLines(sp, { resourceLoader: dist("core", "resource-loader.js"), args: dist("cli", "args.js"), dts }));
  }

  // 5) C5 (§8.3): defaultTools · subagent tools 의 이름이 pi 내장 도구나 extension 등록 도구에 있는지
  let builtins = null;
  try { builtins = (await import(pathToFileURL(join(coding.dir, "dist", "core", "tools", "index.js")).href)).allToolNames; } catch { /* 아래에서 FAIL */ }
  if (!(builtins instanceof Set)) fail("pi 내장 도구 이름 목록(dist/core/tools/index.js 의 allToolNames)을 찾지 못함");
  else {
    const rel = (p) => relative(root, p).replace(/\\/g, "/");
    const read = (p) => ({ file: rel(p), text: readFileSync(p, "utf8") });
    const settings = [join(root, "agent", "templates", "settings.json"), join(root, "agent", "settings.json")].filter((p) => existsSync(p)).map(read);
    const agentsDir = join(root, "agent", "agents");
    const agents = existsSync(agentsDir) ? readdirSync(agentsDir).filter((n) => n.endsWith(".md")).map((n) => read(join(agentsDir, n))) : [];
    lines.push(...toolNameLines(collectToolRefs({ settings, agents }), builtins, collectRegisteredTools(sources)));
  }

  // 6) C4 (§8.2): 번들 Node 가 pi · dbhub 의 engines.node 를 만족하는지 (lock 의 node 행 = 번들에 들어가는 버전)
  const nodeVersion = readLock(root).find((r) => r.name === "node")?.version;
  if (!nodeVersion) fail("manifest/tools.lock.tsv 에 node 행이 없음");
  else {
    const { default: semver } = await import(pathToFileURL(join(modules, "semver", "index.js")).href);
    lines.push(...enginesLines(nodeVersion, [
      npmPackage("pi", coding.dir),
      npmPackage("dbhub", join(dbhubModules, "@bytebase", "dbhub")),
    ], semver.satisfies));
  }
  // 7) oxy-bash-override: pi 내장 bash 도구를 같은 이름으로 다시 등록할 때 기대는 값 (동적 import 라 1) 이 보지 못한다)
  try { lines.push(...bashOverrideLines(await import(pathToFileURL(coding.file).href), root)); }
  catch (err) { fail(`bash 도구 다시 등록: pi 를 불러오지 못함 (${String(err?.message ?? err).split("\n")[0]})`); }
  return { lines, failed: lines.filter((l) => l.startsWith("FAIL")).length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [extDir, modules] = process.argv.slice(2);
  const { lines, failed } = await checkContract({ ...(extDir && { extDir }), ...(modules && { modules }) });
  for (const l of lines) console.log(`  ${l}`);
  console.log(failed ? `pi 계약 검사 실패 (${failed})` : "pi 계약 검사 통과");
  process.exit(failed ? 1 : 0);
}
