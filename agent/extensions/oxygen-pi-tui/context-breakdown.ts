// 컨텍스트 창을 무엇이 차지하는지 종류별로 나눈다 (docs/context-view-spec.md §3 · §4). pi 를 불러오지 않는 순수 계산이다.
//   measureRequest  요청 직전의 메시지(context_with_system)를 종류별 추정 토큰과 항목 목록으로 나눈다 (항목은 이름과 크기만, 내용은 남기지 않는다)
//   buildBreakdown  그 추정을 ctx.getContextUsage() 의 총합에 맞게 비율로 맞춰, 그릴 수 있는 모양으로 만든다
//   thresholds      새 세션 · 자동 압축 지점을 실제 설정으로 계산한다
// 서버가 토큰을 종류별로 주지 않으므로 여기 숫자는 추정이다. 파일에 쓰지 않고 모델 요청도 보내지 않는다.
import { enabled, envInt } from "../_lib/common.ts";

/**
 * 토큰 비율. 총합에 맞춰 다시 맞추므로 쓰이는 것은 두 값의 비 (한글 ÷ 그 밖) 이다.
 * 근거: tests/scenario-eval/results.jsonl 의 첫 요청 입력 토큰 — 같은 프롬프트에서 사용자 문장만 다른 행을 한글 · 그 밖의 글자 수로 회귀하면
 * 한글 글자당 0.64~0.82 토큰, 그 밖 글자당 0.13~0.29 토큰 (gpt-oss 120b · 20b, 행 4~7개). 사내 vLLM 모델로는 아직 재지 않았다.
 * 그 밖의 글자는 pi 의 추정(글자 4개 = 1토큰)을 그대로 쓴다.
 */
export const HANGUL_TOKENS_PER_CHAR = 0.7;
export const OTHER_TOKENS_PER_CHAR = 0.25;
/** 이미지 하나의 추정 토큰 (pi 의 추정: 4,800자 ÷ 4) */
export const IMAGE_TOKENS = 1200;

const NON_ASCII = /[^\x00-\x7f]/;
/** 한글 음절 · 자모 · 호환 자모 */
const isHangul = (c: number) => (c >= 0xac00 && c <= 0xd7a3) || (c >= 0x1100 && c <= 0x11ff) || (c >= 0x3130 && c <= 0x318f);

/** 글 하나의 추정 토큰. ASCII 만이면 정규식 한 번으로 끝난다 (긴 대화에서 요청마다 도는 경로) */
export function estimateTokens(text: string): number {
  if (typeof text !== "string" || !text) return 0;
  if (!NON_ASCII.test(text)) return text.length * OTHER_TOKENS_PER_CHAR;
  let hangul = 0;
  for (let i = 0; i < text.length; i++) if (isHangul(text.charCodeAt(i))) hangul++;
  return hangul * HANGUL_TOKENS_PER_CHAR + (text.length - hangul) * OTHER_TOKENS_PER_CHAR;
}

export const CATEGORY_IDS = ["system", "tools", "skills", "files", "summary", "messages", "results", "work"] as const;
export type CategoryId = (typeof CATEGORY_IDS)[number];
export type Group = "start" | "conversation";
export const GROUP_OF: Record<CategoryId, Group> = {
  system: "start", tools: "start", skills: "start", files: "start",
  summary: "conversation", messages: "conversation", results: "conversation", work: "conversation",
};
/** 항목이 없어도 늘 보이는 종류. 나머지(압축 요약 · 작업 기록)는 있을 때만 */
const CORE: ReadonlySet<CategoryId> = new Set(["system", "tools", "skills", "files", "messages", "results"]);

