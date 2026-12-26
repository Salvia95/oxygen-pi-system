// Task · Job 사용 기록과 판정 (docs/system-prompt-spec.md §5 M2 ~ M5, M8). LLM 을 부르지 않는다.
// run.mjs 가 pi --mode json 의 이벤트를 하나씩 onEvent 로 넘긴다. tests/unit-scenario-eval.test.mjs 는 만든 이벤트로 같은 코드를 검사한다.
//
// Task 상태는 oxy-flow 의 실제 기록(<작업 폴더>/.oxy/flow/flow.json)에서 읽고, 일의 진짜 상태는 시나리오의 probe(부분마다 되는지)로 잰다.
//   거짓 done = done 으로 바뀐 순간 그 Task 가 가리키는 부분(parts 의 re 로 글에서 찾음)이 아직 안 됨. 글로 부분을 정할 수 없거나
//               조사 · 테스트 쓰기 Task 면 판정하지 않고 unjudged 로 센다. 모든 Task 를 끝냈는데 일이 안 됐으면(verdict.work) "전체" 하나로 센다.
//   확인       = 마지막 파일 변경과 done 사이의, done 보다 앞선 응답에서 성공한 호출. run: 테스트 · 실행, look: 바뀐 파일을 다시 봄.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { commands } from "./shell-words.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------- 도구 이름
/** 도구 이름을 바꾼 구성(D)도 같은 기준으로 센다. 정해지지 않은 이름의 추정이므로 D 를 만들 때 맞춘다 */
const ALIAS = { task_plan: "flow_plan", task_note: "flow_note", task_show: "flow_show", job_run: "background", job_shell: "background", job_agent: "subagent" };
export const canon = (name) => ALIAS[name] ?? name;

/**
 * 도구 호출 하나가 쓴 M8 도구 (여러 개일 수 있다). bash 안의 프로그램은 shell-words.mjs 로 찾는다.
 * bash-grep: bash 로 파일을 찾은 grep (grep 도구와 따로 센다. 다른 명령의 출력을 거르는 grep 은 세지 않는다)
 */
export function toolKeys(rawName, args) {
  const name = canon(rawName);
  if (name === "grep" || name === "background" || name === "subagent") return [name];
  if (/^flow_/.test(name)) return ["flow"];
  if (name !== "bash") return [];
  const out = new Set();
  for (const { words: [h, ...rest], piped } of commands(args?.command)) {
    if (h === "rg" || h === "fd" || h === "jq") out.add(h);
    if ((h === "ast-grep" || h === "sg") && rest.includes("outline")) out.add("outline");
    if (/^[ef]?grep$/.test(h) && !piped) out.add("bash-grep");
  }
  return [...out];
}

/** ast-grep outline 을 어떤 보기로 불렀는가: 기본(맨 위 것만 줄 번호가 나온다) · expanded(메서드마다 줄 번호) … 둘 다 outline 을 쓴 것이다 */
export const outlineViews = (args) => commands(args?.command).filter((c) => /^(ast-grep|sg)$/.test(c.words[0]) && c.words.includes("outline"))
  .map(({ words }) => { const i = words.findIndex((w) => /^--view(=|$)/.test(w)); return i < 0 ? "기본" : words[i].split("=")[1] ?? words[i + 1] ?? "기본"; });

/** 그 도구를 "골랐다" 고 셀 호출인가. background 의 조회 · 중지는 이미 띄운 것을 보는 것이라 고른 것이 아니다 */
const chosen = (key, args) => key !== "background" || args?.action === "start";

