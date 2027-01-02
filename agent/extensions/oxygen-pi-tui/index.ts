/**
 * oxygen-pi-tui: pi 대화 화면(헤더 · 메시지창 · 입력창 · 푸터)을 Oxygen 기준으로 다시 그리고, 기본 도구 출력을 구조화해 보인다.
 * 명세: docs/pi-tui-spec.md. 색 · 글꼴 · 기호 기준: .claude/rules/oxygen-design.md
 *   /oxygen-pi-tui           지금 상태
 *   /oxygen-pi-tui on | off  켜기 · 끄기 (pi 기본 화면으로 되돌림). <agent>/oxygen-pi-tui.json 에 저장
 * 대화형 모드(tui)에서만 동작한다. -p · json · rpc · subagent 에서는 아무것도 하지 않는다.
 * 끄기(이번 실행만): OXY_PI_TUI=off
 */
import { join } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { enabled } from "../_lib/common.ts";
import { measure } from "./measure.ts";
import { type ChromeState, installEditor, installFooter, installHeader, restoreChrome, sessionCost } from "./chrome.ts";
import { type TuiConfig, loadConfig, saveConfig } from "./config.ts";
import { FOLD_KEY, isFolded, registerJobNotices, registerToolRows, setFolded } from "./tools/index.ts";
import { markUser } from "./user.ts";
import { RateWindow, isVllmProvider, usageTokens } from "./rate.ts";
import { measureStart } from "./context-breakdown.ts";
import { ContextTracker } from "./context-tracker.ts";
import { ContextUi, runContextCommand } from "./context-ui.ts";
import { glyphs } from "./glyphs.ts";
import { matchesKey } from "@earendil-works/pi-tui";