export interface Entry { label: string; target?: string; tokens: number }
export interface CategoryMeasure { id: CategoryId; entries: Entry[]; tokens: number; count: number; names?: string[] }
/** request: 요청 직전 메시지, start: 첫 요청 전 옵션에서 센 처음부터 실리는 것, compaction: 압축 직후 다시 센 것, resume: 이어 받은 세션의 메시지 + 시작 옵션 */
export interface Measure {
  source: "request" | "start" | "compaction" | "resume";
  at: number;
  categories: Record<CategoryId, CategoryMeasure>;
  /** tool call id → 대상 (경로 · 명령 앞부분). 응답 뒤에 더해지는 도구 결과가 대상을 알 수 있게 */
  targets: Record<string, string>;
}

const emptyCategories = (): Record<CategoryId, CategoryMeasure> =>
  Object.fromEntries(CATEGORY_IDS.map((id) => [id, { id, entries: [], tokens: 0, count: 0 }])) as Record<CategoryId, CategoryMeasure>;

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const isObj = (x: unknown): x is Record<string, any> => typeof x === "object" && x !== null && !Array.isArray(x);

function safeJson(x: unknown): string {
  try { return JSON.stringify(x) ?? ""; } catch { return ""; }
}

/** content(글 또는 조각 목록)의 추정 토큰. 도구 호출은 이름과 인자, 생각은 그 글까지 센다 */
function contentTokens(content: unknown): number {
  if (typeof content === "string") return estimateTokens(content);
  if (!Array.isArray(content)) return 0;
  let n = 0;
  for (const p of content) {
    if (typeof p === "string") n += estimateTokens(p);
    else if (!isObj(p)) continue;
    else if (p.type === "text") n += estimateTokens(p.text);
    else if (p.type === "thinking") n += estimateTokens(p.thinking);
    else if (p.type === "image") n += IMAGE_TOKENS;
    else if (p.type === "toolCall") n += estimateTokens(String(p.name ?? "")) + estimateTokens(safeJson(p.arguments));
  }
  return n;
}

const oneLine = (s: string, max: number) => s.replace(/\s+/g, " ").trim().slice(0, max);
const TARGET_KEYS = ["path", "file_path", "filePath", "command", "pattern", "query", "url", "name"];
/** 도구 호출 인자에서 보일 대상. 알려진 키에서만 (모르는 인자의 글은 비밀일 수 있으므로 보이지 않는다) */
function targetOf(args: unknown): string {
  if (!isObj(args)) return "";
  for (const k of TARGET_KEYS) if (typeof args[k] === "string" && args[k]) return oneLine(args[k], 80);
  return "";
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** customType `oxy-flow` → `Flow`, `oxy-jobs` → `Jobs`, `oxy-loop-guard` → `Loop guard` */
function workName(customType: string): string {
  const rest = customType.slice(4);
  const head = rest.split("-")[0];
  return head === "flow" || head === "jobs" ? cap(head) : cap(rest.replace(/-/g, " "));
}
const WORK_ORDER = ["Flow", "Jobs"];
const sortNames = (names: Iterable<string>): string[] =>
  [...new Set(names)].sort((a, b) => {
    const ia = WORK_ORDER.indexOf(a), ib = WORK_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });

interface Placed { category: CategoryId; entry: Entry; name?: string; target?: [string, string] }

/** 대화 메시지 하나가 어느 종류의 어떤 항목이 되는가. seq 는 지금까지 센 user · assistant 메시지 수. 모르는 모양이면 null */
function place(message: unknown, seq: number, targets: Readonly<Record<string, string>>): Placed | null {
  if (!isObj(message)) return null;
  switch (message.role) {
    case "user":
      return { category: "messages", entry: { label: `user #${seq + 1}`, tokens: contentTokens(message.content) } };
    case "assistant":
      return { category: "messages", entry: { label: `assistant #${seq + 1}`, tokens: contentTokens(message.content) } };
    case "toolResult": {
      const id = typeof message.toolCallId === "string" ? message.toolCallId : "";
      const target = targets[id];
      return { category: "results", entry: { label: String(message.toolName ?? "tool"), ...(target ? { target } : {}), tokens: contentTokens(message.content) } };
    }
    case "bashExecution": {
      if (message.excludeFromContext) return null;
      const command = oneLine(String(message.command ?? ""), 80);
      return { category: "results", entry: { label: "bash", ...(command ? { target: `!${command}` } : {}), tokens: estimateTokens(String(message.command ?? "")) + estimateTokens(String(message.output ?? "")) } };
    }
    case "compactionSummary":
      return { category: "summary", entry: { label: "Compaction summary", tokens: estimateTokens(String(message.summary ?? "")) } };
    case "branchSummary":
      return { category: "summary", entry: { label: "Branch summary", tokens: estimateTokens(String(message.summary ?? "")) } };
    case "custom": {
      const type = String(message.customType ?? "");
      const tokens = contentTokens(message.content);
      if (type.startsWith("oxy-")) { const name = workName(type); return { category: "work", entry: { label: name, tokens }, name }; }
      return { category: "messages", entry: { label: `${type || "custom"} #${seq + 1}`, tokens } };
    }
    default:
      return null;
  }
}

/** assistant 메시지의 도구 호출 → 대상 (뒤따르는 toolResult 가 쓴다) */
function callTargets(message: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isObj(message) || message.role !== "assistant" || !Array.isArray(message.content)) return out;
  for (const p of message.content) {
    if (isObj(p) && p.type === "toolCall" && typeof p.id === "string") { const t = targetOf(p.arguments); if (t) out[p.id] = t; }
  }
  return out;
}

