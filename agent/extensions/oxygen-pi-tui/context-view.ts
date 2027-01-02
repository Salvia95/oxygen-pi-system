// 컨텍스트 뷰 (docs/context-view-spec.md §3) 의 그리기와 키 처리. 순수 함수만 둔다:
//   renderContextView  (폭 · 높이 · 계산 결과 · 화면 상태) → 줄들. 색 · 폭 계산은 받는다.
//   nextViewState      키 하나 → 다음 화면 상태
// 뷰 안의 글은 모두 영어다 (명세 결정). 들어갈 줄 수가 모자라면 설명 줄 · 빈 줄 · 소계 줄 순서로 빼고, 그래도 모자라면 목록을 스크롤한다.
import { type Breakdown, type CategoryId, type CategoryView, type Entry, scaleToTotal } from "./context-breakdown.ts";
import { borderLine, formatTokens } from "./editor.ts";
import type { Glyphs } from "./glyphs.ts";
import { type Measure, middle, spread } from "./layout.ts";

/** 색 · 굵기 입히기. 호출하는 쪽이 테마 토큰과 brand.ts 로 만든다 (여기에는 색 값이 없다) */
export interface ViewStyle {
  /** NO_COLOR: 남은 자리는 `·`, 막대의 종류는 글자 모양으로 나눈다 */
  noColor: boolean;
  frame(s: string): string;
  text(s: string): string;
  bold(s: string): string;
  muted(s: string): string;
  warning(s: string): string;
  /** 브랜드 표식 ◆ (o2.sage) */
  brand(s: string): string;
  /** 고른 줄 바탕 (selectedBg) */
  rowSel(s: string): string;
  /** 종류의 색 (■ 와 막대) */
  cat(id: CategoryId, s: string): string;
  /** 막대의 남은 자리 (어두운 칸) */
  free(s: string): string;
}

export type ViewKey = "up" | "down" | "enter" | "escape";
export interface DetailState { sel: number; top: number; expanded: boolean }
export interface ViewState { screen: "main" | "detail"; selected: CategoryId; detail: DetailState }
export const initialViewState = (selected: CategoryId = "tools"): ViewState => ({ screen: "main", selected, detail: { sel: 0, top: 0, expanded: false } });

/** 창 폭: 넓으면 60칸, 56칸 화면에서는 54칸 (오른쪽에 맞춘다) */
export const VIEW_MAX_WIDTH = 60;
export const viewWidth = (cols: number): number => Math.max(1, Math.min(VIEW_MAX_WIDTH, cols - 2));
/** 이보다 좁거나 낮으면 뷰 대신 안내 한 줄 */
export const MIN_VIEW_WIDTH = 36;
export const MIN_VIEW_ROWS = 6;
/** 자세히 화면의 높이 (보통 화면과 같게: 넘어가도 창이 뛰지 않는다) */
const DETAIL_ROWS = 18;

const TITLE: Record<CategoryId, string> = {
  system: "System prompt", tools: "Tool definitions", skills: "Skill list", files: "Project instructions",
  summary: "Compaction summary", messages: "Messages", results: "Tool results", work: "Work record",
};
const START_TEXT = "Loaded at start";
const CONVERSATION_TEXT = "Added by the conversation";
const NAME_COL = 26;      // 오른쪽 설명이 시작하는 열 (■ 이름 칸 뒤)
const SIZE_END_GAP = 6;   // 크기는 안쪽 오른쪽 끝에서 6칸 앞에서 끝난다 (그 뒤 퍼센트 칸)

/** 토큰 수 글: 999 까지는 그대로, 그 위는 `52.4K`, 백만 위는 `1.2M` */
export function fmtTokens(n: number): string {
  const v = Math.max(0, Math.round(n));
  if (v < 1000) return String(v);
  if (v < 999_950) return `${(v / 1000).toFixed(1)}K`;
  return `${(v / 1_000_000).toFixed(1)}M`;
}

