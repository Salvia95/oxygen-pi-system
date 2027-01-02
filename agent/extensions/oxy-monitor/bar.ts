// 하단 바 (docs/monitor-spec.md §2, 모양은 docs/ui-unify-spec.md §2.2): 입력창 아래 한 줄.
// 항목 Flow · Jobs · ctx 를 키보드(빈 입력창에서 ↓ → ←→ → Enter)나 클릭으로 켜고 끈다.
//    ◐ Flow: 2/5   ◐ Jobs: 1
// ctx 는 입력창 아랫줄의 `ctx …` 부분이다 (oxygen-pi-tui 가 그린다, docs/context-view-spec.md §2): 이 줄에는 그리지 않고 고르는 차례만 센다.
// 상태 → 항목 · 줄 · 클릭 범위를 만드는 순수 함수만 둔다 (색 · 기호 · 폭 계산은 받는다).

export type BarKind = "flow" | "jobs" | "ctx";
/** 이 줄에 그려지고 클릭 범위가 있는 항목 */
export type DrawnKind = Exclude<BarKind, "ctx">;
/** 실행 중 · 대기 / 최근 2분 안에 끝남 / 그 가운데 실패 */
export interface JobsSummary { active: number; recent: number; failed?: number }
export interface FlowSummary { hasContent: boolean; done: number; total: number; node: string }
/** 항목 앞 기호가 보일 상태: 진행 중(스피너) · 끝남(✓) · 실패(×) · 할 것 없음(·) */
export type BarState = "running" | "ok" | "fail" | "idle";
export interface BarItem { kind: BarKind; label: string; open: boolean; state: BarState }
export interface BarRange { kind: DrawnKind; start: number; end: number }  // 표시 열 [start, end)

/**
 * 바에 보일 항목 (사용자, 2026-11-13: "Flow: n/n Jobs: n 과 같이 콜론 … Jobs 가 0 일 때도 표시"):
 *   Flow: 기록이 있을 때 `Flow: 3/7` (계획이 없으면 마지막 단계 `Flow: n4`)
 *   Jobs: oxy-jobs 가 있으면 늘 `Jobs: <실행 중 · 대기 수>` (0 이어도 보여 Job Monitor 를 열 수 있다)
 * 모니터가 열려 있으면 내용이 없어도 보인다 (닫을 수 있게). 순서는 Flow → Jobs → ctx.
 * ctx: 입력창의 `ctx …` 를 그리는 쪽(oxygen-pi-tui)이 있을 때만 (ctxAvailable). 컨텍스트 뷰가 열려 있으면 open.
 */
export function barItems(jobs: JobsSummary | null, flow: FlowSummary | null, open: Set<string>, ctx: { available: boolean; open: boolean } = { available: false, open: false }): BarItem[] {
  const items: BarItem[] = [];
  if (flow?.hasContent || open.has("flow")) {
    const p = flow?.total ? `${flow.done}/${flow.total}` : flow?.node || "-";
    const state: BarState = flow?.total ? (flow.done < flow.total ? "running" : "ok") : "idle";
    items.push({ kind: "flow", label: `Flow: ${p}`, open: open.has("flow"), state });
  }
  if (jobs || open.has("jobs")) {
    const state: BarState = jobs?.active ? "running" : jobs?.failed ? "fail" : jobs?.recent ? "ok" : "idle";
    items.push({ kind: "jobs", label: `Jobs: ${jobs?.active ?? 0}`, open: open.has("jobs"), state });
  }
  if (ctx.available) items.push({ kind: "ctx", label: "ctx", open: ctx.open, state: "idle" });
  return items;
}

export interface BarStyle {
  width: (s: string) => number;
  glyph: (state: BarState) => string;              // 색을 입힌 1칸 기호
  item: (text: string, open: boolean) => string;   // 열린 모니터는 시그니처 색
  focus: (text: string) => string;                 // 키보드로 선택한 항목
  hint: (text: string) => string;
}

const GAP = "   ";
const LEAD = 1;   // 왼쪽 여백 1칸 (푸터 · 도구 줄과 같은 시작 칸)

/**
 * 한 줄과 클릭 범위. focus: 키보드로 선택한 항목 (-1 = 없음, ctx 도 센다). 바에 들어온 동안에는 오른쪽에 키 안내.
 * ctx 는 그리지 않는다 (입력창 아랫줄). 그려진 항목이 없어도 ctx 를 골랐으면 키 안내는 이 줄의 왼쪽 끝에 보인다.
 */
export function barLine(items: BarItem[], focus: number, width: number, s: BarStyle): { line: string; ranges: BarRange[] } {
  const ranges: BarRange[] = [];
  let col = LEAD;
  let line = " ".repeat(LEAD);
  let drawn = 0;
  items.forEach((it, i) => {
    if (it.kind === "ctx") return;
    const w = 2 + s.width(it.label);                // 기호 1칸 + 빈칸 + 이름
    if (col + (drawn ? GAP.length : 0) + w > width) return;
    if (drawn) { line += GAP; col += GAP.length; }
    ranges.push({ kind: it.kind, start: col, end: col + w });
    const text = `${s.glyph(it.state)} ${i === focus ? it.label : s.item(it.label, it.open)}`;
    line += i === focus ? s.focus(text) : text;
    col += w;
    drawn++;
  });
  if (focus >= 0) {
    const hint = "←→ 이동  Enter 열기·닫기  ↑ 입력창";
    const gap = drawn ? 4 : 0;
    if (col + gap + s.width(hint) <= width) line += `${" ".repeat(gap)}${s.hint(hint)}`;
  }
  return { line, ranges };
}

/** 클릭한 열의 항목 */
export const itemAt = (ranges: BarRange[], x: number): DrawnKind | undefined => ranges.find((r) => x >= r.start && x < r.end)?.kind;

export type BarKey = "left" | "right" | "enter" | "up" | "escape" | "other";

/**
 * 바에 들어온 동안(focus >= 0)의 키 하나. 컨텍스트 뷰가 열려 있으면 키는 뷰의 것이므로 초점을 놓고 그대로 넘긴다
 * (마우스로 뷰를 열었을 때 바가 Esc · Enter · 방향키를 삼키지 않게).
 */
export function barKeyStep(focus: number, n: number, key: BarKey, ctxOpen: boolean): { focus: number; consume: boolean; activate: boolean } {
  if (ctxOpen) return { focus: -1, consume: false, activate: false };
  const count = Math.max(1, n);
  switch (key) {
    case "right": return { focus: (focus + 1) % count, consume: true, activate: false };
    case "left": return { focus: (focus - 1 + count) % count, consume: true, activate: false };
    case "enter": return { focus, consume: true, activate: true };
    case "up": case "escape": return { focus: -1, consume: true, activate: false };
    default: return { focus: -1, consume: false, activate: false };   // 글자 키: 입력창으로 돌아가며 그대로 입력
  }
}