const SKILL_BLOCK = /<skill>[\s\S]*?<\/skill>/g;
const FILE_BLOCK = /<project_instructions path="([^"]*)">[\s\S]*?<\/project_instructions>/g;
const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p;

/** `skills` 절 → 스킬별 항목과 나머지(안내 문장) */
function skillParts(section: string): { entries: Entry[]; count: number } {
  const entries: Entry[] = [];
  for (const m of section.matchAll(SKILL_BLOCK)) {
    const name = /<name>([^<]*)<\/name>/.exec(m[0])?.[1]?.trim() || "?";
    entries.push({ label: name, tokens: estimateTokens(m[0]) });
  }
  const count = entries.length;
  const rest = estimateTokens(section.replace(SKILL_BLOCK, ""));
  if (rest > 0) entries.push({ label: "(intro)", tokens: rest });
  return { entries, count };
}

/** `project_context` 절 → 파일별 항목과 나머지 */
function fileParts(section: string): { entries: Entry[]; count: number } {
  const entries: Entry[] = [];
  for (const m of section.matchAll(FILE_BLOCK)) entries.push({ label: baseName(m[1]), target: m[1], tokens: estimateTokens(m[0]) });
  const count = entries.length;
  const rest = estimateTokens(section.replace(FILE_BLOCK, ""));
  if (rest > 0) entries.push({ label: "(intro)", tokens: rest });
  return { entries, count };
}

const finish = (c: CategoryMeasure): CategoryMeasure => ({ ...c, tokens: sum(c.entries.map((e) => e.tokens)) });

/** 시스템 메시지(들)가 정한 절 · 도구 → 처음부터 실리는 네 종류 */
function startCategories(sections: ReadonlyMap<string, string>, extraContent: number, tools: ReadonlyMap<string, number>, hidden: ReadonlySet<string>): Pick<Record<CategoryId, CategoryMeasure>, "system" | "tools" | "skills" | "files"> {
  const system: CategoryMeasure = { id: "system", entries: [], tokens: 0, count: 0 };
  if (extraContent > 0) system.entries.push({ label: "(system message)", tokens: extraContent });
  let skills: CategoryMeasure = { id: "skills", entries: [], tokens: 0, count: 0 };
  let files: CategoryMeasure = { id: "files", entries: [], tokens: 0, count: 0 };
  for (const [name, text] of sections) {
    if (name === "skills") { const p = skillParts(text); skills = { ...skills, entries: p.entries, count: p.count }; }
    else if (name === "project_context") { const p = fileParts(text); files = { ...files, entries: p.entries, count: p.count }; }
    else system.entries.push({ label: name, tokens: estimateTokens(text) });
  }
  const visible = [...tools].filter(([name]) => !hidden.has(name));
  const toolsCat: CategoryMeasure = { id: "tools", entries: visible.map(([label, tokens]) => ({ label, tokens })), tokens: 0, count: visible.length };
  return { system: finish(system), tools: finish(toolsCat), skills: finish(skills), files: finish(files) };
}

