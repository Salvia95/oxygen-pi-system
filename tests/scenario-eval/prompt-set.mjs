// 프롬프트 구성: 겹쳐 쓰기(--prompt) · 파일 해시 · "이미 기록됨" 판단 (docs/system-prompt-spec.md §5 "비교하는 구성")
// run.mjs 가 쓰고 tests/unit-scenario-eval.test.mjs 가 검사한다.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex").slice(0, 12);
const walk = (dir, rel = "") => fs.readdirSync(path.join(dir, rel), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(dir, path.posix.join(rel, e.name)) : [path.posix.join(rel, e.name)])).sort();

/** 겹쳐 쓸 파일 (agent/ 와 같은 배치): SYSTEM.md · AGENTS.md · agents/*.md · skill-library/**. 그 밖의 것은 쓰지 않는다 */
export function overlayFiles(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`--prompt 폴더가 없음: ${dir}`);
  const files = walk(dir).filter((f) => /^(SYSTEM\.md|AGENTS\.md|agents\/[^/]+\.md|skill-library\/.+)$/.test(f));
  if (!files.length) throw new Error(`--prompt 폴더에 SYSTEM.md · AGENTS.md · agents/*.md · skill-library/ 가 하나도 없음: ${dir}`);
  return files;
}

/** 스냅숏의 agent 폴더 위에 덮어쓴다 → 덮어쓴 파일 목록 */
export function applyOverlay(dir, agentDir) {
  const files = overlayFiles(dir);
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(agentDir, f)), { recursive: true });
    fs.copyFileSync(path.join(dir, f), path.join(agentDir, f));
  }
  return files;
}

/**
 * 켜진 skill 의 내용을 스냅숏의 skill-library 것으로 바꾼다. configure.sh(syncSkills)는 어느 agent 폴더든 저장소의 agent/skill-library 에서 복사해서,
 * 이것이 없으면 --prompt 의 skill 과 --rev 의 예전 skill 이 모델에 닿지 않는다 (2026-12-22 확인). 어떤 skill 이 켜지는지는 바꾸지 않는다
 */
export function useSnapshotSkills(library, skills) {
  if (!fs.existsSync(library) || !fs.existsSync(skills)) return;
  for (const name of fs.readdirSync(skills)) {
    fs.rmSync(path.join(skills, name), { recursive: true, force: true });
    if (fs.existsSync(path.join(library, name))) fs.cpSync(path.join(library, name), path.join(skills, name), { recursive: true });
  }
}

/** 겹쳐 쓰기 폴더 자체의 해시 (label 의 스냅숏이 같은 내용으로 만들어졌는지) */
export const overlayHash = (dir) => sha(overlayFiles(dir).map((f) => `${f} ${sha(fs.readFileSync(path.join(dir, f)))}`).join("\n"));

/** 이번 실행이 쓰는 프롬프트 파일의 해시: SYSTEM.md(있으면) · AGENTS.md · agents/*.md · 켜진 skill 전체(한 값) */
export function promptHashes(agentDir) {
  const out = {};
  for (const f of ["SYSTEM.md", "AGENTS.md"]) if (fs.existsSync(path.join(agentDir, f))) out[f] = sha(fs.readFileSync(path.join(agentDir, f)));
  const agents = path.join(agentDir, "agents");
  if (fs.existsSync(agents)) for (const f of walk(agents).filter((x) => /^[^/]+\.md$/.test(x))) out[`agents/${f}`] = sha(fs.readFileSync(path.join(agents, f)));
  const skills = path.join(agentDir, "skills");
  if (fs.existsSync(skills)) out["skills/*"] = sha(walk(skills).map((f) => `${f} ${sha(fs.readFileSync(path.join(skills, f)))}`).join("\n"));
  return out;
}

/**
 * 프롬프트 말고 결과를 바꾸는 것의 해시: extensions/** · templates/**(문구 후보 templates/system-prompt 는 뺀다) · 켠 도구 목록(settings.json defaultTools) · 사이트 설정(oxy.env).
 * oxy.env 는 비밀이 있을 수 있어 내용은 어디에도 내지 않고, 전체 해시에 섞기만 한다
 * 구성 A ~ E 는 문구만 달라야 하므로 이 값이 같을 때만 견준다
 */
export function codeHash(agentDir) {
  const files = ["extensions", "templates"].flatMap((d) => (fs.existsSync(path.join(agentDir, d)) ? walk(path.join(agentDir, d)).map((f) => `${d}/${f}`) : [])).filter((f) => !f.startsWith("templates/system-prompt/"));
  let tools = [];
  try { tools = JSON.parse(fs.readFileSync(path.join(agentDir, "settings.json"), "utf8")).defaultTools ?? []; } catch { /* 아직 만들지 않음 */ }
  const site = path.join(agentDir, "oxy.env");
  return sha([...files.map((f) => `${f} ${sha(fs.readFileSync(path.join(agentDir, f)))}`), `tools ${tools.join(",")}`, `site ${fs.existsSync(site) ? sha(fs.readFileSync(site)) : "-"}`].join("\n"));
}

/** 기준선 A 로 잴 수 없는 이유 (없으면 null). A 는 "같은 코드 + 지금 문구" 라 SYSTEM.md 가 없어야 한다 */
export const baselineProblem = (agentDir) => (fs.existsSync(path.join(agentDir, "SYSTEM.md")) ? `${agentDir} 에 SYSTEM.md 가 있어 기준선 A(지금 문구)로 잴 수 없다. SYSTEM.md 를 적용하기 전의 agent/ 에서 재거나, 예전 문구를 폴더로 떠서 --prompt 로 준다` : null);