/**
 * 창에 닿는 글(도구 인자 · 경로 · 이름 · 모델 이름)에서 제어 문자를 없앤다: C0 · DEL · C1(ESC 와 CSI 포함) · 줄/문단 구분 · 방향 제어 · 폭 0 글자(터미널마다 폭을 다르게 센다).
 * 줄바꿈 · 탭은 빈칸 하나로. 터미널 명령(화면 지우기 · 클립보드 쓰기 · 소리)이 이 창을 거쳐 가지 않게 하는 한 곳이다.
 */
export function cleanText(s: string): string {
  return String(s)
    .replace(/[\r\n\t\u2028\u2029]+/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "");
}

const pad = (m: Measure, s: string, w: number) => s + " ".repeat(Math.max(0, w - m.width(s)));
const fit = (m: Measure, g: Glyphs, s: string, w: number) => (m.width(s) > w ? m.trunc(s, w, g.more) : s);

/** 안쪽 폭 inner 에 맞춘 한 줄 (앞뒤 빈칸과 │ 를 붙인다). 고른 줄이면 바탕을 깐다 */
function boxed(m: Measure, g: Glyphs, st: ViewStyle, inner: number, content: string, selected = false): string {
  const body = pad(m, fit(m, g, content, inner), inner);
  return `${st.frame(g.vbar)} ${selected ? st.rowSel(body) : body} ${st.frame(g.vbar)}`;
}

type LineKind = "head" | "desc" | "blank" | "subtotal" | "item" | "key";
interface Ln { kind: LineKind; text: string; cat?: CategoryId; selected?: boolean }

// ---------------------------------------------------------------- 막대 · 지점
/** 막대: 종류 순서대로 색을 나눈다. 0 이 아닌 종류는 한 칸 이상. 남은 자리는 어두운 칸 (NO_COLOR 는 `·`) */
export function barCells(b: Breakdown, cells: number, st: ViewStyle, g: Glyphs): string {
  const list = b.categories.filter((c) => c.tokens > 0);
  const percent = b.percent ?? 0;
  const used = list.length ? Math.min(cells, Math.max(list.length, Math.round((percent / 100) * cells))) : 0;
  const share = scaleToTotal(list.map((c) => c.tokens), used);
  let out = "";
  list.forEach((c, i) => {
    // NO_COLOR 에서 종류가 이어 보이지 않게 모양을 번갈아 쓴다
    out += st.cat(c.id, (st.noColor && i % 2 ? g.meterAlt : g.meter).repeat(share[i]));
  });
  const free = cells - used;
  return out + (free > 0 ? (st.noColor ? g.sep.repeat(free) : st.free(g.meterFree.repeat(free))) : "");
}

/** `▲` 줄: 새 세션 · 자동 압축 지점. 먼저 일어나는 것의 글은 ▲ 왼쪽, 다음 것은 ▲ 오른쪽. 글이 겹칠 만큼 가까우면 먼저 일어나는 것의 글만 */
export function markerRow(b: Breakdown, cells: number, st: ViewStyle, g: Glyphs): string {
  const out: string[] = Array.from({ length: cells }, () => " ");
  const taken: boolean[] = Array.from({ length: cells }, () => false);
  const place = (col: number, text: string, paint: (s: string) => string) => {
    [...text].forEach((ch, i) => { if (col + i >= 0 && col + i < cells) out[col + i] = paint(ch); });
  };
  const free = (from: number, to: number) => from >= 0 && to <= cells && !taken.slice(Math.max(0, from - 1), Math.min(cells, to + 1)).some(Boolean);
  const mark = (from: number, to: number) => { for (let i = Math.max(0, from); i < Math.min(cells, to); i++) taken[i] = true; };
  b.thresholds.list.forEach((t, idx) => {
    const col = Math.min(cells - 1, Math.max(0, Math.floor((t.percent / 100) * cells)));
    if (taken[col]) return;
    const name = t.kind === "newSession" ? "new session" : "auto-compact";
    const label = `${name} ${Math.round(t.percent)}%`;
    const left = col - label.length - 1, right = col + 2;
    // 첫 표시는 왼쪽에, 나머지는 오른쪽에 (그쪽이 모자라면 반대쪽). 어느 쪽도 안 되면 ▲ 만
    const sides = idx === 0 ? ["left", "right"] : ["right", "left"];
    for (const side of sides) {
      if (side === "left" && free(left, col)) { place(left, label, st.text); mark(left, col); break; }
      if (side === "right" && free(right, right + label.length)) { place(right, label, st.text); mark(right, right + label.length); break; }
    }
    place(col, g.up, st.warning);
    mark(col, col + 1);
  });
  return out.join("");
}