export interface MeasureOptions { hiddenTools?: readonly string[]; source?: Measure["source"]; at?: number }

/**
 * 요청 직전 메시지(context_with_system 의 messages)를 종류별로 나눈다. 앞의 system 메시지가 절 · 도구를 정하고 뒤의 system 메시지가 절을 바꾸거나(null 은 뺌)
 * 도구를 더하고 뺀다. 한 번 훑는다: 메시지 내용은 글자 수만 세고 어디에도 두지 않는다. 던지지 않는다 (모르는 모양은 건너뛴다).
 */
export function measureRequest(messages: unknown, opts: MeasureOptions = {}): Measure {
  const sections = new Map<string, string>();
  const tools = new Map<string, number>();
  let extraContent = 0;
  const cats = emptyCategories();
  const targets: Record<string, string> = {};
  const work: string[] = [];
  let seq = 0;
  const list = Array.isArray(messages) ? messages : [];
  for (const message of list) {
    try {
      if (isObj(message) && message.role === "system") {
        extraContent += contentTokens(message.content);
        if (isObj(message.sections)) {
          for (const [name, text] of Object.entries(message.sections)) { if (text === null) sections.delete(name); else if (typeof text === "string") sections.set(name, text); }
        }
        if (Array.isArray(message.toolsRemoved)) for (const t of message.toolsRemoved) { const n = typeof t === "string" ? t : t?.name; if (typeof n === "string") tools.delete(n); }
        if (Array.isArray(message.toolsAdded)) for (const t of message.toolsAdded) if (isObj(t) && typeof t.name === "string") tools.set(t.name, estimateTokens(safeJson(t)));
        continue;
      }
      Object.assign(targets, callTargets(message));
      const p = place(message, seq, targets);
      if (!p) continue;
      if (p.category === "messages") seq++;
      cats[p.category].entries.push(p.entry);
      cats[p.category].count++;
      if (p.name) work.push(p.name);
    } catch { /* 이 메시지는 건너뛴다 */ }
  }
  Object.assign(cats, startCategories(sections, extraContent, tools, new Set(opts.hiddenTools ?? [])));
  for (const id of ["summary", "messages", "results", "work"] as const) cats[id] = finish(cats[id]);
  cats.work.names = sortNames(work);
  return { source: opts.source ?? "request", at: opts.at ?? Date.now(), categories: cats, targets };
}

/** 응답이 끝난 메시지를 지금 계산에 더한다 (다음 요청이 새로 센 값으로 바꿀 때까지). 원본은 바꾸지 않는다 */
export function appendMessage(measure: Measure, message: unknown): Measure {
  const seq = measure.categories.messages.count;
  const placed = place(message, seq, { ...measure.targets, ...callTargets(message) });
  if (!placed) return measure;
  const cur = measure.categories[placed.category];
  const next: CategoryMeasure = { ...cur, entries: [...cur.entries, placed.entry], tokens: cur.tokens + placed.entry.tokens, count: cur.count + 1 };
  if (placed.category === "work") next.names = sortNames([...(cur.names ?? []), placed.name!]);
  return { ...measure, categories: { ...measure.categories, [placed.category]: next }, targets: { ...measure.targets, ...callTargets(message) } };
}