export default function (pi: ExtensionAPI) {
  if (!enabled("PI_TUI")) return;
  const file = join(getAgentDir(), "oxygen-pi-tui.json");
  let cfg: TuiConfig = loadConfig(file);
  let applied = false;
  // vLLM 연결: 금액 대신 1분 요청 · 토큰 수 (rate.ts, docs/pi-tui-spec.md §6.1)
  const llmJson = () => (globalThis as any)[Symbol.for("oxy.llm")]?.llm;
  // 컨텍스트 뷰가 쓰는 마지막 요청의 종류별 계산 (docs/context-view-spec.md §4). 메모리에만 둔다
  const context = new ContextTracker();
  const state: ChromeState = { workingSince: null, cost: 0, rates: new RateWindow(), isVllm: (p) => isVllmProvider(p, llmJson()) };

  // 컨텍스트 뷰 (docs/context-view-spec.md). oxy-monitor 와는 oxy.ctx 공유 표면으로만 이어진다
  const ctxUi = new ContextUi(pi, context, glyphs(cfg.glyphs), { matches: (d, k) => matchesKey(d, k as any), measure });
  state.ctxUi = ctxUi;

  let offKeys: (() => void) | undefined;
  /**
   * 도구 줄 접기 (docs/pi-tui-spec.md §4): 입력창이 비어 있을 때 Ctrl+K 는 접기 · 풀기. 입력 중의 Ctrl+K 는 pi 의
   * "줄 끝까지 지우기" 그대로 둔다. Ctrl+O(펼치기)는 접힌 것도 푼다 (pi 의 펼치기 동작은 그대로 이어진다).
   * 바꾼 뒤 pi 의 펼침 값을 다시 넣어 모든 도구 줄을 다시 그리게 한다.
   */
  const watchKeys = (ctx: ExtensionContext) => {
    offKeys?.();
    offKeys = ctx.ui.onTerminalInput((data: string) => {
      if (matchesKey(data, FOLD_KEY) && ctx.ui.getEditorText() === "") {
        setFolded(!isFolded());
        // pi 는 같은 값이면 다시 그리지 않는다 (setToolsExpanded 가 그냥 돌아감). 한 번 뒤집었다 되돌려 모든 도구 줄을 다시 그린다
        const target = isFolded() ? false : ctx.ui.getToolsExpanded();
        ctx.ui.setToolsExpanded(!target);
        ctx.ui.setToolsExpanded(target);
        return { consume: true };
      }
      if (matchesKey(data, "ctrl+o") && isFolded()) setFolded(false);
      return undefined;
    });
  };

  const apply = (ctx: ExtensionContext) => {
    if (ctx.mode !== "tui" || !cfg.enabled) return;
    state.cost = sessionCost(ctx);
    installHeader(pi, ctx, cfg);
    installEditor(pi, ctx, cfg, state);
    installFooter(ctx, cfg);
    watchKeys(ctx);
    ctxUi.bind(ctx);
    applied = true;
  };
  const restore = (ctx: ExtensionContext) => {
    if (ctx.mode !== "tui") return;
    restoreChrome(ctx);
    offKeys?.(); offKeys = undefined;
    ctxUi.bind(null);
    setFolded(false);
    applied = false;
  };

  // 도구 줄: 등록은 한 번, 켜짐 여부는 그릴 때마다 본다 (꺼지면 pi 기본 그리기)
  registerToolRows(pi, () => cfg.enabled, () => cfg.glyphs);
  registerJobNotices(pi, () => cfg.enabled, () => cfg.glyphs);
  // 사용자 입력 앞 `>` (user.ts). 꺼져 있으면 그대로
  pi.registerMarkdownTransformer((md, c) => (cfg.enabled && c.messageType === "user" ? markUser(md) : md));

  pi.on("session_start", (_e, ctx) => {
    ctxUi.publish(); ctxUi.close(); context.reset(); apply(ctx);
    // 이어 받은 · 이어 가는 · 갈라 낸 세션: 메시지가 이미 있으므로 요청 전이 아니라 세션에서 센다
    if (ctx.mode === "tui") {
      try { context.seed(ctx.sessionManager.buildSessionProjection().messages, measureStart((ctx as any).getSystemPromptOptions?.(), pi.getAllTools())); } catch { /* 요청 전으로 둔다 */ }
    }
  });
  pi.on("session_shutdown", () => { ctxUi.bind(null); ctxUi.unpublish(); });
  pi.on("agent_start", () => { state.workingSince = Date.now(); });
  pi.on("agent_settled", () => { state.workingSince = null; });
  pi.on("message_end", (e: any, ctx) => {
    state.cost = sessionCost(ctx);
    const m = e?.message;
    if (m?.role === "assistant" && isVllmProvider(m.provider, llmJson())) state.rates!.tokens(Date.now(), usageTokens(m.usage));
    if (ctx.mode === "tui") context.onMessageEnd(m);
  });
  // 요청 직전의 시스템 절 · 도구 정의 · 메시지를 종류별로 센다. 내용은 바꾸지 않고 (undefined), 계산이 실패해도 요청은 그대로 간다
  pi.on("context_with_system", (e: any, ctx) => {
    if (ctx.mode !== "tui") return undefined;
    let hiddenTools: string[] | undefined;
    try { hiddenTools = (ctx as any).getSystemPromptOptions?.()?.hiddenTools; } catch { /* 숨긴 도구를 모르면 다 센다 */ }
    context.onRequest(e?.messages, { hiddenTools });
    return undefined;
  });
  // 압축하면 대화가 줄어든다: 남은 메시지로 다시 센다 (서버 총합은 다음 응답까지 모른다)
  pi.on("session_compact", (_e: any, ctx) => {
    if (ctx.mode !== "tui") return;
    try { context.afterCompaction(ctx.sessionManager.buildSessionProjection().messages); } catch { /* 앞의 계산을 둔다 */ }
  });
  // 요청 하나 (재시도 포함). 내용은 바꾸지 않는다
  pi.on("before_provider_request", (_e: any, ctx) => {
    if (isVllmProvider(ctx.model?.provider, llmJson())) state.rates!.request(Date.now());
    return undefined;
  });

  pi.registerCommand("context", {
    description: "컨텍스트 사용 현황 보기 (종류별 토큰)",
    handler: async (_args, ctx) => { runContextCommand(ctxUi, ctx); },
  });

  pi.registerCommand("oxygen-pi-tui", {
    description: "Oxygen 화면 켜기 · 끄기 (on | off)",
    getArgumentCompletions: (prefix: string) =>
      ["on", "off"].filter((a) => a.startsWith(prefix.trim())).map((a) => ({ value: a, label: a })),
    handler: async (args, ctx) => {
      const a = args.trim().toLowerCase();
      if (a === "on" || a === "off") {
        cfg = { ...cfg, enabled: a === "on" };
        saveConfig(file, cfg);
        if (cfg.enabled) apply(ctx); else restore(ctx);
        ctx.ui.notify(cfg.enabled ? "Oxygen 화면을 켰습니다." : "Oxygen 화면을 껐습니다. pi 기본 화면으로 돌아갑니다.", "info");
        return;
      }
      if (a) { ctx.ui.notify("사용법: /oxygen-pi-tui on | off", "warning"); return; }
      ctx.ui.notify(`Oxygen 화면: ${cfg.enabled ? "켜짐" : "꺼짐"}${applied ? "" : " (이 화면에는 적용되지 않음)"} · 기호 ${cfg.glyphs}`, "info");
    },
  });
}
