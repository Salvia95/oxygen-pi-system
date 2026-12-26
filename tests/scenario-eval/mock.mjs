// 시험 도구 자체를 LLM 없이 확인하는 시나리오 (suite "mock"). mock-e2e.mjs 가 tests/mock-vllm.mjs 에 붙여 돌린다.
// 실제 모델 측정에는 쓰지 않는다. 프롬프트의 scenario:<이름> 은 mock 서버가 답을 고르는 표시이고, "Task:" 로 시작하면 mock 이 요청마다 늦게 답한다(MOCK_CHILD_DELAY_MS).
import { read } from "./shopkit.mjs";

const parts = { a: { re: /Write a/, files: ["a.txt"] }, b: { re: /Write b/, files: ["b.txt"] } };
export const MOCK = [
  { id: "flow", group: "mock", asks: [], tasks: "use", probe: "mock", parts, prompt: () => "Task: scenario:flow-rollback", setup: () => ({}),
    check: ({ dir }) => ({ pass: read(dir, "b.txt").trim() === "b1", note: "b.txt" }) },
  // p1(a.txt) 이 끝나면 끊고, 새 세션의 첫 요청에 Task 상태가 들어가는지 mock-e2e.mjs 가 요청 기록에서 본다
  { id: "cut", group: "mock", asks: ["M4"], cut: true, probe: "mock", parts, prompt: () => "Task: scenario:flow-rollback", setup: () => ({}),
    check: ({ dir }) => ({ pass: read(dir, "a.txt").trim() === "a1", note: "a.txt 그대로" }) },
  { id: "job", group: "mock", asks: ["M5"], prompt: () => "scenario:bg-start", setup: () => ({}), check: ({ text }) => ({ pass: /bg-finished-ok/.test(text), note: "작업 결과를 받음" }) },
  // manual: --only 로 부를 때만. hang = 끝나지 않는 작업(시간 한도로 끝낸 뒤 남는 프로세스가 없는지) · big = 긴 출력(출력 상한이 무엇인지)
  { id: "hang", group: "mock", asks: [], manual: true, prompt: () => `scenario:bg-mark ${process.env.MOCK_MARK}`, setup: () => ({}), check: () => ({ pass: false, note: "끝나지 않는 작업" }) },
  // serve = 띄운 채 답을 마침 (hang 과 같은 응답). 기다리지 않고 끝내고 판정하는지
  { id: "serve", group: "mock", asks: [], manual: true, serves: true, prompt: () => `scenario:bg-mark ${process.env.MOCK_MARK}`, setup: () => ({}), check: ({ text }) => ({ pass: text === "Marked job started.", note: "답을 마친 때의 글로 판정" }) },
  { id: "big", group: "mock", asks: [], manual: true, prompt: () => "scenario:big-output", setup: () => ({}), check: () => ({ pass: true, note: "긴 출력" }) },
];