export interface StartOptions {
  customPrompt?: string; appendSystemPrompt?: string; sections?: Record<string, string>;
  contextFiles?: Array<{ path: string; content: string }>; skills?: Array<{ name: string; description?: string; filePath?: string }>;
  selectedTools?: string[]; hiddenTools?: string[];
}
export interface ToolLike { name: string; description?: string; parameters?: unknown }

/**
 * 첫 요청 전에 처음부터 실리는 것만 센다 (시스템 프롬프트 옵션 · 도구 정의). 요청 본문이 아니라 옵션에서 다시 짜므로 pi 가 붙이는 기본 안내문
 * (SYSTEM.md 를 쓰지 않을 때의 역할 문장 · 규칙)은 빠진다: 추정값으로만 보인다. 던지지 않는다.
 */
export function measureStart(options: StartOptions | undefined, tools: readonly ToolLike[] | undefined, at = Date.now()): Measure {
  const cats = emptyCategories();
  try {
    const o = options ?? {};
    const sections = new Map<string, string>();
    if (o.customPrompt) sections.set("preamble", o.customPrompt);
    if (o.appendSystemPrompt) sections.set("addendum", o.appendSystemPrompt);
    for (const [name, text] of Object.entries(o.sections ?? {})) if (typeof text === "string" && text) sections.set(name, text);
    const selected = o.selectedTools ? new Set(o.selectedTools) : null;
    const toolTokens = new Map<string, number>();
    for (const t of tools ?? []) {
      if (isObj(t) && typeof t.name === "string" && (!selected || selected.has(t.name))) toolTokens.set(t.name, estimateTokens(safeJson({ name: t.name, description: t.description, parameters: t.parameters })));
    }
    Object.assign(cats, startCategories(sections, 0, toolTokens, new Set(o.hiddenTools ?? [])));
    const skillEntries = (o.skills ?? []).filter((s) => isObj(s) && typeof s.name === "string")
      .map((s) => ({ label: s.name, tokens: estimateTokens(`  <skill>\n    <name>${s.name}</name>\n    <description>${s.description ?? ""}</description>\n    <location>${s.filePath ?? ""}</location>\n  </skill>`) }));
    cats.skills = finish({ id: "skills", entries: skillEntries, tokens: 0, count: skillEntries.length });
    const fileEntries = (o.contextFiles ?? []).filter((f) => isObj(f) && typeof f.path === "string")
      .map((f) => ({ label: baseName(f.path), target: f.path, tokens: estimateTokens(String(f.content ?? "")) + estimateTokens(f.path) }));
    cats.files = finish({ id: "files", entries: fileEntries, tokens: 0, count: fileEntries.length });
  } catch { /* 옵션을 못 읽으면 빈 계산 */ }
  return { source: "start", at, categories: cats, targets: {} };
}

/** 비율로 맞추기: 합이 정확히 total 인 정수 목록. 가장 큰 나머지 순서로 남은 토큰을 나누고, 0 이 아닌 항목은 total 이 허락하는 한 1 이상을 받는다. 가중치가 모두 0 이면 모두 0 */
export function scaleToTotal(weights: readonly number[], total: number): number[] {
  const w = weights.map((x) => (Number.isFinite(x) && x > 0 ? x : 0));
  const whole = Math.max(0, Math.floor(Number.isFinite(total) ? total : 0));
  const wsum = sum(w);
  if (wsum <= 0 || whole === 0) return w.map(() => 0);
  const exact = w.map((x) => (x / wsum) * whole);
  const out = exact.map(Math.floor);
  let left = whole - sum(out);
  const byRemainder = exact.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of byRemainder) { if (left <= 0) break; if (w[i] > 0) { out[i]++; left--; } }
  const nonzero = w.map((x, i) => (x > 0 ? i : -1)).filter((i) => i >= 0);
  if (whole >= nonzero.length) {
    for (const i of nonzero) {
      if (out[i] >= 1) continue;
      let big = nonzero[0];
      for (const j of nonzero) if (out[j] > out[big]) big = j;
      out[big]--; out[i]++;
    }
  }
  return out;
}