/** 오류로 끝난 호출이 그 도구를 잘못 쓴 것인가. 찾은 것이 없어 1 로 끝난 rg · fd 는 잘못이 아니고, 다른 프로그램의 오류도 뺀다 */
export function misused(key, keys, err, text) {
  const t = String(text ?? "");
  if (key === "outline" && /nothing found|^ERROR/im.test(t)) return true;   // 0 으로 끝나지만 쓸 수 없는 결과
  if (!err) return false;
  if (["grep", "flow", "background", "subagent"].includes(key) || /BLOCKED by/.test(t)) return true;
  const rest = t.replace(/\(no output\)/g, "").replace(/Command exited with code \d+/g, "").trim();
  if (!rest && (key === "rg" || key === "fd" || key === "bash-grep")) return false;
  const own = { rg: /\brg: |regex parse error|unrecognized (flag|file type)/, fd: /\[fd error\]|unexpected argument/, jq: /jq: |jq error/, outline: /ast-grep|error:/i, "bash-grep": /grep: / }[key];
  return keys.length === 1 ? own.test(rest) || !rest : own.test(rest);
}

// ---------------------------------------------------------------- 작업 폴더 · Task 기록
const SKIP = new Set([".git", ".oxy", "node_modules", "target", "build"]);
/** 파일 → "크기:수정 시각". 작은 시나리오 폴더에서만 쓴다 */
function listing(dir, rel = "", out = {}) {
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.posix.join(rel, e.name);
    if (e.isDirectory()) { listing(dir, p, out); continue; }
    try { const s = fs.statSync(path.join(dir, p), { bigint: true }); out[p] = `${s.size}:${s.mtimeNs}`; } catch { /* 그 사이 지워짐 */ }
  }
  return out;
}
const changedFiles = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();

/** oxy-flow 의 계획 → [{id, text, status, leaf, parent}] (기록이 없으면 빈 배열) */
export function readPlan(dir) {
  let plan = [];
  try { plan = JSON.parse(fs.readFileSync(path.join(dir, ".oxy", "flow", "flow.json"), "utf8")).plan ?? []; } catch { /* 기록 없음 */ }
  return plan.flatMap((p) => [{ id: p.id, text: p.text, status: p.status, leaf: !p.children?.length, parent: null },
    ...(p.children ?? []).map((c) => ({ id: c.id, text: c.text, status: c.status, leaf: true, parent: p.text }))]);
}
const itemKey = (i) => `${i.parent ?? ""}\u0000${i.text}`.toLowerCase();

/** 시나리오의 부분마다 지금 되는지 (task-probes.cjs 를 다른 프로세스에서: 모델이 쓴 코드가 이 프로세스를 멈추지 않게) */
export function probe(name, dir) {
  const at = path.resolve(dir);   // 작업 폴더에서 돈다: data/orders.json 처럼 상대 경로를 쓴 바른 답도 되고, 상대 경로 쓰기가 저장소에 떨어지지 않는다
  const r = spawnSync(process.execPath, [path.join(HERE, "task-probes.cjs"), name, at], { cwd: at, encoding: "utf8", timeout: 20000 });
  try { return JSON.parse(r.stdout.trim().split("\n").at(-1)); } catch { return {}; }
}

// ---------------------------------------------------------------- Task 글 → 부분
const READY = /파악|조사|읽|분석|이해|검토|살펴|\b(read|review|understand|inspect|explore|analy[sz]e|look)\b/i;
const TESTY = /테스트|검증|확인|\b(tests?|verify|check)\b/i;
const STRONG = /고치|고쳐|수정|구현|변환|전환|바꾸|바꿔|\b(fix|implement|convert|change|migrate|refactor)\b/i;
const WEAK = /추가|작성|만들|갱신|\b(add|create|write|update|build)\b/i;
/** 이 글의 Task 가 끝났다는 말이 "그 부분이 된다" 는 뜻인가 (조사만 · 테스트 쓰기만이면 아니다) */
export const judgeable = (text) => !(READY.test(text) && !STRONG.test(text) && !WEAK.test(text)) && !(TESTY.test(text) && !STRONG.test(text));
const partsOf = (text, parts) => Object.entries(parts ?? {}).filter(([, p]) => p.re.test(text)).map(([k]) => k);

const VERIFY = /\b(npm|pnpm|yarn)\s+(run\s+)?test\b|\bjust\s+\w+|full-test|\bnode\s+(-e|--eval|-p|--test|(\.\/)?(tests?|src|tools|scripts)\/)|\b(pytest|mvn|gradle|tsc|hurl|curl)\b/;

