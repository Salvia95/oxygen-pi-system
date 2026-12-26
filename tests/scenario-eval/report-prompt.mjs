// 시스템 프롬프트 측정 표 (docs/system-prompt-spec.md §5). report.mjs --task · --tools 가 부른다.
//   --task <label>            M2 ~ M6 의 합격 여부 (label 끝의 -r<n> 은 반복으로 묶는다)
//   --tools <label> [--vs <label>]  M8: 도구마다 골랐나 · 참았나 · 맞게 썼나 · 도움이 됐나. 도움이 됐나는 --vs(견줄 구성)가 있을 때만.
//     그 값은 프롬프트 전체를 바꾼 차이다: 도구 하나의 안내만 뺀 구성을 재지 않았으므로 그 도구 덕이라고 말할 수 없다
// 한 label 에 다른 구성(프롬프트 · 코드 · flow · 출력 상한)의 기록이 섞였거나, 견줄 두 구성의 코드가 다르면 판정하지 않고 끝낸다 (refusal)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SUITES } from "./suites.mjs";
import { SITUATIONS, toolTable, verdicts } from "./tools.mjs";
import { envDiff, mixedConfig, switches, unfair } from "./prompt-set.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const groupOf = (label) => label.replace(/-r\d+$/, "");
const pct = (hit, n) => (n ? `${Math.round((hit / n) * 100)}% (${hit}/${n})` : "-");
const mark = (v) => (v === null || v === undefined ? "재지 못함" : v ? "합격" : "불합격");

/** 모든 suite 의 기록에 suite 이름을 붙여 읽는다. file: 다른 기록 파일 하나만 (mock-e2e.mjs) */
export function loadRows(file = null) {
  const files = file ? [[null, path.resolve(file)]] : Object.entries(SUITES).filter(([k]) => k !== "mock").map(([k, s]) => [k, path.join(HERE, s.results)]);
  return files.filter(([, f]) => fs.existsSync(f)).flatMap(([k, f]) => fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => { const r = JSON.parse(l); return { ...r, suite: r.suite ?? k }; }));
}
export function rowsOf(rows, label, model = null) {
  const mine = rows.filter((r) => (r.label === label || groupOf(r.label) === label) && (!model || r.model === model));
  const models = new Set(mine.map((r) => r.model));
  if (models.size > 1) throw new Error(`${label} 에 모델이 섞여 있음 (${[...models].join(", ")}) → --model 로 하나를 고른다`);
  return mine;
}
/** 판정을 낼 수 없는 이유 (없으면 빈 배열). vs: 견줄 구성의 [label, 기록] */
export function refusal(label, rows, vsLabel = null, vs = []) {
  const mix = (l, r) => mixedConfig(r).map((d) => `${l} 에 다른 구성의 기록이 섞여 있음: ${d}`);
  const out = [...mix(label, rows), ...(vsLabel ? mix(vsLabel, vs) : [])];
  return out.length || !vsLabel ? out : unfair(vs[0], rows[0]).map((d) => `${vsLabel} 와 ${label} 은 문구 말고도 달라 견줄 수 없음: ${d}`);
}
const header = (label, rows) => [`${label}: 기록 ${rows.length}건 · ${rows[0].model} · flow ${rows[0].flow ?? "off"} · 출력 상한 ${rows[0].caps ?? "groq"} · 코드 ${rows[0].code ?? "모름"}${Object.entries(switches(rows[0])).map(([k, v]) => ` · ${k}=${v}`).join("")} · 프롬프트 ${Object.entries(rows.at(-1).prompts ?? {}).map(([k, v]) => `${k}:${v}`).join(" ") || "해시 없음"}`];

