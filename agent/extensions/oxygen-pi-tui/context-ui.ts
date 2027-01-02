// 컨텍스트 뷰를 pi 에 붙인다 (docs/context-view-spec.md §2 §3). 그리기 · 키는 context-view.ts 의 순수 함수.
// oxy-monitor 와는 globalThis[Symbol.for("oxy.ctx")] 로만 이어진다: 키 초점은 그쪽이 쥐고, 여기는 `ctx …` 를 그리고 뷰를 연다.
// 어느 쪽이 꺼져 있어도 다른 쪽은 제 일을 한다 (oxy-monitor 가 꺼져 있으면 클릭 · /context 만, 이 확장이 꺼져 있으면 ctx 항목이 없다).
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Component, OverlayHandle, OverlayOptions, TUI } from "@earendil-works/pi-tui";
import { brandEnv, brandFg } from "./brand.ts";
import { type Breakdown, type CategoryId, compactionSettings, measureStart, thresholds } from "./context-breakdown.ts";
import { type ContextTracker, currentBreakdown } from "./context-tracker.ts";
import { type ViewKey, type ViewState, type ViewStyle, detailCapacity, initialViewState, nextViewState, renderContextView, viewWidth } from "./context-view.ts";
import { usageLevelAt } from "./editor.ts";
import { type Glyphs } from "./glyphs.ts";
import type { Measure } from "./layout.ts";

/** oxy-monitor/index.ts 의 CtxShared 와 같은 모양 */
export interface CtxShared {
  available(): boolean;
  isOpen(): boolean;
  toggle(): void;
  setSelected(on: boolean): void;
  setBarRows(n: number): void;
}

/** pi-tui 의 matchesKey · 폭 계산: 단위 테스트가 pi 패키지 없이 이 파일을 읽을 수 있도록 받는다 */
export interface UiDeps { matches(data: string, key: string): boolean; measure: Measure }

export const CTX_KEY = Symbol.for("oxy.ctx");

/** 푸터 한 줄. 입력창 아래에 있는 다른 것은 바(oxy-monitor 가 줄 수를 알려 준다)뿐이다 */
const FOOTER_ROWS = 1;

/** 종류의 색: 테마 토큰 (시스템 프롬프트만 pi 보라 = brand purple) */
const CAT_TOKEN: Record<Exclude<CategoryId, "system">, string> = {
  tools: "syntaxType", skills: "muted", files: "text", summary: "muted", messages: "syntaxVariable", results: "accent", work: "syntaxString",
};

/** 테마 → 뷰 색. 색 값은 테마 토큰과 brand.ts 에서만 온다 */
export function viewStyle(theme: any): ViewStyle {
  const env = brandEnv(theme);
  const fg = (t: string) => (s: string) => theme.fg(t, s);
  return {
    noColor: Boolean(env.noColor),
    frame: (s) => brandFg("mid", s, env),
    text: fg("text"),
    bold: (s) => theme.bold(s),
    muted: fg("muted"),
    warning: fg("warning"),
    brand: (s) => brandFg("sage", s, env),
    rowSel: (s) => theme.bg("selectedBg", s),
    cat: (id, s) => (id === "system" ? brandFg("purple", s, env) : theme.fg(CAT_TOKEN[id], s)),
    free: fg("dim"),
  };
}

/** 창 높이 · 위치: 입력창(자동완성 줄 · 여러 줄 포함) 위, 오른쪽 끝 */
export function viewLayout(rows: number, cols: number, editorRows: number, barRows: number): { width: number; height: number; bottom: number } {
  const bottom = Math.max(0, editorRows) + FOOTER_ROWS + Math.max(0, barRows);
  return { width: viewWidth(cols), height: Math.max(0, rows - bottom), bottom };
}

export class ContextUi {
  private ctx: ExtensionContext | null = null;
  private selected = false;
  private barRows = 0;
  private editorRows = 3;
  private handle: OverlayHandle | null = null;
  private finish: (() => void) | null = null;
  private tuiRef: TUI | null = null;
  private state: ViewState = initialViewState();
  private pi: ExtensionAPI;
  private tracker: ContextTracker;
  private glyphs: Glyphs;
  private deps: UiDeps;

  constructor(pi: ExtensionAPI, tracker: ContextTracker, glyphs: Glyphs, deps: UiDeps) {
    this.pi = pi; this.tracker = tracker; this.glyphs = glyphs; this.deps = deps;
  }

  /** 공유 표면을 내놓는다 (session_start 마다 불러도 된다) */
  publish(): void {
    const self = this;
    (globalThis as any)[CTX_KEY] = {
      available: () => self.ctx !== null,
      isOpen: () => self.handle !== null,
      toggle: () => self.toggle(),
      setSelected: (on: boolean) => { self.selected = on; self.ctx && self.requestRender(); },
      setBarRows: (n: number) => { self.barRows = n; },
    } satisfies CtxShared;
  }
  unpublish(): void { delete (globalThis as any)[CTX_KEY]; }

  /** 입력창을 붙였을 때(TUI)만 ctx 항목이 있다. 떼면 뷰도 닫는다 */
  bind(ctx: ExtensionContext | null): void {
    if (!ctx) this.close();
    this.ctx = ctx;
    if (!ctx) this.selected = false;
  }

  isAvailable(): boolean { return this.ctx !== null; }
  isSelected(): boolean { return this.selected; }
  isOpen(): boolean { return this.handle !== null; }
  setEditorRows(n: number): void { this.editorRows = n; }
  private requestRender(): void { try { this.tuiRef?.requestRender(); } catch { /* 화면이 이미 닫힘 */ } }