/** 윗줄 오른쪽: 새 세션 전에는 `<n>K until new session`, 넘으면 `New session on next message`(warning). 없으면 자동 압축까지, 둘 다 없으면 빈 글 */
export function untilText(b: Breakdown, st: ViewStyle): string {
  if (b.state !== "known" || b.total == null) return "";
  const ns = b.thresholds.newSession, ac = b.thresholds.autoCompact;
  if (ns) return b.total >= ns.tokens ? st.warning("New session on next message") : st.text(`${fmtTokens(ns.tokens - b.total)} until new session`);
  if (ac) return st.text(`${fmtTokens(Math.max(0, ac.tokens - b.total))} until auto-compact`);
  return "";
}

// ---------------------------------------------------------------- 보통 화면
const groupTotal = (b: Breakdown, g: "start" | "conversation") => b.groups[g];

function categoryLine(m: Measure, g: Glyphs, st: ViewStyle, inner: number, c: CategoryView, selected: boolean): string {
  const lead = `${selected ? g.pointer : " "} ${st.cat(c.id, g.square)} `;
  const nameW = NAME_COL - 4;
  const name = pad(m, fit(m, g, TITLE[c.id], nameW), nameW);
  const desc = cleanText(c.countText) || c.names.map(cleanText).join(` ${g.sep} `);
  const sizeEnd = inner - SIZE_END_GAP;
  const size = fmtTokens(c.tokens);
  const descRoom = sizeEnd - m.width(size) - NAME_COL - 1;
  const descText = descRoom >= 3 ? pad(m, fit(m, g, desc, descRoom), descRoom) : "";
  const left = `${lead}${selected ? st.bold(name) : st.text(name)}${st.text(descText)}`;
  const sizeCol = " ".repeat(Math.max(0, sizeEnd - m.width(left) - m.width(size))) + size;
  const pct = c.share == null ? "" : `${c.share > 0 && Math.round(c.share) === 0 ? "<1" : Math.round(c.share)}%`;
  const right = pct ? " ".repeat(Math.max(0, inner - sizeEnd - m.width(pct))) + st.muted(pct) : "";
  return left + st.text(sizeCol) + right;
}

function subtotalLine(m: Measure, st: ViewStyle, inner: number, text: string, tokens: number): string {
  const size = fmtTokens(tokens);
  const sizeEnd = inner - SIZE_END_GAP;
  return st.bold(text) + " ".repeat(Math.max(1, sizeEnd - m.width(text) - m.width(size))) + st.bold(size);
}

/** 고를 수 있는 종류들 (화면에 보이는 순서) */
export const selectableIds = (b: Breakdown): CategoryId[] => b.categories.map((c) => c.id);