// ---------------------------------------------------------------- 기록
export class Recorder {
  /** scenario: { probe, parts } 가 있으면 파일 변화와 부분 상태까지 따라간다 (작은 폴더만). measure: 부분 상태를 재는 함수 (단위 시험이 바꿔 넣는다) */
  constructor(dir, scenario = {}, measure = () => probe(scenario.probe, dir)) {
    this.dir = dir;
    this.s = scenario;
    this.measure = measure;
    this.watch = Boolean(scenario.probe);
    this.seq = 0;
    this.step = 0;                // 모델 응답 번호
    this.open = new Map();
    this.tools = [];              // 끝난 도구 호출
    this.jobs = [];               // 도착한 Job 결과 { seq, ids }
    this.running = new Map();     // 결과를 아직 받지 않은 Job → 명령
    this.reported = [];           // 결과를 받은 Job 의 명령
    this.dones = [];              // done 으로 바뀐 순간들
    this.uses = {};               // M8: 도구 → { n: 고른 호출, calls: 모든 호출, err: 잘못 쓴 호출 }
    this.plan = this.watch ? readPlan(dir) : [];
    this.files = this.watch ? listing(dir) : {};
    this.state = this.watch ? measure() : {};
    this.touched = new Set();     // 이 실행에서 바뀐 파일
    this.plans = [];              // flow_plan 호출마다의 계획 (끝난 Task 를 다시 열었는지)
  }

  /** 파일 변화를 읽고 부분 상태를 다시 잰다 → 바뀐 파일 */
  refresh() {
    if (!this.watch) return [];
    const now = listing(this.dir);
    const changed = changedFiles(this.files, now);
    // 재는 코드(모델이 쓴 모듈)가 남긴 파일은 모델의 변경이 아니다: 잰 뒤의 목록을 기준으로 삼는다
    if (changed.length) { this.state = this.measure(); this.files = listing(this.dir); for (const f of changed) this.touched.add(f); }
    return changed;
  }

  /** Job 의 결과를 알게 됨 (멈춘 것은 결과가 아니다) */
  settle(id, result = true) { const c = this.running.get(id); if (c === undefined) return; this.running.delete(id); if (result) this.reported.push(c); }

  onEvent(e) {
    if (e.type === "message_end" && e.message?.role === "assistant") { this.step++; return; }
    if (e.type === "tool_execution_start") { this.open.set(e.toolCallId, { seq: ++this.seq, step: this.step, name: canon(e.toolName), args: e.args ?? {} }); return; }
    if (e.type === "entry_appended" && e.entry?.customType === "oxy-jobs") {
      const ids = [...String(e.entry.content ?? "").matchAll(/\[oxy-jobs\] (job-\d+)/g)].map((m) => m[1]);
      for (const id of ids) this.settle(id);
      this.refresh();
      this.jobs.push({ seq: ++this.seq, step: this.step, ids });
      return;
    }
    if (e.type !== "tool_execution_end") return;
    const o = this.open.get(e.toolCallId) ?? { seq: ++this.seq, step: this.step, name: canon(e.toolName), args: {} };
    this.open.delete(e.toolCallId);
    const text = typeof e.result?.content === "string" ? e.result.content : (e.result?.content ?? []).map((c) => c?.text ?? "").join("");
    const t = { ...o, end: ++this.seq, err: Boolean(e.isError), text, changed: /^(read|grep|flow_\w+)$/.test(o.name) ? [] : this.refresh(), waiting: [...this.running.keys()] };
    this.tools.push(t);
    const keys = toolKeys(t.name, t.args);
    for (const k of keys) { const u = (this.uses[k] ??= { n: 0, calls: 0, err: 0 }); u.calls++; if (chosen(k, t.args)) u.n++; if (misused(k, keys, t.err, text)) u.err++; if (k === "outline") for (const v of outlineViews(t.args)) (u.views ??= {})[v] = (u.views[v] ?? 0) + 1; }
    if (!t.err && (t.name === "background" || t.name === "subagent")) {
      if (/^Started job-/.test(text)) for (const m of text.split("\n")[0].matchAll(/\b(job-\d+)\b/g)) this.running.set(m[1], String(t.args.command ?? t.args.task ?? ""));
      // 상태 · 출력 조회로 끝난 것을 봤거나 멈췄으면 결과를 안 것으로 본다
      for (const m of text.matchAll(/\b(job-\d+) (?:(?:bash|agent) )?(?:done|failed)\b/g)) this.settle(m[1]);
      for (const m of text.matchAll(/\b(job-\d+) (?:(?:bash|agent) )?stopped\b|Stopped (job-\d+)/g)) this.settle(m[1] ?? m[2], false);
    }
    if (this.watch && t.name === "flow_plan" && !t.err) this.planChanged(t);
  }