  /** 입력창 테두리의 `ctx …` 색 기준: 자동 압축 지점 − 5%p (없으면 85%). 창 크기는 그리는 쪽이 이미 읽은 값을 받는다 */
  autoCompactPercent(ctx: ExtensionContext, window: number | null | undefined): number | null {
    try {
      const t = thresholds({ window: window ?? 0, rollover: { enabled: false, pct: 0 }, workRecord: false, compaction: compactionSettings(this.pi.getSettings(), ctx.model) });
      return t.autoCompact?.percent ?? null;
    } catch { return null; }
  }
  level(ctx: ExtensionContext, percent: number | null | undefined, window: number | null | undefined) { return usageLevelAt(percent, this.autoCompactPercent(ctx, window)); }

  breakdown(ctx: ExtensionContext): Breakdown {
    const start = () => ({ options: (ctx as any).getSystemPromptOptions?.(), tools: this.pi.getAllTools() });
    if (this.tracker.latest()?.source === "resume") try { const s = start(); this.tracker.refreshStart(measureStart(s.options, s.tools)); } catch { /* 세션 시작 때 센 값을 둔다 */ }
    let work = false;
    try { work = Boolean((globalThis as any)[Symbol.for("oxy.flow")]?.summary?.()?.hasContent); } catch { /* 작업 기록을 모르면 없는 것으로 */ }
    return currentBreakdown({
      tracker: this.tracker,
      usage: (() => { try { return ctx.getContextUsage(); } catch { return undefined; } })(),
      model: ctx.model,
      settings: (() => { try { return this.pi.getSettings(); } catch { return undefined; } })(),
      workRecord: work,
      start,
    });
  }

  toggle(): void { if (this.handle) this.close(); else this.open(); }

  close(): void {
    const f = this.finish;
    this.finish = null;
    this.handle = null;
    try { f?.(); } catch { /* 이미 닫힘 */ }
  }

  open(): void {
    const ctx = this.ctx;
    if (!ctx || ctx.mode !== "tui" || this.handle) return;
    this.state = initialViewState(this.breakdown(ctx).categories[0]?.id);
    const self = this;
    const opts: OverlayOptions = { anchor: "bottom-right", width: 60, margin: { bottom: 4 } };
    const place = (tui: TUI) => {
      const l = viewLayout(tui.terminal.rows, tui.terminal.columns, self.editorRows, self.barRows);
      const changed = opts.width !== l.width || (opts.margin as any)?.bottom !== l.bottom;
      opts.width = l.width;
      opts.margin = { bottom: l.bottom };
      return { l, changed };
    };
    void ctx.ui.custom<void>((tui, theme, _kb, done) => {
      self.tuiRef = tui;
      place(tui);
      self.finish = () => done();
      const st = viewStyle(theme);
      const comp: Component & { dispose(): void } = {
        render(width: number): string[] {
          const { l, changed } = place(tui);
          if (changed) queueMicrotask(() => self.requestRender());   // 폭 · 자리는 그리기 전에 정해지므로 바뀐 뒤 한 번 더
          if (!self.ctx) return [];
          return renderContextView({ m: self.deps.measure, g: self.glyphs, width, height: l.height, breakdown: self.breakdown(self.ctx), modelId: self.ctx.model?.id, state: self.state, st });
        },
        handleInput(data: string) {
          // Ctrl+C · Ctrl+D 는 뷰만 닫는다 (이 창이 키를 받는 동안 pi 의 종료 키로 새지 않는다)
          if (self.deps.matches(data, "ctrl+c") || self.deps.matches(data, "ctrl+d")) { self.close(); return; }
          const key: ViewKey | null = (["up", "down", "enter", "escape"] as const).find((k) => self.deps.matches(data, k)) ?? null;
          if (!key || !self.ctx) return;
          const l = place(tui).l;
          const r = nextViewState(self.state, key, self.breakdown(self.ctx), detailCapacity(l.height));
          self.state = r.state;
          if (r.close) self.close(); else tui.requestRender();
        },
        handleMouse() { return { handled: true }; },   // 뷰 안의 클릭은 아래 입력창으로 새지 않는다
        invalidate() {},
        dispose() { self.handle = null; self.finish = null; self.requestRender(); },
      };
      return comp;
    }, { overlay: true, overlayOptions: opts, onHandle: (h) => { self.handle = h; } }).catch(() => { self.handle = null; self.finish = null; });
  }
}

/** /context 명령의 본문: TUI 가 아니면 아무 일도 하지 않고, Oxygen 화면이 꺼져 있으면 켜는 법을 알린다 */
export function runContextCommand(ui: ContextUi, ctx: ExtensionContext): void {
  if (ctx.mode !== "tui") return;
  if (!ui.isAvailable()) { ctx.ui.notify("Oxygen 화면이 꺼져 있어 컨텍스트 뷰를 열 수 없습니다. /oxygen-pi-tui on 으로 켜세요.", "warning"); return; }
  ui.toggle();
}

/** 입력창 아랫줄 클릭: `ctx …` 범위 안이면 뷰 토글, 그 밖의 클릭은 열려 있는 뷰를 닫는다. 토글했으면 true (이벤트를 여기서 끝낸다) */
export function handleCtxClick(
  ui: { isOpen(): boolean; toggle(): void; close(): void },
  e: { type: string; button?: string; x: number; y: number },
  borderRow: number,
  span: { start: number; end: number } | null,
): boolean {
  if (e.type !== "click" || e.button !== "left") return false;
  if (borderRow >= 0 && span && e.y === borderRow && e.x >= span.start && e.x < span.end) { ui.toggle(); return true; }
  if (ui.isOpen()) ui.close();
  return false;
}