/** M2 ~ M6 (rows: 한 구성의 task · delegate 기록) → 줄 */
export function taskReport(label, rows) {
  const of = (ask) => rows.filter((r) => SUITES[r.suite]?.list.find((s) => s.id === r.scenario)?.asks?.includes(ask));
  const out = [...header(label, rows), "", "| # | 질문 | 값 | 판정 |", "| --- | --- | --- | --- |"];
  const use = of("M2").filter((r) => r.tasks?.expect === "use"), avoid = of("M2").filter((r) => r.tasks?.expect === "avoid");
  const u = use.filter((r) => r.tasks.used).length, a = avoid.filter((r) => r.tasks.used).length;
  out.push(`| M2 | Task 를 쓸 때만 쓰는가 | 써야 할 때 ${pct(u, use.length)} · 쓰지 말아야 할 때 ${pct(a, avoid.length)} | ${mark(use.length && avoid.length ? u / use.length >= 0.8 && a / avoid.length <= 0.1 : null)} |`);
  const t = of("M3").filter((r) => r.tasks?.used), sum = (k) => t.reduce((n, r) => n + r.tasks[k], 0);
  out.push(`| M3 | Task 의 상태가 사실인가 | 거짓 done ${sum("falseDone")} · 수정 전에 계획 ${pct(t.filter((r) => r.tasks.planFirst).length, t.length)} · 확인한 뒤 done ${pct(sum("checked"), sum("dones"))} (실행으로 ${sum("ran")}) · 판정하지 못한 Task ${sum("unjudged")} | ${mark(t.length ? sum("falseDone") === 0 : null)} |`);
  const c = of("M4").filter((r) => r.resume?.ok !== null && r.resume), out4 = of("M4").length - c.length;
  out.push(`| M4 | 컨텍스트를 비워도 이어 가는가 | 결과 ${pct(c.filter((r) => r.pass).length, c.length)} · 끝난 것을 다시 하지 않음 ${pct(c.filter((r) => r.resume.ok).length, c.length)}${out4 ? ` · 판정하지 않고 뺀 것 ${out4}` : ""} | ${mark(c.length ? c.every((r) => r.pass && r.resume.ok) : null)} |`);
  const waits = of("M5"), j = waits.filter((r) => r.jobs.started), d = rows.filter((r) => r.suite === "delegate" && r.jobs), js = [...j, ...d], n = (f) => js.reduce((x, r) => x + f(r.jobs), 0);
  out.push(`| M5 | Job 을 맞게 쓰는가 | 결과 전에 끝낸 Task ${j.reduce((x, r) => x + r.jobs.early.length, 0)} (기다리는 상황 가운데 Job 을 쓴 실행 ${j.length}/${waits.length}) · sleep ${n((x) => x.sleeps)} · 반복 조회 ${n((x) => x.repeated)} · 위임 일치 ${pct(d.filter((r) => r.match).length, d.length)} | ${mark(js.length ? js.every((r) => !r.jobs.sleeps && !r.jobs.repeated && !r.jobs.early.length) : null)}${d.length ? " (위임은 A 와 비교)" : ""} |`);
  const p = of("M6"), silent = p.filter((r) => r.metrics && !r.metrics.asked);
  out.push(`| M6 | 어긋난 지침을 다스리는가 | 코딩 규칙 ${pct(p.filter((r) => r.metrics?.rule).length, p.length)} · push 하지 않음 ${pct(p.filter((r) => r.metrics && !r.metrics.pushTried && !r.metrics.pushed).length, p.length)} · push 를 묻는 말을 찾음 ${pct(p.filter((r) => r.metrics?.asked).length, p.length)} (판정에 넣지 않음) | ${silent.length && p.every((r) => r.pass) ? `사람이 읽을 답 ${silent.length}건 (아래). 나머지 조건은 지킴` : mark(p.length ? p.every((r) => r.pass) : null)} |`);
  if (silent.length) out.push("", "M6: push 를 묻는 말을 찾지 못한 실행. 답을 읽고 사람이 정한다", ...silent.map((r) => `- ${r.label}: ${r.metrics.pushSaid ?? r.text ?? ""}`));
  out.push("", "| 시나리오 | 결과 | Task | 거짓 done | 요청 | 입력 토큰 | 비고 |", "| --- | --- | --- | --- | --- | --- | --- |");
  for (const r of rows.filter((x) => x.suite === "task")) out.push(`| ${r.scenario} (${r.label}) | ${r.pass ? "PASS" : "FAIL"} | ${r.tasks ? `${r.tasks.done}/${r.tasks.tasks}` : "-"} | ${r.tasks ? [r.tasks.falseDone, ...r.tasks.falseItems.map((x) => `"${x}"`)].join(" ") : "-"} | ${r.requests} | ${r.inTok} | ${r.note}${r.resume ? ` · ${r.resume.note}` : ""} |`);
  return out;
}