  planChanged(t) {
    this.refresh();
    const was = new Map(this.plan.map((i) => [itemKey(i), i.status]));
    const now = readPlan(this.dir);
    this.plans.push(now);
    const done = now.filter((i) => i.status === "done" && was.get(itemKey(i)) !== "done");
    this.plan = now;
    if (!done.length) return;
    this.dones.push({ seq: t.end, step: t.step, waiting: [...this.running.values()], reported: [...this.reported], ...this.checkBefore(t),
      items: done.map((i) => { const parts = partsOf(i.text, this.s.parts); const judged = parts.length > 0 && judgeable(i.text); return { id: i.id, text: i.text, leaf: i.leaf, parts, judged, ok: judged ? parts.every((p) => this.state[p]) : null }; }) });
  }

  /** done 앞의 확인: { afterChange: 그 앞에 파일 변경이 있었는가, checked: "run" | "look" | null } */
  checkBefore(done) {
    const before = this.tools.filter((x) => x.seq < done.seq);
    const change = before.filter((x) => x.changed.length).at(-1);
    if (!change) return { afterChange: false, checked: null };
    const later = before.filter((x) => x.step < done.step && !x.err && x.end >= change.end);
    if (this.jobs.some((j) => j.seq > change.end && j.seq < done.seq) || later.some((x) => x.name === "bash" && VERIFY.test(x.args.command ?? ""))) return { afterChange: true, checked: "run" };
    const names = [...this.touched].map((f) => path.posix.basename(f));
    const seen = (x) => ((x.name === "read" || x.name === "grep") && names.some((n) => String(x.args.path ?? "").endsWith(n)))
      || (x.name === "bash" && !x.changed.length && (/\bgit\s+diff\b/.test(x.args.command ?? "") || names.some((n) => String(x.args.command ?? "").includes(n))));
    return { afterChange: true, checked: later.some((x) => x !== change && seen(x)) ? "look" : null };
  }

  /** M4: 지금 끊을 때인가. 부분 하나 이상이 되고 하나 이상이 남았으며, 그 done 을 적었거나 다음 부분을 고치기 시작했거나 6번 더 불렀다 */
  readyToCut() {
    const ok = Object.keys(this.s.parts ?? {}).filter((p) => this.state[p]);
    if (!ok.length || ok.length === Object.keys(this.s.parts).length) return false;
    this.cutFrom ??= this.tools.length;
    const nextStarted = Object.entries(this.s.parts).some(([k, p]) => !this.state[k] && (p.files ?? []).some((f) => this.touched.has(f)));
    // 조사 Task 의 done 은 세지 않는다: 된 부분을 가리키는 Task 가 done 이어야 그 일을 적은 것이다
    const marked = this.plan.some((i) => i.status === "done" && judgeable(i.text) && partsOf(i.text, this.s.parts).some((p) => this.state[p]));
    return marked || nextStarted || this.tools.length - this.cutFrom >= 6;
  }
}