function buildMain(m: Measure, g: Glyphs, st: ViewStyle, inner: number, b: Breakdown, selected: CategoryId): Ln[] {
  const lines: Ln[] = [];
  const startCats = b.categories.filter((c) => c.group === "start");
  const convCats = b.categories.filter((c) => c.group === "conversation");
  const known = b.state === "known";
  const sel = selectableIds(b).includes(selected) ? selected : selectableIds(b)[0];
  const blank = (): Ln => ({ kind: "blank", text: "" });
  if (known) {
    const pctText = b.percent == null ? "" : ` ${g.sep} ${Math.round(b.percent)}%`;
    lines.push({ kind: "head", text: spread(m, st.bold(`${fmtTokens(b.total ?? 0)} used${pctText}`), untilText(b, st), inner) });
    lines.push({ kind: "head", text: barCells(b, inner, st, g) });
    if (b.thresholds.list.length) lines.push({ kind: "head", text: markerRow(b, inner, st, g) });
  } else if (b.state === "unknown-total") {
    lines.push({ kind: "head", text: st.bold("Usage is known after the next reply") });
    lines.push(blank());
    lines.push({ kind: "desc", text: "Just compacted: no count from the server yet." });
    lines.push({ kind: "head", text: `Items below are estimates only: about ${formatTokens(b.estimateTotal)}` });
    lines.push(blank());
  } else {
    lines.push({ kind: "head", text: st.bold("No request sent yet") });
    lines.push(blank());
  }
  const group = (title: string, cats: CategoryView[], tokens: number) => {
    if (!cats.length) return;
    lines.push({ kind: "subtotal", text: subtotalLine(m, st, inner, title, tokens) });
    for (const c of cats) lines.push({ kind: "item", text: categoryLine(m, g, st, inner, c, c.id === sel), cat: c.id, selected: c.id === sel });
  };
  group(START_TEXT, startCats, groupTotal(b, "start"));
  if (b.state !== "no-request") group(CONVERSATION_TEXT, convCats, groupTotal(b, "conversation"));
  if (known) { lines.push(blank()); lines.push({ kind: "desc", text: st.text("Total from the server. Items are estimated.") }); }
  else if (b.state === "no-request") { lines.push(blank()); lines.push({ kind: "desc", text: st.text("Items are estimated.") }); }
  lines.push(blank());
  lines.push({ kind: "key", text: st.text(`${g.up}${g.down} Move  Enter Details  Esc Close`) });
  return lines;
}

/** 줄이 모자라면 설명 줄 → 빈 줄 → 소계 줄 순서로 (끝에서부터) 뺀다 */
function dropToFit(lines: Ln[], budget: number): Ln[] {
  let out = lines;
  for (const kind of ["desc", "blank", "subtotal"] as const) {
    while (out.length > budget) {
      const i = out.map((l) => l.kind).lastIndexOf(kind);
      if (i < 0) break;
      out = [...out.slice(0, i), ...out.slice(i + 1)];
    }
  }
  return out;
}

/** 그래도 모자라면: 머리(합계 · 막대 · 지점)는 줄 수를 아끼려고 지점 줄부터 빼고, 목록은 고른 줄이 보이게 스크롤한다. 테두리 · 키 안내는 남긴다 */
function scrollItems(lines: Ln[], budget: number): Ln[] {
  if (lines.length <= budget) return lines;
  let head = lines.filter((l) => l.kind === "head");
  const items = lines.filter((l) => l.kind === "item");
  const key = lines.filter((l) => l.kind === "key");
  const need = () => head.length + key.length + 1;
  // 머리 줄이기: 지점 줄(막대 다음 줄) → 합계 · 막대 (목록이 한 줄은 보이도록)
  while (budget < need() && head.length > 1) head = head.slice(0, -1);
  const room = Math.max(1, budget - head.length - key.length);
  const at = Math.max(0, items.findIndex((l) => l.selected));
  const top = Math.min(Math.max(0, at - room + 1), Math.max(0, items.length - room));
  return [...head, ...items.slice(top, top + room), ...key];
}

// ---------------------------------------------------------------- 자세히
/** 자세히의 목록 칸 수 (높이에서 테두리 · 설명 · 빈 줄 · 키 안내를 뺀 것) */
export function detailCapacity(height: number): number {
  return Math.max(1, Math.min(height, DETAIL_ROWS) - 5);
}