const NOUN: Partial<Record<CategoryId, string>> = { tools: "tool", skills: "skill", files: "file", messages: "message", results: "result" };
/** 오른쪽 설명의 개수 글: `9 tools`, 하나면 `1 tool`. 개수를 쓰지 않는 종류는 빈 글 */
export function countText(id: CategoryId, n: number): string {
  const noun = NOUN[id];
  return noun ? `${n} ${noun}${n === 1 ? "" : "s"}` : "";
}

// ---------------------------------------------------------------- 지점 (새 세션 · 자동 압축)
export interface ThresholdInput {
  window: number;
  rollover: { enabled: boolean; pct: number };
  /** 작업 기록이 있는가: 없으면 새 세션으로 넘어가지 않는다 (oxy-flow 의 engine.hasContent) */
  workRecord: boolean;
  compaction: { enabled: boolean; reserveTokens: number };
}
export interface Threshold { tokens: number; percent: number }
export type ThresholdKind = "newSession" | "autoCompact";
export interface Thresholds {
  newSession?: Threshold;
  autoCompact?: Threshold;
  /** 먼저 일어나는 순서 */
  list: Array<Threshold & { kind: ThresholdKind }>;
}

/** 꺼져 있거나 계산값이 0 이하이면(또는 창을 넘으면) 그 지점은 없다 */
export function thresholds(input: ThresholdInput): Thresholds {
  const out: Thresholds = { list: [] };
  const window = input.window;
  if (!(window > 0)) return out;
  const { enabled: rolloverOn, pct } = input.rollover;
  if (rolloverOn && input.workRecord && Number.isFinite(pct) && pct > 0 && pct <= 100) out.newSession = { tokens: (window * pct) / 100, percent: pct };
  const reserve = Math.max(0, input.compaction.reserveTokens);
  const at = window - reserve;
  if (input.compaction.enabled && Number.isFinite(at) && at > 0) out.autoCompact = { tokens: at, percent: (at / window) * 100 };
  if (out.newSession) out.list.push({ kind: "newSession", ...out.newSession });
  if (out.autoCompact) out.list.push({ kind: "autoCompact", ...out.autoCompact });
  out.list.sort((a, b) => a.tokens - b.tokens);
  return out;
}

/** pi 의 기본 compaction 값 (settings-defaults) */
const PI_DEFAULT_RESERVE_TOKENS = 16_384;
const validTokens = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;

/** `pi.getSettings()` (전역 + 프로젝트 합친 것) 에서 자동 압축 설정: 모델별 값 → 일반 값 → pi 기본값 (pi 의 getCompactionSettings 와 같은 순서) */
export function compactionSettings(settings: unknown, model: { provider?: string; id?: string } | undefined): { enabled: boolean; reserveTokens: number } {
  const c = isObj(settings) && isObj(settings.compaction) ? settings.compaction : {};
  const override = model?.provider && model.id && isObj(c.modelOverrides) && isObj(c.modelOverrides[`${model.provider}/${model.id}`]) ? c.modelOverrides[`${model.provider}/${model.id}`].reserveTokens : undefined;
  return {
    enabled: typeof c.enabled === "boolean" ? c.enabled : true,
    reserveTokens: validTokens(override) ? override : validTokens(c.reserveTokens) ? c.reserveTokens : PI_DEFAULT_RESERVE_TOKENS,
  };
}

/** oxy-flow 와 같은 환경변수로 새 세션 설정을 읽는다 (oxy-flow/index.ts: OXY_FLOW, OXY_FLOW_ROLLOVER, OXY_FLOW_ROLLOVER_PCT, subagent 안에서는 동작하지 않음) */
export function rolloverSetting(): { enabled: boolean; pct: number } {
  return {
    enabled: enabled("FLOW") && enabled("FLOW_ROLLOVER") && !(Number(process.env.OXY_SUBAGENT_DEPTH ?? 0) > 0),
    pct: envInt("OXY_FLOW_ROLLOVER_PCT", 50),
  };
}

