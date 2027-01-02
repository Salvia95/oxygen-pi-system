// 입력창 · 푸터를 pi 에 붙인다 (docs/pi-tui-spec.md §5 §6). 그리기는 editor.ts · footer.ts 의 순수 함수.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CustomEditor, type ExtensionAPI, type ExtensionContext, type KeybindingsManager } from "@earendil-works/pi-coding-agent";
import { type EditorTheme, type TUI, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import { enabled, harnessHome } from "../_lib/common.ts";
import { brandEnv, brandFg } from "./brand.ts";
import { type ContextUi, handleCtxClick } from "./context-ui.ts";
import { measure } from "./measure.ts";
import { type RateWindow, rateFull, rateLabel, sharedStats } from "./rate.ts";
import type { TuiConfig } from "./config.ts";
import { bottomLeftLabel, borderLine, modelLabel, rightLabelSpan, topLeftLabel, usageLabel, usageLevel, usageParts, withPrompt } from "./editor.ts";
import { footerLine, footerStatuses } from "./footer.ts";
import { headerLines } from "./header.ts";
import { glyphs, spinnerFrame } from "./glyphs.ts";
import { homePath, widthClass } from "./layout.ts";

export { measure };

/** 화면 상태 (index.ts 가 이벤트로 채운다) */
export interface ChromeState {
  workingSince: number | null;
  cost: number;
  /** vLLM 연결의 1분 요청 · 토큰 수 (rate.ts). 지금 모델이 vLLM 이면 금액 자리에 보인다 */
  rates?: RateWindow;
  isVllm?: (provider: string | undefined) => boolean;
  /** 컨텍스트 뷰 (context-ui.ts): 입력창의 `ctx …` 를 고르고 · 클릭하고 · 여는 쪽 */
  ctxUi?: ContextUi;
}

/** 하단 바(oxy-monitor)가 그려지는가. oxy-monitor 는 OXY_MONITOR 가 꺼져 있지 않으면 psmux 안팎 모두 바를 그린다 (2단계 실측) */
export function barMode(): boolean {
  return enabled("MONITOR");
}

/** 이번 세션 가지(branch)의 어시스턴트 응답 비용 합 */
export function sessionCost(ctx: ExtensionContext): number {
  let cost = 0;
  try {
    for (const e of ctx.sessionManager.getBranch() as any[]) {
      if (e?.type === "message" && e.message?.role === "assistant") cost += Number(e.message.usage?.cost?.total ?? 0) || 0;
    }
  } catch { /* 세션이 바뀌는 중 */ }
  return cost;
}

/** 아랫줄 오른쪽 글에서 `ctx …` 만의 열 범위. 글이 잘렸으면 잘린 만큼 (오른쪽 글은 오른쪽 끝에 붙는다) */
function ctxSpanOf(width: number, wc: ReturnType<typeof widthClass>, left: string, usage: Parameters<typeof usageLabel>[0], sep: string): { start: number; end: number } | null {
  const whole = usageLabel(usage, wc, sep);
  const span = rightLabelSpan(measure, width, left, whole);
  if (!span) return null;
  const ctxW = measure.width(usageParts(usage, wc, sep).ctx);
  return { start: span.start, end: Math.min(span.end, span.start + ctxW) };
}

let rateTimer: ReturnType<typeof setInterval> | null = null;

export function installEditor(pi: ExtensionAPI, ctx: ExtensionContext, cfg: TuiConfig, state: ChromeState): void {
  const g = glyphs(cfg.glyphs);
  class OxygenEditor extends CustomEditor {
    private indicator: any;
    private hiddenAbove = 0;
    /** 마지막으로 그린 아랫줄에서 `ctx …` 가 차지한 열 [start, end) */
    private ctxSpan: { start: number; end: number } | null = null;
    /** 마지막으로 그린 아랫줄 글과 그 줄의 행. 자동완성 목록은 아랫줄 아래에 붙으므로 높이 − 1 이 아니다 */
    private bottomText = "";
    private borderRow = -1;
    constructor(tui: TUI, theme: EditorTheme, kb: KeybindingsManager) {
      super(tui, theme, kb, { paddingX: 3, embedWorkingStatus: true });
      // 1분 윈도우의 값은 쉬는 동안에도 줄어든다: 남은 것이 있으면 5초마다 다시 그린다 (입력창이 바뀌면 앞 타이머를 멈춘다)
      if (rateTimer) clearInterval(rateTimer);
      rateTimer = setInterval(() => { if (state.rates?.active(Date.now())) tui.requestRender(); }, 5000);
      rateTimer.unref?.();
    }
    // pi 는 새 입력창에 사용자 설정 editorPaddingX 를 다시 넣는다. ` › ` 자리(3칸)를 지키려고 늘 3으로 둔다
    setPaddingX(_padding: number): void { super.setPaddingX(3); }
    // pi 가 작업 · 재시도 · 압축 표시를 테두리에 넘긴다 (embedWorkingStatus). 받아 두고 윗줄에 직접 그린다
    setWorkingStatusIndicator(indicator: any): void {
      this.indicator = indicator;
      super.setWorkingStatusIndicator(indicator);
    }
    private paintFor(working: boolean): (s: string) => string {
      const th = ctx.ui.theme;
      return working ? (s: string) => brandFg("sage", s, brandEnv(th)) : (s: string) => this.borderColor(s);
    }
    protected renderTopBorder(width: number, hiddenLineCount: number): string {
      this.hiddenAbove = hiddenLineCount;
      const th = ctx.ui.theme;
      const wc = widthClass(width);
      const kind: string | undefined = this.indicator?.kind;
      const working = Boolean(this.indicator);
      let left: string;
      if (!this.indicator) left = th.fg("text", topLeftLabel(null, hiddenLineCount));
      else if (kind === "working") {
        const since = state.workingSince ?? Date.now();
        const label = topLeftLabel({ frame: spinnerFrame(g, Date.now() - since), seconds: Math.floor((Date.now() - since) / 1000) }, hiddenLineCount);
        left = brandFg("sage", label, brandEnv(th));
      } else {
        left = this.indicator.renderInBorder(Math.max(1, width - 8));   // 재시도 · 압축 등 pi 의 문구 그대로
      }
      const m = ctx.model as any;
      const right = th.fg("muted", modelLabel({ provider: m?.provider, id: m?.id, reasoning: m?.reasoning, thinking: pi.getThinkingLevel() }, wc, g.sep));
      return borderLine(measure, g, width, [g.tl, g.tr], left, right, this.paintFor(working));
    }
    protected renderBottomBorder(width: number, hiddenLineCount: number): string {
      const th = ctx.ui.theme;
      const wc = widthClass(width);
      const u = (() => { try { return ctx.getContextUsage(); } catch { return undefined; } })();
      const prov = ctx.model?.provider;
      const rs = state.rates && state.isVllm?.(prov) ? sharedStats(prov) ?? state.rates.stats(Date.now()) : null;
      const rate = rs ? rateLabel(rs, g.sep) : undefined;
      const usage = { tokens: u?.tokens, contextWindow: u?.contextWindow, percent: u?.percent, cost: state.cost, rate };
      const parts = usageParts(usage, wc, g.sep);
      const ui = state.ctxUi;
      const base = ui ? ui.level(ctx, u?.percent, u?.contextWindow) : usageLevel(u?.percent);
      const lv = rs && rateFull(rs) && base === "normal" ? "warning" : base;
      const tone = (x: string) => th.fg(lv === "normal" ? "muted" : lv, x);
      // 고른 `ctx …` 는 selectedBg + 굵게, 열려 있으면 시그니처 색 굵게 (docs/context-view-spec.md §2). 뒤의 꼬리는 제 모양 그대로
      const ctxPart = ui?.isOpen() ? th.bold(brandFg("sage", parts.ctx, brandEnv(th))) : ui?.isSelected() ? th.bg("selectedBg", th.bold(tone(parts.ctx))) : tone(parts.ctx);
      const right = parts.tail ? `${ctxPart} ${tone(g.sep)} ${tone(parts.tail)}` : ctxPart;
      const bl = bottomLeftLabel(hiddenLineCount);
      this.ctxSpan = ui ? ctxSpanOf(width, wc, bl, usage, g.sep) : null;
      const left = bl ? th.fg("text", bl) : "";   // 한글은 회색으로 쓰지 않는다 (oxygen-design)
      this.bottomText = borderLine(measure, g, width, [g.bl, g.br], left, right, this.paintFor(Boolean(this.indicator)));
      return this.bottomText;
    }
    // 아랫줄의 `ctx …` 를 누르면 컨텍스트 뷰 (열려 있으면 닫기). 뷰가 열려 있을 때 입력창의 다른 곳을 누르면 뷰를 닫는다.
    // 아랫줄의 행은 그릴 때 찾아 둔다 (자동완성 줄 · 여러 줄 입력이 있어도 어긋나지 않는다)
    handleMouse(e: TuiMouseEvent): TuiMouseEventResult | undefined {
      const ui = state.ctxUi;
      if (ui && handleCtxClick(ui, e, this.borderRow, this.ctxSpan)) return { handled: true, render: true };
      return super.handleMouse(e);
    }
    render(width: number): string[] {
      const lines = super.render(width);
      state.ctxUi?.setEditorRows(lines.length);
      this.borderRow = lines.lastIndexOf(this.bottomText);
      if (lines.length >= 3 && this.hiddenAbove === 0) lines[1] = withPrompt(lines[1], ctx.ui.theme.fg("accent", g.prompt));
      return lines;
    }
  }
  ctx.ui.setWorkingIndicator({ frames: [...g.spinner], intervalMs: 150 });
  ctx.ui.setEditorComponent((tui, theme, kb) => new OxygenEditor(tui, theme, kb));
}

export function installFooter(ctx: ExtensionContext, cfg: TuiConfig): void {
  const g = glyphs(cfg.glyphs);
  const bar = barMode();
  ctx.ui.setFooter((tui, theme, data: any) => {
    const unsub = data.onBranchChange?.(() => tui.requestRender());
    return {
      dispose: () => unsub?.(),
      invalidate() {},
      render(width: number): string[] {
        const statuses = footerStatuses(data.getExtensionStatuses?.() ?? new Map(), bar);
        const cwd = homePath(ctx.cwd, homedir());
        return [footerLine(measure, width, cwd, data.getGitBranch?.() ?? undefined, statuses, {
          muted: (s) => theme.fg("muted", s), text: (s) => theme.fg("text", s), accent: (s) => theme.fg("accent", s), sep: g.sep,
        })];
      },
    };
  });
}

/** Oxygen Pi 버전 (설치 폴더의 VERSION 파일) */
export function oxygenVersion(): string {
  const home = harnessHome();
  const file = home ? join(home, "VERSION") : "";
  try { return file && existsSync(file) ? readFileSync(file, "utf8").trim() : ""; } catch { return ""; }
}

/** 헤더 (§3) · 숨긴 생각 라벨 (§4). 브랜치는 띄울 때 한 번 git 으로 읽는다 */
export function installHeader(pi: ExtensionAPI, ctx: ExtensionContext, cfg: TuiConfig): void {
  const g = glyphs(cfg.glyphs);
  const version = oxygenVersion();
  ctx.ui.setHeader((_tui, theme) => {
    const env = () => brandEnv(theme);
    return {
      invalidate() {},
      render(width: number): string[] {
        return headerLines(measure, g, width, widthClass(width), { version }, {
          brand: (s) => theme.bold(brandFg("sage", s, env())), pi: (s) => theme.bold(brandFg("purple", s, env())),
          frame: (s) => brandFg("mid", s, env()), sub: (s) => brandFg("mid", s, env()),
          text: (s) => theme.fg("text", s), muted: (s) => theme.fg("muted", s), accent: (s) => theme.fg("accent", s), env: env(),
        });
      },
    };
  });
  ctx.ui.setHiddenThinkingLabel("생각 과정");
}

export function restoreChrome(ctx: ExtensionContext): void {
  ctx.ui.setHeader(undefined);
  ctx.ui.setHiddenThinkingLabel(undefined);
  ctx.ui.setEditorComponent(undefined);
  ctx.ui.setFooter(undefined);
  ctx.ui.setWorkingIndicator(undefined);
}