const CONTEXT_FILES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];
/** dir 과 그 위 폴더들에 있는 지침 파일 (pi 는 작업 폴더의 위쪽 것을 모두 싣는다) */
export function parentContext(dir) {
  const out = new Set();
  for (let d = path.resolve(dir), up; ; d = up) { let names = []; try { names = fs.readdirSync(d); } catch { /* 못 읽는 폴더 */ } for (const f of CONTEXT_FILES) if (names.includes(f)) out.add(path.join(d, f)); up = path.dirname(d); if (up === d) return [...out]; }
}
/** 모델에게 간 시스템 프롬프트에 실린 지침 파일 가운데 allowed 폴더 밖의 것 */
export function strayContext(system, ...allowed) {
  const n = (p) => path.resolve(p).toLowerCase();
  return [...String(system).matchAll(/<project_instructions path="([^"]+)"/g)].map((m) => m[1]).filter((p) => !allowed.some((a) => n(p).startsWith(n(a) + path.sep)));
}

/** 다른 파일마다 "AGENTS.md aaaa → bbbb" (없으면 -) */
export function diffHashes(was, now) {
  return [...new Set([...Object.keys(was), ...Object.keys(now)])].sort().filter((k) => was[k] !== now[k]).map((k) => `${k} ${was[k] ?? "-"} → ${now[k] ?? "-"}`);
}

/** 기록의 env 가운데 --set 으로 켠 스위치 (예: OXY_SUBAGENT_RESUME=on). 늘 같은 값 · 브라우저 · 따로 견주는 flow 와 출력 상한은 뺀다 */
export const switches = (r) => Object.fromEntries(Object.entries(r.env ?? {}).filter(([k]) => !/^(OXY_FLOW|PI_OFFLINE|PI_SKIP_VERSION_CHECK|PI_TELEMETRY|OXY_BROWSER|OXY_OBSCURA_PORT)$/.test(k)
  && !((r.caps ?? "groq") === "groq" && /^OXY_(TOOL_OUTPUT|READ)_MAX_CHARS$/.test(k))));
/** 두 실행의 스위치가 다른 점 → "환경 OXY_X - → on" */
export const envDiff = (was, now) => diffHashes(switches(was), switches(now)).map((d) => `환경 ${d}`);

/**
 * 두 실행의 구성이 다른 점: oxy-flow · 출력 상한(caps) · 스위치(env) · 코드 해시 · 프롬프트 해시. 예전 기록(2026-12 이전)은 해시가 없고, 그때는 모두 flow off · caps groq 였다.
 * 해시가 한쪽에만 있으면 그 해시는 견주지 않는다
 */
export const configDiff = (was, now) => [
  ...((was.flow ?? "off") !== (now.flow ?? "off") ? [`oxy-flow ${was.flow ?? "off"} → ${now.flow ?? "off"}`] : []),
  ...((was.caps ?? "groq") !== (now.caps ?? "groq") ? [`출력 상한 ${was.caps ?? "groq"} → ${now.caps ?? "groq"}`] : []),
  ...envDiff(was, now),
  ...(was.code && now.code && was.code !== now.code ? [`코드 ${was.code} → ${now.code}`] : []),
  ...(was.prompts && now.prompts ? diffHashes(was.prompts, now.prompts) : []),
];

/**
 * 같은 label · model · scenario 의 기록이 있을 때 건너뛰어도 되는가. 구성이 같은 기록이 있으면 건너뛰고, 다른 것뿐이면 건너뛰지 않고 무엇이 다른지 돌려준다.
 * → { skip, why }  why: 건너뛰지 않는 이유(다른 점) 또는 null
 */
export function alreadyRecorded(rows, { label, model, scenario, ...now }) {
  const same = rows.filter((r) => r.label === label && r.model === model && r.scenario === scenario);
  if (!same.length) return { skip: false, why: null };
  const diffs = same.map((r) => configDiff(r, now));
  return diffs.some((d) => !d.length) ? { skip: true, why: null } : { skip: false, why: diffs.at(-1).join(", ") };
}

/** 한 label(반복 묶음)에 섞인 다른 구성 → "AGENTS.md aaaa → bbbb (C-r2 …)" 목록 (없으면 빈 배열). 이것이 있으면 판정을 내지 않는다 */
export function mixedConfig(rows) {
  const ref = rows.find((r) => r.prompts) ?? rows[0], out = new Map();
  for (const r of rows) for (const d of [...configDiff(ref, r), ...(ref?.prompts && !r.prompts ? ["해시 없는 기록"] : [])]) out.set(d, (out.get(d) ?? new Set()).add(`${r.label ?? r.variant}/${r.scenario ?? `#${r.id}`}`));
  return [...out].map(([d, where]) => `${d} (${[...where].slice(0, 4).join(", ")}${where.size > 4 ? ` 외 ${where.size - 4}건` : ""})`);
}
/** 두 구성을 견줄 수 없는 이유 (프롬프트와 스위치는 달라도 된다. 스위치의 차이는 보고 표의 머리에 적는다). 코드 해시가 없으면 같은 코드인지 알 수 없다 */
export function unfair(a, b) {
  if (!a.code || !b.code) return ["코드 해시가 없는 기록 (같은 코드에서 쟀는지 알 수 없다)"];
  return configDiff({ ...a, prompts: null, env: null }, { ...b, prompts: null, env: null });
}