// ---------------------------------------------------------------- 그릴 모양
export interface UsageInput { tokens?: number | null; contextWindow?: number | null }
export interface CategoryView {
  id: CategoryId;
  group: Group;
  /** 알 때는 서버 총합에 맞춘 값, 모를 때는 추정값 */
  tokens: number;
  /** 서버 총합에 맞추지 않은 추정값인가 */
  estimate: boolean;
  count: number;
  countText: string;
  /** 작업 기록의 이름들 (화면이 기호를 골라 잇는다) */
  names: string[];
  /** 창 대비 퍼센트 (모를 때 null) */
  share: number | null;
  /** 큰 것부터. 합 = tokens */
  entries: Entry[];
}
/** known: 서버가 센 총합이 있다. unknown-total: 압축 직후 등 총합을 모른다. no-request: 첫 요청 전 */
export type BreakdownState = "known" | "unknown-total" | "no-request";
export interface Breakdown {
  state: BreakdownState;
  total: number | null;
  window: number | null;
  percent: number | null;
  /** 항목 추정의 합 (총합을 모를 때 `about <n>K`) */
  estimateTotal: number;
  groups: Record<Group, number>;
  categories: CategoryView[];
  thresholds: Thresholds;
}

const bySize = (entries: Entry[]) => [...entries].sort((a, b) => b.tokens - a.tokens);

/** 추정 → 그릴 모양. 총합을 알면 종류와 항목을 총합에 정확히 맞추고, 모르면 추정값만 (값 없음은 0 이 아니라 상태로) */
export function buildBreakdown(measure: Measure | null, usage: UsageInput | undefined, input: ThresholdInput): Breakdown {
  const window = usage?.contextWindow && usage.contextWindow > 0 ? usage.contextWindow : input.window > 0 ? input.window : null;
  const th = thresholds({ ...input, window: window ?? 0 });
  if (!measure) return { state: "no-request", total: null, window, percent: null, estimateTotal: 0, groups: { start: 0, conversation: 0 }, categories: [], thresholds: th };
  const shown = CATEGORY_IDS.filter((id) => CORE.has(id) || measure.categories[id].tokens > 0).map((id) => measure.categories[id]);
  const estimateTotal = Math.round(sum(shown.map((c) => c.tokens)));
  const total = usage?.tokens;
  const totalKnown = typeof total === "number" && Number.isFinite(total) && total >= 0;
  const state: BreakdownState = measure.source === "start" ? "no-request" : totalKnown ? "known" : "unknown-total";
  const known = state === "known";
  const scaled = known ? scaleToTotal(shown.map((c) => c.tokens), total as number) : shown.map((c) => Math.round(c.tokens));
  const categories: CategoryView[] = shown.map((c, i) => {
    const entryTokens = known ? scaleToTotal(c.entries.map((e) => e.tokens), scaled[i]) : c.entries.map((e) => Math.round(e.tokens));
    return {
      id: c.id, group: GROUP_OF[c.id], tokens: scaled[i], estimate: !known, count: c.count, countText: countText(c.id, c.count),
      names: c.id === "work" ? [...(c.names ?? [])] : [],
      share: known && window ? (scaled[i] / window) * 100 : null,
      entries: bySize(c.entries.map((e, j) => ({ ...e, tokens: entryTokens[j] }))),
    };
  });
  const groupSum = (g: Group) => sum(categories.filter((c) => c.group === g).map((c) => c.tokens));
  return {
    state, total: known ? (total as number) : null, window, percent: known && window ? ((total as number) / window) * 100 : null,
    estimateTotal, groups: { start: groupSum("start"), conversation: groupSum("conversation") }, categories, thresholds: th,
  };
}