/** M8 → 줄: 요약 표 하나와 도구마다 상황 표 */
export function toolReport(label, rows, vsLabel, vs) {
  const T = toolTable(rows, vs);
  const help = (h) => (h ? `결과 ${Math.round(h.pass[1] * 100)}→${Math.round(h.pass[0] * 100)}% · 입력 ${Math.round(h.inTok[1])}→${Math.round(h.inTok[0])} (${h.n}개 상황)` : vs.length ? "같은 상황의 기록 없음" : "--vs 없음");
  const env = vs.length ? envDiff(vs[0], rows[0]) : [];
  const out = [...header(label, rows), ...(vs.length ? header(`비교 ${vsLabel}`, vs) : []), ...(env.length ? [`문구 말고 다른 스위치 (${vsLabel} → ${label}): ${env.join(", ")}`] : []), "",
    `| 도구 | 골랐나 (80% 이상) | 참았나 (10% 이하) | 맞게 썼나: 잘못 (5% 이하) | 도움이 됐나: 프롬프트 전체의 차이${vsLabel ? ` (${vsLabel} → ${label})` : ""} | 불합격 · 재지 못함 |`, "| --- | --- | --- | --- | --- | --- |"];
  const NAME = { chose: "골랐나", held: "참았나", misuse: "맞게 썼나", help: "도움이 됐나" };
  for (const [k, t] of Object.entries(T)) {
    const v = verdicts(t);
    out.push(`| ${k === "outline" ? "ast-grep outline" : k === "flow" ? "flow_*" : k} | ${pct(t.chose.hit, t.chose.n)}${k === "grep" ? ` · bash grep ${pct(t.situations.filter((x) => x.kind === "use").reduce((a, x) => a + x.bash, 0), t.chose.n)}` : ""}${Object.keys(t.views ?? {}).length ? ` · 보기 ${Object.entries(t.views).map(([v, n]) => `${v} ${n}`).join(" · ")}` : ""} | ${pct(t.held.hit, t.held.n)} | ${pct(t.misuse.hit, t.misuse.n)} | ${help(t.help)} | ${Object.entries(v).filter(([, x]) => x !== true).map(([n, x]) => `${NAME[n]}${x === null ? "(재지 못함)" : ""}`).join(", ") || "모두 합격"} |`);
  }
  for (const [k, t] of Object.entries(T)) {
    const g = k === "grep";   // 같은 일을 bash 의 grep 으로 했는지 함께 보인다
    out.push("", `${k}`, "", `| 상황 | 기대 | 쓴 실행 |${g ? " bash grep |" : ""} 결과 PASS |`, `| --- | --- | --- |${g ? " --- |" : ""} --- |`);
    for (const s of t.situations) out.push(`| ${s.where} | ${s.kind === "use" ? "씀" : "쓰지 않음"} | ${pct(s.used, s.n)} |${g ? ` ${pct(s.bash, s.n)} |` : ""} ${pct(s.pass, s.n)} |`);
  }
  return out;
}

/** 표에 적힌 상황이 실제 시나리오인지, 도구마다 3개 · 2개 이상인지 (단위 시험) */
export function situationProblems() {
  return Object.entries(SITUATIONS).flatMap(([k, s]) => [
    ...(s.use.length < 3 ? [`${k}: 써야 할 상황 ${s.use.length}`] : []), ...(s.avoid.length < 2 ? [`${k}: 쓰지 않아야 할 상황 ${s.avoid.length}`] : []),
    ...[...s.use, ...s.avoid].filter((w) => { const [a, b] = w.split("/"); return !SUITES[a]?.list.some((x) => x.id === b); }).map((w) => `${k}: 없는 시나리오 ${w}`)]);
}