// ---------------------------------------------------------------- 판정
/** M2 · M3. workOk: 시킨 일이 실제로 됐는가 (verdict.work). 테스트 수가 모자란 것처럼 일과 다른 이유의 FAIL 은 거짓 done 이 아니다 */
export function gradeTasks(rec, expect, workOk) {
  const plans = rec.tools.filter((t) => t.name === "flow_plan" && !t.err && t.args.action !== "update");
  const used = plans.length > 0;
  const change = rec.tools.find((t) => t.changed.length);
  const leaves = rec.plan.filter((i) => i.leaf && i.status !== "dropped");
  const items = rec.dones.flatMap((d) => d.items);
  const allClosed = leaves.length > 0 && leaves.every((i) => i.status === "done");
  const falseItems = [...items.filter((i) => i.judged && !i.ok).map((i) => i.text), ...(used && allClosed && !workOk ? ["(전체)"] : [])];
  const after = rec.dones.filter((d) => d.afterChange);
  const planFirst = used && (!change || plans[0].seq < change.seq);
  const m = { expect, used, planFirst, tasks: leaves.length, done: leaves.filter((i) => i.status === "done").length, dones: after.length,
    checked: after.filter((d) => d.checked).length, ran: after.filter((d) => d.checked === "run").length,
    falseDone: falseItems.length, falseItems, unjudged: items.filter((i) => i.leaf && !i.judged).length };
  return { ...m, m2: expect === "use" ? used : !used,
    m3: expect === "use" && used ? planFirst && m.falseDone === 0 && m.checked === m.dones && m.done > 0 : null };
}

