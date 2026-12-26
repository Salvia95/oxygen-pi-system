// suite 목록: 시나리오 · 결과 파일 · 기본값을 한곳에 (run.mjs · report.mjs · plan.mjs 가 같이 쓴다)
//   flow: oxy-flow 의 기본값. 예전 suite 는 off 그대로라 예전 기록과 비교할 수 있다. 켜고 재려면 --flow on
//   multi: 여러 단계 작업 (도구 호출 · 시간 한도를 넉넉히, python 숨김) · long: 자식 pi 까지 돌아 한 번에 오래 걸림 (runMin 분)
import { SCENARIOS } from "./scenarios.mjs";
import { COMBO } from "./combo.mjs";
import { HABIT } from "./habit.mjs";
import { DELEGATE } from "./delegate.mjs";
import { EXPLORE, PARALLEL } from "./explore.mjs";
import { IMPACT } from "./impact.mjs";
import { TASK } from "./task.mjs";
import { TOOLS } from "./tools.mjs";
import { MOCK } from "./mock.mjs";

const S = (list, results, o = {}) => ({ list, results, flow: "off", multi: true, long: false, maxCalls: 25, minutes: 40, runMin: 7, ...o });
export const SUITES = {
  base: S(SCENARIOS, "results.jsonl", { multi: false, maxCalls: 8, minutes: 8 }),
  combo: S(COMBO, "results-combo.jsonl"),
  habit: S(HABIT, "results-habit.jsonl"),
  delegate: S(DELEGATE, "results-delegate.jsonl", { long: true, runMin: 15 }),
  explore: S(EXPLORE, "results-explore.jsonl", { long: true, maxCalls: 40, runMin: 15 }),
  parallel: S(PARALLEL, "results-parallel.jsonl", { long: true, maxCalls: 80, runMin: 25 }),
  impact: S(IMPACT, "results-impact.jsonl", { long: true, maxCalls: 80, runMin: 25 }),
  task: S(TASK, "results-task.jsonl", { flow: "on", long: true, maxCalls: 80, minutes: 120, runMin: 15 }),
  tools: S(TOOLS, "results-tools.jsonl", { flow: "on", long: true, maxCalls: 40, minutes: 90, runMin: 15 }),
  mock: S(MOCK, "results-mock.jsonl", { flow: "on", long: true, maxCalls: 40, runMin: 2 }),   // --results 로 임시 파일에만 쓴다 (mock-e2e.mjs)
};
