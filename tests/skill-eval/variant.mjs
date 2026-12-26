// 구성(문구 폴더 · oxy-flow)을 정해 첫 요청을 잡을 때 쓰는 것 (docs/system-prompt-spec.md §5 M1). run.sh 와 capture-claude.mjs 가 같이 쓴다.
// 덮어쓰기 · 해시는 tests/scenario-eval/prompt-set.mjs 의 것을 그대로 쓴다 (같은 문구면 두 시험의 기록에 같은 해시가 남는다).
//   옵션: --as <이름> [--prompt <폴더> | --baseline] [--flow on|off] [--set OXY_X=값]…. --baseline: 구성 A (agent/ 에 SYSTEM.md 가 이미 있으면 거절). --prompt · --flow on · --set 은 --as 가 있어야 한다: 예전 before · after 기록에 다른 문구의 결과가 섞이지 않게
//   run.sh 가 부르는 명령: check <옵션…> · prepare <agent 폴더> [문구 폴더] · skills <agent 폴더> · stamp <요청.json> <agent 폴더> <on|off> <문구 폴더 | ""> [K=V…] · drop (버릴 환경변수 이름)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyOverlay, baselineProblem, codeHash, overlayFiles, promptHashes, strayContext, useSnapshotSkills } from "../scenario-eval/prompt-set.mjs";
import { cleanEnv, envRecord } from "../scenario-eval/run-env.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** 옵션 → { as, prompt, flow, out, envFrom }. 틀리면 이유를 던진다. out · envFrom 은 mock-check.mjs 용 */
export function parseVariant(argv) {
  const o = { as: null, prompt: null, flow: "off", out: null, envFrom: null, baseline: false, set: {} };
  const key = { "--as": "as", "--prompt": "prompt", "--flow": "flow", "--out": "out", "--env-from": "envFrom", "--set": "set" };
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === "--baseline") { o.baseline = true; i--; continue; }
    const k = key[argv[i]];
    if (!k) throw new Error(`모르는 옵션 ${argv[i]}`);
    if (!argv[i + 1] || argv[i + 1].startsWith("--")) throw new Error(`${argv[i]} 의 값이 없음`);
    if (k === "set") { const [n, ...v] = argv[i + 1].split("="); if (!/^OXY_\w+$/.test(n) || !v.length) throw new Error(`--set OXY_이름=값: ${argv[i + 1]}`); o.set[n] = v.join("="); } else o[k] = argv[i + 1];
  }
  if (!["on", "off"].includes(o.flow)) throw new Error("--flow on | off");
  if (o.as && (!/^[A-Za-z0-9][\w-]*$/.test(o.as) || /^(before|after)$/.test(o.as))) throw new Error(`--as 이름은 영문 · 숫자 · - · _ 이고 before · after 가 아니어야 한다: ${o.as}`);
  if (o.baseline && o.prompt) throw new Error("--baseline(지금 문구)과 --prompt(다른 문구)는 함께 쓰지 않는다");
  const why = o.baseline ? baselineProblem(path.join(ROOT, "agent")) : null;
  if (why) throw new Error(why);
  if (!o.as && (o.prompt || o.baseline || o.flow === "on" || Object.keys(o.set).length)) throw new Error("--prompt · --baseline · --flow on · --set 은 --as <구성 이름> 과 함께 쓴다 (before · after 기록과 섞이지 않게)");
  for (const k of ["prompt", "out", "envFrom"]) if (o[k]) o[k] = path.resolve(o[k]);
  if (o.prompt) overlayFiles(o.prompt);
  return o;
}

/** configure.sh 앞: agent/SYSTEM.md 가 있으면 넣고 문구 폴더를 덮어쓴다 */
export function prepare(agentDir, prompt) {
  const sys = path.join(ROOT, "agent", "SYSTEM.md");
  if (fs.existsSync(sys)) fs.copyFileSync(sys, path.join(agentDir, "SYSTEM.md"));
  if (prompt) applyOverlay(prompt, agentDir);
}
/** configure.sh 뒤: 켜진 skill 을 덮어쓴 skill-library 의 내용으로 */
export const syncOverlaySkills = (agentDir) => useSnapshotSkills(path.join(agentDir, "skill-library"), path.join(agentDir, "skills"));

/** 요청과 함께 남기는 구성. eval.mjs 가 보내기 전에 빼고 결과마다 flow · env(--set 스위치) · code · prompts 로 적는다 */
export const meta = (agentDir, flow, prompt, set = {}) => ({ flow, env: envRecord(set), code: codeHash(agentDir), prompts: promptHashes(agentDir), ...(prompt ? { overlay: path.relative(ROOT, prompt).replace(/\\/g, "/") } : {}) });

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...a] = process.argv.slice(2);
  try {
    if (cmd === "check") parseVariant(a);
    else if (cmd === "prepare") prepare(a[0], a[1] || null);
    else if (cmd === "skills") syncOverlaySkills(a[0]);
    else if (cmd === "stamp") {
      const [file, agentDir, flow, prompt, ...sets] = a, body = JSON.parse(fs.readFileSync(file, "utf8"));
      const stray = strayContext(body.messages.filter((m) => m.role === "system").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n"), agentDir);
      if (stray.length) throw new Error(`요청에 다른 지침이 섞임: ${stray.join(", ")}`);
      fs.writeFileSync(file, JSON.stringify({ ...body, __meta: meta(agentDir, flow, prompt || null, Object.fromEntries(sets.map((x) => [x.slice(0, x.indexOf("=")), x.slice(x.indexOf("=") + 1)]))) }, null, 2) + "\n");
    } else if (cmd === "drop") console.log(cleanEnv().dropped.join(" "));
    else throw new Error(`모르는 명령 ${cmd}`);
  } catch (e) { console.error(e.message); process.exit(2); }
}