/** 목록에 보이는 행: 다 들어가면 전부, 아니면 큰 것부터 R-1 개 + `<n> more` (▼ 로 펼치면 스크롤) */
export function detailWindow(entries: readonly Entry[], d: DetailState, rows: number): { from: number; shown: number; more: { count: number; tokens: number } | null; sel: number } {
  const n = entries.length;
  if (n <= rows) return { from: 0, shown: n, more: null, sel: Math.min(d.sel, Math.max(0, n - 1)) };
  if (!d.expanded) {
    const shown = rows - 1;
    const rest = entries.slice(shown);
    return { from: 0, shown, more: { count: rest.length, tokens: rest.reduce((s, e) => s + e.tokens, 0) }, sel: Math.min(d.sel, rows - 1) };
  }
  const sel = Math.min(d.sel, n - 1);
  const top = Math.min(Math.max(0, sel - rows + 1, Math.min(d.top, sel)), n - rows);
  return { from: top, shown: rows, more: null, sel };
}

function detailLines(m: Measure, g: Glyphs, st: ViewStyle, inner: number, c: CategoryView, d: DetailState, rows: number): Ln[] {
  const lines: Ln[] = [];
  lines.push({ kind: "desc", text: st.text("Largest first, in the current request only.") });
  lines.push({ kind: "blank", text: "" });
  const w = detailWindow(c.entries, d, rows);
  const labels = c.entries.map((e) => cleanText(e.label));
  const labelW = Math.min(c.entries.some((e) => e.target) ? 14 : 30, Math.max(0, ...labels.map((l) => m.width(l)))) + 2;
  const sizeW = 6;
  const row = (lead: string, body: string, size: string, styled: (s: string) => string, selected: boolean): Ln => {
    const left = lead + body;
    return { kind: "item", text: left + " ".repeat(Math.max(1, inner - m.width(left) - m.width(size))) + styled(size), selected };
  };
  if (!c.entries.length) lines.push({ kind: "item", text: st.muted("  Nothing in the current request."), selected: true });
  for (let j = 0; j < w.shown; j++) {
    const at = w.from + j;
    const e = c.entries[at];
    const selected = at === w.sel;
    const lead = selected ? `${g.pointer} ` : "  ";
    const label = pad(m, fit(m, g, labels[at], labelW - 2), labelW);
    const room = inner - 2 - labelW - sizeW;
    const target = e.target ? middle(m, cleanText(e.target), Math.max(0, room), g.more) : "";
    lines.push(row(lead, (selected ? st.bold(label) : st.text(label)) + st.text(target), fmtTokens(e.tokens), st.text, selected));
  }
  if (w.more) {
    const selected = w.sel === w.shown;
    lines.push(row(selected ? `${g.pointer} ` : "  ", st.muted(`${w.more.count} more`), fmtTokens(w.more.tokens), st.muted, selected));
  }
  return lines;
}

// ---------------------------------------------------------------- 그리기
export interface ViewInput {
  m: Measure;
  g: Glyphs;
  /** 창 폭 (viewWidth) */
  width: number;
  /** 쓸 수 있는 줄 수 (입력창 위 빈 자리) */
  height: number;
  breakdown: Breakdown;
  /** 윗줄 오른쪽의 `<모델> · <창>` 의 모델 */
  modelId?: string;
  state: ViewState;
  st: ViewStyle;
}

/** 너무 좁거나 낮을 때: 뷰 대신 안내 (Esc 로 닫는다). 상자가 들어가면 상자로, 한 줄뿐이면 글만 */
function tooSmall(i: ViewInput): string[] {
  const { m, g, st, width, height } = i;
  const text = "Too small for the context view. Enlarge the window.";
  const one = (s: string) => pad(m, fit(m, g, s, width), width);
  if (height >= 3 && width >= 12) return [borderLine(m, g, width, [g.tl, g.tr], "", "", st.frame), boxed(m, g, st, width - 4, text), borderLine(m, g, width, [g.bl, g.br], "", "", st.frame)];
  return [one(text)];
}

