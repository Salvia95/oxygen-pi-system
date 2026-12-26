// 구성 A ~ E 를 재려면 몇 번 돌리고 얼마쯤 드는가 (docs/system-prompt-spec.md §5 "비교하는 구성"). 아무것도 실행하지 않고, LLM 연결 · 키도 읽지 않는다.
//   node plan.mjs [--repeat 3] [--config A,C] [--commands]
// 다섯 구성은 문구만 다르다: 모두 같은 커밋(같은 확장 · 템플릿 · 도구 목록)에서 재고, 기록의 code 해시가 다르면 report.mjs 가 견주지 않는다.
//   그래서 A 는 예전 버전이 아니라 "지금 코드 + 지금 문구" 다 (--baseline). agent/ 에 SYSTEM.md 가 이미 있으면 A 를 잴 수 없어 멈춘다
// 추정의 근거: results*.jsonl 의 Haiku low 기록. 이미 재 본 시나리오는 그 평균 요청 수, 새 시나리오는 아래 REQ 의 가정(요청 수).
//   요청 하나의 입력 · 비용은 실행이 길수록 커지므로(대화가 쌓인다) 실행의 요청 수 구간(BUCKETS)마다 따로 낸 평균을 쓴다.
// 기록은 모두 oxy-flow 를 끄고 잰 것이므로 켠 구성에는 FLOW_EXTRA 를 곱한다 (가정). 첫 구성 A 를 한 번 돌린 뒤 실제 값으로 바꿔 다시 본다.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SUITES } from "./suites.mjs";
import { baselineProblem } from "./prompt-set.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODEL = "anthropic-claude/claude-haiku-5-5:low";
const RUN = ["base", "combo", "habit", "delegate", "task", "tools"];
export const CONFIGS = {
  A: { title: "지금 문구 + oxy-flow 켬 (같은 코드)", args: "--baseline", ready: "됨" },
  B: { title: "새 구조, Task · Job 자리에 지금 문구", args: "--prompt <B 문구 폴더>", ready: "문구 폴더를 만들어야 함" },
  C: { title: "§4 초안 전체", args: "--prompt agent/templates/system-prompt", ready: "문구가 확정돼야 함" },
  D: { title: "C + 도구 이름 task_* · job_*", args: "--prompt <D 문구 폴더>", ready: "이름을 바꾸는 코드가 다섯 구성에 모두 들어 있고 스위치(--set)로만 켜져야 함 (recorder.mjs 의 ALIAS 도 맞춘다)" },
  E: { title: "C + 끝난 subagent 에 이어서 시키기", args: "--prompt <E 문구 폴더> --set OXY_SUBAGENT_RESUME=on", ready: "문구 폴더와 M9 상황이 있어야 함 (기능은 스위치로 켜고, 나머지 구성은 꺼 둔다)" },
};
/** 새 시나리오의 요청 수 (가정). task 는 부분마다 읽기 · 고치기 · 테스트 · 상태 바꾸기, cut 은 두 실행을 합친 값 */
const REQ = { "task-use": 22, "task-avoid": 4, "task-cut": 28, "task-job": 16, "task-rule": 10, tools: 5, "tools/sub-multi": 8, "tools/bg-load": 10, "tools/bg-server": 9, "tools/ol-map": 4 };
const FLOW_EXTRA = 1.2;
const SKILL_EVAL = 36;   // M1: tests/skill-eval 의 문장 수 (문장마다 요청 하나. 첫 요청을 잡는 pi 는 mock 이라 비용이 없다)

export function records() {
  return Object.values(SUITES).map((s) => path.join(HERE, s.results)).filter((f) => fs.existsSync(f))
    .flatMap((f) => fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => ({ ...JSON.parse(l), file: path.basename(f) }))).filter((r) => r.model === MODEL && r.requests > 0);
}

/** 실행 하나의 요청 수 구간. 구간마다 요청 하나당 입력 · 출력 · 비용이 다르다 */
const BUCKETS = [[1, 3], [4, 6], [7, 10], [11, Infinity]];
export function perRequest(rows) {
  const avg = (rs) => { const req = rs.reduce((a, r) => a + r.requests, 0), f = (g) => rs.reduce((a, r) => a + g(r), 0) / req; return { runs: rs.length, inTok: f((r) => r.inTok), outTok: f((r) => r.outTok), cost: f((r) => (r.cost ?? 0) + (r.child?.cost ?? 0)) }; };
  const all = avg(rows);
  return BUCKETS.map(([lo, hi]) => { const rs = rows.filter((r) => r.requests >= lo && r.requests <= hi); return { lo, hi, ...(rs.length ? avg(rs) : all) }; });
}

