// 가장 최근 요청의 컨텍스트 계산을 메모리에 둔다 (docs/context-view-spec.md §4). 파일에 쓰지 않는다.
// 계산은 context-breakdown.ts 의 순수 함수이고, 여기는 pi 이벤트를 받아 그 결과를 들고 있는 얇은 층이다.
// 어떤 경우에도 pi 의 요청 경로로 예외를 내보내지 않는다.
import {
  type Breakdown, type Measure, type MeasureOptions, type StartOptions, type ToolLike, type UsageInput,
  appendMessage, buildBreakdown, compactionSettings, measureRequest, measureStart, rolloverSetting,
} from "./context-breakdown.ts";

/** 처음부터 실리는 종류: 세션에 저장된 시스템 메시지가 있으면 그 값이 우선, 없을 때만 시작 옵션에서 센 값 */
const START_IDS = ["system", "tools", "skills", "files"] as const;

export class ContextTracker {
  private measure: Measure | null = null;

  /** context_with_system: 요청마다 한 번. 메시지가 배열이 아니거나 계산이 실패하면 앞의 계산을 그대로 둔다 */
  onRequest(messages: unknown, opts: MeasureOptions): void {
    if (!Array.isArray(messages)) return;
    try { this.measure = measureRequest(messages, opts); } catch { /* 앞의 계산을 둔다 */ }
  }

  /** message_end: 응답 · 도구 결과가 끝나면 종류에 더한다 (다음 요청이 새로 센 값으로 바꾼다) */
  onMessageEnd(message: unknown): void {
    if (!this.measure || !message) return;
    try { this.measure = appendMessage(this.measure, message); } catch { /* 앞의 계산을 둔다 */ }
  }

  /** 압축 직후: 대화는 남은 메시지로 다시 세고, 처음부터 실리는 것(시스템 · 도구 · 스킬 · 지침)은 앞의 계산에서 이어 받는다 */
  afterCompaction(messages: unknown): void {
    try {
      const next = measureRequest(messages, { source: "compaction" });
      const prev = this.measure;
      if (prev) for (const id of ["system", "tools", "skills", "files"] as const) next.categories[id] = prev.categories[id];
      this.measure = next;
    } catch { /* 앞의 계산을 둔다 */ }
  }

  /**
   * 이어 받은 세션(세션 시작에 메시지가 이미 있음): 세션의 메시지로 센다. 처음부터 실리는 것은 세션에 저장된 시스템 메시지에서, 없으면 시작 옵션에서 센 값으로 채운다.
   * 메시지가 없으면 심지 않는다. 다음 요청이 실제 요청으로 센 값으로 바꾼다.
   */
  seed(messages: unknown, start: Measure | null): void {
    if (!Array.isArray(messages) || messages.length === 0) return;
    try {
      const next = measureRequest(messages, { source: "resume" });
      if (start) for (const id of START_IDS) if (next.categories[id].tokens === 0) next.categories[id] = start.categories[id];
      this.measure = next;
    } catch { /* 심지 못하면 요청 전으로 둔다 */ }
  }

  /** 이어 받은 세션의 처음부터 실리는 것을, 옵션이 갖춰진 뒤(뷰를 열 때)의 값으로 다시 채운다. 실제 요청으로 센 값은 그대로 둔다 */
  refreshStart(start: Measure | null): void {
    const cur = this.measure;
    if (!cur || cur.source !== "resume" || !start) return;
    const categories = { ...cur.categories };
    for (const id of START_IDS) if (categories[id].tokens === 0) categories[id] = start.categories[id];
    this.measure = { ...cur, categories };
  }

  reset(): void { this.measure = null; }
  latest(): Measure | null { return this.measure; }
}

export interface BreakdownDeps {
  tracker: ContextTracker;
  usage: UsageInput | undefined;
  model: { provider?: string; id?: string } | undefined;
  /** pi.getSettings() */
  settings: unknown;
  /** 작업 기록이 있는가 (oxy-flow 의 공유 요약 hasContent) */
  workRecord: boolean;
  /** 요청 전이면 옵션에서 센다 (ctx.getSystemPromptOptions() · pi.getAllTools()) */
  start?: () => { options: StartOptions | undefined; tools: readonly ToolLike[] | undefined };
}

/** 뷰가 열릴 때 부른다: 지금 계산 + 서버 총합 + 실제 설정의 지점 → 그릴 모양. 요청을 보내지 않는다 */
export function currentBreakdown(d: BreakdownDeps): Breakdown {
  let measure = d.tracker.latest();
  if (!measure && d.start) {
    try { const s = d.start(); measure = measureStart(s.options, s.tools); } catch { measure = null; }
  }
  const window = d.usage?.contextWindow ?? 0;
  return buildBreakdown(measure, d.usage, { window, rollover: rolloverSetting(), workRecord: d.workRecord, compaction: compactionSettings(d.settings, d.model) });
}