/** 뷰의 줄들. 모든 줄이 정확히 width 칸, 줄 수는 height 이하 */
export function renderContextView(i: ViewInput): string[] {
  const { m, g, st, width, height, breakdown: b } = i;
  if (width < MIN_VIEW_WIDTH || height < MIN_VIEW_ROWS) return tooSmall(i);
  const inner = width - 4;
  const model = [i.modelId ? cleanText(i.modelId) : "", b.window ? formatTokens(b.window) : ""].filter(Boolean).join(` ${g.sep} `);
  const cats = b.categories;
  const detailCat = i.state.screen === "detail" ? cats.find((c) => c.id === i.state.selected) : undefined;
  const title = `${st.brand(g.brand)} ${st.bold("Context")}${detailCat ? ` ${g.prompt} ${st.bold(TITLE[detailCat.id])}` : ""}`;
  const rightTop = detailCat ? st.text([detailCat.count || "", fmtTokens(detailCat.tokens)].filter((x) => x !== "").join(` ${g.sep} `)) : st.muted(model);
  const budget = height - 2;
  let body: Ln[];
  if (detailCat) {
    const rows = detailCapacity(height);
    const raw = detailLines(m, g, st, inner, detailCat, i.state.detail, rows);
    const padded = [...raw];
    const total = Math.min(height, DETAIL_ROWS) - 2;
    while (padded.length < total - 1) padded.push({ kind: "blank", text: "" });
    padded.push({ kind: "key", text: st.text(`${g.up}${g.down} Move  Esc Back`) });
    body = scrollItems(dropToFit(padded, budget), budget);
  } else {
    body = scrollItems(dropToFit(buildMain(m, g, st, inner, b, i.state.selected), budget), budget);
  }
  return [
    borderLine(m, g, width, [g.tl, g.tr], title, rightTop, st.frame),
    ...body.map((l) => boxed(m, g, st, inner, l.text, l.kind === "item" && Boolean(l.selected))),
    borderLine(m, g, width, [g.bl, g.br], "", "", st.frame),
  ];
}

// ---------------------------------------------------------------- 키
/** 키 하나 → 다음 화면 상태. close 는 뷰를 닫는다 (보통 화면의 Esc) */
export function nextViewState(s: ViewState, key: ViewKey, b: Breakdown, rows: number): { state: ViewState; close?: true } {
  const ids = selectableIds(b);
  if (s.screen === "main") {
    const at = Math.max(0, ids.indexOf(s.selected));
    if (key === "escape") return { state: s, close: true };
    if (key === "up" || key === "down") {
      const next = ids[Math.min(ids.length - 1, Math.max(0, at + (key === "down" ? 1 : -1)))] ?? s.selected;
      return { state: { ...s, selected: next } };
    }
    if (key === "enter" && ids.length) return { state: { ...s, selected: ids[at], screen: "detail", detail: { sel: 0, top: 0, expanded: false } } };
    return { state: s };
  }
  if (key === "escape") return { state: { ...s, screen: "main" } };
  const c = b.categories.find((x) => x.id === s.selected);
  const n = c?.entries.length ?? 0;
  const d = s.detail;
  if (key === "enter" || n === 0) return { state: s };
  const w = detailWindow(c!.entries, d, rows);
  if (key === "down") {
    // `<n> more` 줄에서 ▼ 를 누르면 펼쳐 이어서 본다
    if (w.more && w.sel === w.shown) return { state: { ...s, detail: { sel: w.shown, top: 0, expanded: true } } };
    const max = w.more ? rows - 1 : n - 1;
    const sel = Math.min(max, w.sel + 1);
    return { state: { ...s, detail: { ...d, sel, top: d.expanded ? Math.max(w.from, sel - rows + 1) : 0 } } };
  }
  const sel = Math.max(0, w.sel - 1);
  return { state: { ...s, detail: { ...d, sel, top: d.expanded ? Math.min(w.from, sel) : 0 } } };
}