/** 구성 하나를 한 번 도는 데: { runs(시나리오), pi(pi 실행), requests, inTok, outTok, cost } 와 suite 별 */
export function estimate(rows) {
  const per = perRequest(rows), of = (n) => per.find((b) => n < b.hi + 1) ?? per.at(-1);
  const add = (out, n, sessions = 1) => { const b = of(n / sessions); out.requests += n; out.inTok += n * b.inTok; out.outTok += n * b.outTok; out.cost += n * b.cost; };
  const suites = Object.fromEntries(RUN.map((name) => {
    const out = { runs: 0, pi: 0, requests: 0, measured: 0, inTok: 0, outTok: 0, cost: 0 };
    for (const s of SUITES[name].list) {
      const mine = rows.filter((r) => r.file === SUITES[name].results && r.scenario === s.id);
      out.runs++; out.pi += s.cut ? 2 : 1; out.measured += mine.length ? 1 : 0;
      add(out, mine.length ? (mine.reduce((a, r) => a + r.requests, 0) / mine.length) * FLOW_EXTRA : REQ[`${name}/${s.id}`] ?? REQ[s.group], s.cut ? 2 : 1);   // M4 는 두 세션으로 나뉜다
    }
    return [name, out];
  }));
  const m1 = { runs: SKILL_EVAL, pi: 0, requests: 0, measured: SKILL_EVAL, inTok: 0, outTok: 0, cost: 0 };
  for (let i = 0; i < SKILL_EVAL; i++) add(m1, 1);
  suites["skill-eval"] = m1;
  const total = { runs: 0, pi: 0, requests: 0, inTok: 0, outTok: 0, cost: 0 };
  for (const s of Object.values(suites)) for (const k of Object.keys(total)) total[k] += s[k];
  return { per, suites, total };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), val = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const n = Number(val("--repeat", 3)), only = val("--config", Object.keys(CONFIGS).join(",")).split(",");
  const rows = records(), e = estimate(rows);
  const M = (x) => `${(x / 1e6).toFixed(1)}M`;
  console.log("요청 하나의 크기 (Haiku low 기록, 출력 상한이 낮던 때의 값이라 제품 기본값으로 재면 더 크다)\n\n| 실행의 요청 수 | 기록 | 입력 토큰 | 출력 토큰 | 비용 |\n| --- | --- | --- | --- | --- |");
  for (const b of e.per) console.log(`| ${b.lo}${b.hi === Infinity ? " 이상" : ` ~ ${b.hi}`} | ${b.runs} | ${Math.round(b.inTok)} | ${Math.round(b.outTok)} | $${b.cost.toFixed(5)} |`);
  console.log("\n한 구성을 한 번 도는 양\n\n| suite | 시나리오 | pi 실행 | 요청 (추정) | 입력 토큰 | 비용 | 요청 수의 근거 |\n| --- | --- | --- | --- | --- | --- | --- |");
  for (const [k, s] of Object.entries(e.suites)) console.log(`| ${k} | ${s.runs} | ${s.pi || "-"} | ${Math.round(s.requests)} | ${M(s.inTok)} | $${s.cost.toFixed(3)} | ${k === "skill-eval" ? "문장마다 요청 1" : s.measured === s.runs ? `기록 평균 × ${FLOW_EXTRA}` : s.measured ? `기록 ${s.measured} · 가정 ${s.runs - s.measured}` : "가정"} |`);
  const t = e.total;
  console.log(`| 합계 | ${t.runs} | ${t.pi} | ${Math.round(t.requests)} | ${M(t.inTok)} | $${t.cost.toFixed(3)} | |\n`);
  console.log(`| 구성 | 내용 | 반복 | 시나리오 실행 | pi 실행 | 요청 | 입력 토큰 | 출력 토큰 | 비용 (추정 ~ 2배) | 준비 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`);
  for (const k of only) console.log(`| ${k} | ${CONFIGS[k].title} | ${n} | ${t.runs * n} | ${t.pi * n} | ${Math.round(t.requests * n)} | ${M(t.inTok * n)} | ${M(t.outTok * n)} | $${(t.cost * n).toFixed(2)} ~ $${(t.cost * n * 2).toFixed(2)} | ${CONFIGS[k].ready} |`);
  const c = only.length;
  console.log(`| 합계 | | | ${t.runs * n * c} | ${t.pi * n * c} | ${Math.round(t.requests * n * c)} | ${M(t.inTok * n * c)} | ${M(t.outTok * n * c)} | $${(t.cost * n * c).toFixed(2)} ~ $${(t.cost * n * c * 2).toFixed(2)} | |`);
  console.log("\nM9(이어서 시키기) 상황 5개는 아직 없어 E 에 들어 있지 않다. 맡긴 subagent 의 요청은 기록에서 비용으로만 들어 있다.");
  if (args.includes("--commands")) {
    const why = only.includes("A") ? baselineProblem(path.resolve(HERE, "../../agent")) : null;
    if (why) { console.error(why); process.exit(1); }
    console.log("\n# 다섯 구성을 모두 같은 커밋에서 잰다. 사이에 agent/extensions · agent/templates 를 고치면 code 해시가 달라져 견줄 수 없다");
    for (const k of only) {
      console.log(`\n# ${k}: ${CONFIGS[k].title} (${CONFIGS[k].ready})`);
      // M1: agent = llm.json · secrets.json 이 있는 폴더 (run.sh 가 쓰는 저장소의 agent. 설치본의 연결을 쓰려면 그 agent 폴더로)
      console.log(`for r in $(seq ${n}); do bash tests/skill-eval/run-claude.sh agent ${MODEL} -r$r --as ${k} --flow on ${CONFIGS[k].args}; done`.replace(/ ;/, ";"));
      for (const s of RUN) console.log(`for r in $(seq ${n}); do bash tests/scenario-eval/run.sh ${k}-r$r --suite ${s} --flow on --model anthropic-claude/claude-haiku-5-5 --thinking low ${CONFIGS[k].args}; done`.replace(/ ;/, ";"));
    }
  }
}