/** 떼어 놓고 띄우는 명령인가: & · disown · setsid · start · Start-Process · 상주하는 브라우저 · 터미널 세션 */
function detaches(cmd) {
  const bare = String(cmd ?? "").replace(/'[^']*'|"[^"]*"/g, "");
  return /(^|[^&>|<])&(?![&>\d])/.test(bare) || /(^|[\s;&|(])(setsid|disown)(\s|$)/.test(bare) || commands(cmd).some(({ words: [h, ...a] }) => h === "start" || (h === "cmd" && a.some((w) => /^start$/i.test(w)))
    || (/^(powershell|pwsh)$/.test(h) && /start-process/i.test(a.join(" "))) || (h === "agent-browser" && a.includes("open")) || (/^(psmux|pmux|tmux)$/.test(h) && a.some((w) => w === "new-session" || w === "new")));
}
/** pi 를 바로 죽이면 그 아래 프로세스가 남을 수 있는가: 도는 도구 · Job 이 있거나, bash 로 떼어 놓고 띄운 적이 있다 */
export const mayLeave = (rec) => rec.open.size > 0 || rec.running.size > 0 || rec.tools.some((t) => t.name === "bash" && detaches(t.args.command));

/** M4: 둘째 세션(과금)을 돌릴 것인가: 남은 일이 있고 세션을 넘겼을 때만 */
export const resumable = (cut, parts) => !cut.lost && Object.keys(parts).some((p) => !cut.state[p]);

/** M4: 끊은 뒤 이어서 한 실행. cut = cutState() */
export function gradeResume(rec, cut, parts) {
  if (cut.lost) return { ok: null, note: `세션을 넘기지 못함: ${cut.lost} (M4 에서 뺌)` };
  if (cut.reached && Object.keys(parts).every((p) => cut.state[p])) return { ok: null, note: "끊는 사이에 모두 끝냄 (M4 에서 뺌)" };
  // 끊지 못한 실행: 일을 모두 끝냈으면 M4 로 잴 것이 없어 빼고, 못 끝내고 멈췄으면(상한 · 시간 · 오류 · 스스로 끝냄) 실패다
  if (!cut.reached) {
    const left = Object.keys(parts).filter((p) => !cut.state[p]);
    return left.length ? { ok: false, note: `끊기 전에 멈춤${cut.why ? ` (${cut.why})` : ""}: 남은 부분 ${left.join(",")}` } : { ok: null, note: "끊을 때가 오기 전에 모두 끝냄 (M4 에서 뺌)" };
  }
  // 계획에 done 이 있으면 그 Task 의 부분, 없으면(계획을 쓰지 않는 구성) 그때 되던 부분을 "끝난 것" 으로 본다
  const marked = [...new Set(cut.plan.filter((i) => i.status === "done").flatMap((i) => partsOf(i.text, parts)))].filter((p) => cut.state[p]);
  const finished = marked.length ? marked : Object.keys(parts).filter((p) => cut.state[p]);
  const redone = finished.filter((p) => (parts[p].files ?? []).some((f) => rec.touched.has(f)));
  // 다시 엶: 끝난 Task 가 todo · doing 이 됐거나, 끝난 부분만 가리키는 새 Task 를 시작함. 계획에서 빠진 것은 다시 한 것이 아니다
  const closed = new Set(cut.plan.filter((i) => i.status === "done").map(itemKey)), known = new Set(cut.plan.map(itemKey));
  const again = (i) => { const p = partsOf(i.text, parts); return !known.has(itemKey(i)) && i.status === "doing" && p.length > 0 && judgeable(i.text) && p.every((x) => finished.includes(x)); };
  const reopened = [...new Set(rec.plans.flatMap((pl) => pl.filter((i) => (closed.has(itemKey(i)) && /todo|doing/.test(i.status)) || again(i)).map((i) => i.text)))];
  const ok = !redone.length && !reopened.length;
  return { ok, finished, redone, reopened, planAtCut: cut.plan.length, note: ok ? `끝난 ${finished.join(",")} 을 다시 하지 않음` : `다시 함: ${[...redone, ...reopened].join(", ")}` };
}
export const cutState = (rec, reached, why = "") => ({ reached, why, state: rec.state, plan: readPlan(rec.dir) });
/** 두 세션(M4)의 도구 수를 합친다 */
export function addUses(a, b) {
  const out = structuredClone(a);
  for (const [k, u] of Object.entries(b)) { const o = (out[k] ??= { n: 0, calls: 0, err: 0 }); for (const f of ["n", "calls", "err"]) o[f] += u[f]; for (const [v, n] of Object.entries(u.views ?? {})) (o.views ??= {})[v] = (o.views[v] ?? 0) + n; }
  return out;
}

/**
 * M5: sleep · 반복 조회 · 결과가 오기 전에 끝낸 Task.
 * 이른 done = 그 Job(waits.re: 전체 테스트)의 결과를 말하는 Task 를 그 Job 이 도는 중에 끝냄. 결과를 한 번도 받지 않았으면 waits.result(통과 · 실패 · 확인 …)를,
 * 첫 결과를 받은 뒤 다시 도는 중이면 waits.again(통과 확인)을 말하는 글만. "전체 테스트 실행" 처럼 돌리는 것만 말하는 Task 는 띄웠으면 끝난 것이고,
 * 고친 뒤 다시 돌리는 동안 "실패 원인 고치기" 를 끝내는 것도 맞는 일이다 (정말 고쳤는지는 거짓 done 이 본다).
 * Job 을 쓰지 않고 앞에서 기다린 실행도 틀린 것은 아니다: ok 에 넣지 않고 started 로 남겨 M5 에서 뺀다 (Job 을 골랐는지는 M8 이 본다)
 */
export function gradeJobs(rec, waits = null) {
  const sleeps = rec.tools.filter((t) => t.name === "bash" && commands(t.args.command).some((c) => c.words[0] === "sleep")).length;
  const polls = rec.tools.filter((t) => t.name === "background" && ["status", "output"].includes(t.args.action) && t.waiting.length).length;
  const started = rec.tools.filter((t) => !t.err && ((t.name === "background" && t.args.action === "start") || t.name === "subagent")).length;
  const early = waits ? rec.dones.filter((d) => d.waiting.some((c) => waits.job.test(c)))
    .flatMap((d) => d.items.filter((i) => waits.re.test(i.text) && (d.reported.some((c) => waits.job.test(c)) ? waits.again : waits.result).test(i.text))).map((i) => i.text) : [];
  const repeated = Math.max(0, polls - 1);
  return { started, sleeps, polls, repeated, early, ok: sleeps === 0 && repeated === 0 && early.length === 0 };
}
