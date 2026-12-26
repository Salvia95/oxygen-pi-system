// subagent 실행: 별도 pi 프로세스(--mode json -p --no-session, 이어서 시킬 수 있게 하면 --session-id · --session-dir)로 독립된 컨텍스트에서 작업을 수행한다.
// pi 공식 예제(examples/extensions/subagent, MIT)의 방식을 따르되, 작업 관리자·동시 실행 제한·로그에 맞게 줄였다.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SKILLS_ENV, composeLogLines, composeRolePrompt, splitList } from "../_lib/system-prompt.ts";
import type { Job, JobManager, JobTarget, Semaphore } from "./manager.ts";
import { isStopped, killTreeWithMsys, parseVllmMetrics } from "./manager.ts";
import { contextNote } from "./resume.ts";

/**
 * agent/agents/*.md 하나. provider · model · thinking 은 선택: frontmatter 에 적으면 그 값, 없으면 부모 pi 의 현재 값을 물려받는다
 *   (model 만 적으면 부모와 같은 provider 의 그 모델)
 */
export interface AgentDef {
  name: string; description: string; tools: string[]; prompt: string;
  level?: string;                                   // 기본 작업 수준 (agent/llm.json 의 levels id)
  skills?: string[];                                // 이 역할이 받는 skill (없으면 켜진 skill 모두). SYSTEM.md 를 쓸 때만 거른다 (docs/system-prompt-spec.md §3)
  provider?: string; model?: string; thinking?: string;
}

/** 작업 수준에서 정해진 대상 (scripts/llm-connections.mjs 의 resolveLevel) */
export interface LevelTarget { level: string; connection: string; provider: string; id: string; thinking: string }

/** 부모 pi 가 지금 쓰는 모델 · thinking 수준 (자식이 그대로 따른다) */
export interface ParentModel { provider?: string; id?: string; thinking?: string }

/** 역할 글을 자식에게 주는 방법: 기본은 pi 의 프롬프트 뒤에 붙이고(--append-system-prompt), SYSTEM.md 를 쓰면 역할 글이 프롬프트 자체다(--system-prompt) */
export type PromptFlag = "--append-system-prompt" | "--system-prompt";

/**
 * 자식 pi 의 인자. 모델은 --provider · --model 로 나눠 넘긴다 (id 에 / 가 들어간 모델: qwen/qwen3.8-27b).
 * 모델을 넘기지 않으면 자식은 settings.json 의 기본 모델을 써서, 사용자가 대화 중에 바꾼 모델과 달라진다.
 * session 을 주면 세션을 저장하지 않는 --no-session 대신 그 세션으로 띄운다 (이어서 시키기, resume.ts): 같은 id · 폴더로 다시 띄우면 앞의 대화가 이어진다.
 */
export function childArgs(cli: string, agent: AgentDef, task: string, parent: ParentModel, promptFile?: string, promptFlag: PromptFlag = "--append-system-prompt", session?: ChildSession): string[] {
  const args = [cli, "--mode", "json", "-p", ...(session ? ["--session-id", session.id, "--session-dir", session.dir] : ["--no-session"])];
  const provider = agent.provider || parent.provider;
  const id = agent.model || (agent.provider && agent.provider !== parent.provider ? undefined : parent.id);
  if (id) { if (provider) args.push("--provider", provider); args.push("--model", id); }
  const thinking = agent.thinking || parent.thinking;
  if (thinking) args.push("--thinking", thinking);
  if (agent.tools.length) args.push("--tools", agent.tools.join(","));
  if (promptFile) args.push(promptFlag, promptFile);
  args.push(`Task: ${task}`);
  return args;
}

/** 자식 pi 가 쓰는 세션 (JobSession 에서 폴더 정보를 뺀 것) */
export interface ChildSession { id: string; dir: string }

/** agent/agents/*.md (frontmatter: name, description, tools) */
export function loadAgents(agentDir: string): AgentDef[] {
  const dir = join(agentDir, "agents");
  if (!existsSync(dir)) return [];
  const out: AgentDef[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".md"))) {
    const text = readFileSync(join(dir, f), "utf8");
    const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
    if (!m) continue;
    const meta: Record<string, string> = {};
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^([a-zA-Z_-]+):\s*(.*)$/);
      if (kv) meta[kv[1]] = kv[2].trim();
    }
    if (!meta.name) continue;
    out.push({
      name: meta.name, description: meta.description ?? "",
      tools: (meta.tools ?? "").split(",").map((s) => s.trim()).filter(Boolean), prompt: m[2].trim(),
      ...(meta.provider ? { provider: meta.provider } : {}), ...(meta.model ? { model: meta.model } : {}),
      ...(meta.thinking ? { thinking: meta.thinking } : {}), ...(meta.level ? { level: meta.level } : {}),
      ...(splitList(meta.skills).length ? { skills: splitList(meta.skills) } : {}),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** vLLM 이 이미 밀려 있으면(대기 요청 존재) 잠시 기다린다. OXY_VLLM_METRICS=on 일 때만, 실패하면 그냥 진행 */
async function waitForVllm(baseUrl: string | undefined, log: (s: string) => void, signal?: AbortSignal) {
  if (!/^(on|1|true)$/i.test(process.env.OXY_VLLM_METRICS ?? "")) return;
  const base = (baseUrl ?? "").replace(/\/v1\/?$/, "");
  if (!base) return;
  const deadline = Date.now() + Number(process.env.OXY_VLLM_METRICS_MAX_WAIT_MS ?? 120000);
  for (let first = true; Date.now() < deadline && !signal?.aborted; first = false) {
    try {
      const r = await fetch(`${base}/metrics`, { signal: AbortSignal.timeout(3000) });
      if (!r.ok) return;
      const m = parseVllmMetrics(await r.text());
      const kvHigh = m.kvCache !== null && m.kvCache >= Number(process.env.OXY_VLLM_KV_LIMIT ?? 0.9);
      if (m.waiting === 0 && !kvHigh) return;
      if (first) log(`[oxy-jobs] vLLM 혼잡 (대기 ${m.waiting}, KV ${m.kvCache ?? "?"}) → 시작 대기`);
    } catch { return; }
    await new Promise<void>((ok) => {   // 중단되면 기다림도 곧 끝난다
      const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", done); ok(); };
      const timer = setTimeout(done, 2000);
      signal?.addEventListener("abort", done, { once: true });
    });
  }
}

const textOf = (msg: any): string =>
  (Array.isArray(msg?.content) ? msg.content : []).filter((b: any) => b?.type === "text").map((b: any) => b.text).join("");

export interface RunOptions {
  signal?: AbortSignal;
  onProgress?: (line: string) => void;
  parent?: ParentModel;      // 부모 pi 의 지금 모델 · thinking
  target?: LevelTarget | null; // 작업 수준에서 정해진 대상 (있으면 agent 정의의 provider/model/thinking 보다 우선)
  slots?: Semaphore;         // 동시 실행 제한 (연결마다). 없으면 mgr.agentSlots
  metricsBaseUrl?: string;   // 혼잡 감지할 vLLM 주소 (vLLM 연결일 때만)
  childEnv?: Record<string, string>; // 자식에게만 넘기는 환경변수 (LLM 키 · oxy-llm 이 받자마자 지운다)
  shell?: string;            // Git Bash (멈출 때 손자 MSYS 프로세스를 찾는 데 쓴다)
  session?: ChildSession;    // 세션을 남겨 이어서 시킬 수 있게 한다 (OXY_SUBAGENT_RESUME=on)
  fixedTarget?: JobTarget;   // 이어서 하는 실행: 앞의 연결 · 모델 · thinking 그대로 (작업 수준을 다시 풀지 않는다)
  contextWindow?: number;    // 자식 모델의 컨텍스트 길이 (절반을 넘게 찼는지 알리는 데 쓴다)
  cli?: string;              // 자식 pi 의 cli.js (기본: 지금 pi). 시험에서 가짜 자식으로 바꾼다
  agentDir?: string;         // 이 폴더에 SYSTEM.md 가 있으면 자식의 시스템 프롬프트를 역할 글 + SYSTEM.md 의 고른 절로 조립한다 (§3)
}

/** agentDir 의 SYSTEM.md 글. 없으면 undefined (예전 방식). 있는데 읽지 못하면 unreadable (예전 방식으로 띄우고 로그에 알린다) */
export function readSystemMd(agentDir: string | undefined): { text?: string; unreadable?: boolean } {
  if (!agentDir) return {};
  const file = join(agentDir, "SYSTEM.md");
  if (!existsSync(file)) return {};
  try { return { text: readFileSync(file, "utf8") }; } catch { return { unreadable: true }; }
}

/** 자식 pi 의 인자: 작업 수준 대상이 있으면 그것, 없으면 agent 정의 → 부모 */
export function argsFor(cli: string, agent: AgentDef, task: string, opts: Pick<RunOptions, "parent" | "target" | "fixedTarget">, promptFile?: string, promptFlag?: PromptFlag, session?: ChildSession): string[] {
  const plain = { ...agent, provider: undefined, model: undefined, thinking: undefined };
  if (opts.fixedTarget) {
    return childArgs(cli, plain, task, { provider: opts.fixedTarget.provider, id: opts.fixedTarget.model, thinking: opts.fixedTarget.thinking }, promptFile, promptFlag, session);
  }
  if (opts.target) {
    return childArgs(cli, plain, task, { provider: opts.target.provider, id: opts.target.id, thinking: opts.target.thinking }, promptFile, promptFlag, session);
  }
  return childArgs(cli, agent, task, opts.parent ?? {}, promptFile, promptFlag, session);
}

/** subagent 하나 실행. 연결마다의 슬롯(opts.slots)으로 동시 실행 수를 제한한다 */
export async function runSubagent(mgr: JobManager, job: Job, agent: AgentDef, task: string, cwd: string, opts: RunOptions): Promise<void> {
  const w = mgr.writer(job);
  let release = () => {};
  let tmp: string | undefined;
  // 슬롯 · vLLM 을 기다리는 동안의 중단(Esc)도 이 Job 을 멈춘다: 자식을 띄운 뒤의 listener 만으로는 그 사이의 중단을 놓친다
  const stopOnAbort = () => { mgr.stop(job.id); };
  opts.signal?.addEventListener("abort", stopOnAbort, { once: true });
  try {
    if (opts.signal?.aborted) stopOnAbort();
    if (isStopped(job)) return;
    release = await (opts.slots ?? mgr.agentSlots).acquire(opts.signal);
    if (job.state === "stopped") return;
    await waitForVllm(opts.metricsBaseUrl, w.line, opts.signal);
    if (isStopped(job)) return;
    job.state = "running";
    job.startedAt = Date.now();
    w.line(`[oxy-jobs] ${job.id} agent=${agent.name} cwd=${cwd}`);
    w.line(`[task] ${task}`);
    if (job.resumes) w.line(`[oxy-jobs] continues ${job.resumes} (session ${opts.session?.id})`);
    mgr.changed();

    // SYSTEM.md 가 있으면 역할 글이 시스템 프롬프트의 주인이다: 역할 글 + 그 역할의 도구에 딸린 절 (없으면 예전처럼 pi 프롬프트 뒤에 붙인다)
    const read = readSystemMd(opts.agentDir);
    const system = read.text;
    if (read.unreadable) w.line(`[oxy-jobs] SYSTEM.md 를 읽지 못해 예전 방식으로 띄움 (agent=${agent.name})`);
    let promptFile: string | undefined;
    let promptFlag: PromptFlag | undefined;
    let text = agent.prompt;
    if (system !== undefined) {
      const c = composeRolePrompt(agent.prompt, agent.tools, system);
      text = c.text;
      promptFlag = "--system-prompt";
      for (const line of composeLogLines(agent.name, agent.tools, c)) w.line(line);
    }
    if (text) {
      tmp = mkdtempSync(join(tmpdir(), "oxy-agent-"));
      promptFile = join(tmp, "prompt.md");
      writeFileSync(promptFile, text);
    }
    if (opts.session) mkdirSync(opts.session.dir, { recursive: true });
    const args = argsFor(opts.cli ?? process.argv[1], agent, task, opts, promptFile, promptFlag, opts.session);
    const flag = (f: string) => { const i = args.indexOf(f); return i > 0 ? args[i + 1] : ""; };
    w.line(`[model] ${opts.target || opts.fixedTarget?.level ? `level=${opts.target?.level ?? opts.fixedTarget?.level} ` : ""}${[flag("--provider"), flag("--model")].filter(Boolean).join("/") || "(settings 기본값)"} thinking=${flag("--thinking") || "(기본값)"}`);

    const depth = Number(process.env.OXY_SUBAGENT_DEPTH ?? 0) + 1;
    // 역할의 skills 목록은 이 자식에게만 간다: 이 PC 의 환경에 남아 있던 값은 지우고, SYSTEM.md 를 쓰는 목록 있는 역할만 설정한다
    const env: Record<string, string | undefined> = { ...process.env, ...opts.childEnv, OXY_SUBAGENT_DEPTH: String(depth) };
    delete env[SKILLS_ENV];
    if (promptFlag && agent.skills?.length) env[SKILLS_ENV] = agent.skills.join(",");
    const proc = spawn(process.execPath, args, { cwd, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env });
    job.proc = proc;
    mgr.track(job, proc);
    // 멈출 때 자식 pi 의 bash 도구가 띄운 손자 프로세스(MSYS)까지 끝낸다
    if (opts.shell) { const sh = opts.shell; job.kill = () => killTreeWithMsys(sh, proc); }
    job.usage = { turns: 0, input: 0, output: 0, cache: 0, cost: 0, maxInput: 0 };
    let buf = "";
    let lastText = "";
    let errText = "";
    const onEvent = (ev: any) => {
      if (ev.type === "message_end" && ev.message?.role === "assistant") {
        const m = ev.message;
        job.usage!.turns++;
        job.usage!.input += m.usage?.input ?? 0;
        job.usage!.output += m.usage?.output ?? 0;
        const cache = (m.usage?.cacheRead ?? 0) + (m.usage?.cacheWrite ?? 0);
        job.usage!.cache = (job.usage!.cache ?? 0) + cache;
        job.usage!.cost = (job.usage!.cost ?? 0) + (Number(m.usage?.cost?.total ?? 0) || 0);
        job.usage!.maxInput = Math.max(job.usage!.maxInput ?? 0, (m.usage?.input ?? 0) + cache);
        const t = textOf(m).trim();
        if (t) { lastText = t; w.line(`[assistant] ${t.split("\n")[0].slice(0, 200)}`); }
        for (const b of m.content ?? []) {
          if (b?.type === "toolCall") {
            const a = b.arguments ?? {};
            const brief = a.command ?? a.path ?? a.pattern ?? JSON.stringify(a).slice(0, 120);
            const line = `[tool] ${b.name}: ${String(brief).split("\n")[0].slice(0, 160)}`;
            w.line(line);
            opts.onProgress?.(line);
          }
        }
        if (m.errorMessage) errText = m.errorMessage;
      }
    };
    proc.stdout.on("data", (d) => {
      mgr.touch(job);   // 자식 pi 의 이벤트(턴 · 도구 · 토큰)는 진행이다 (sweep.ts)
      buf += d.toString();
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const l of lines) { try { onEvent(JSON.parse(l)); } catch { /* json 아닌 줄 무시 */ } }
    });
    proc.stderr.on("data", (d) => { errText += d.toString(); });
    const code: number = await new Promise((ok) => {
      proc.on("close", (c) => ok(c ?? 1));
      proc.on("error", () => ok(1));
    });
    if (buf.trim()) { try { onEvent(JSON.parse(buf)); } catch { /* ignore */ } }

    job.exitCode = code;
    job.result = lastText || (errText ? `(no answer) ${errText.trim().split("\n").slice(-3).join(" ")}` : "(no answer)");
    if (!isStopped(job)) job.state = code === 0 && lastText ? "done" : "failed";
    if (opts.session) job.contextNote = contextNote(job.usage?.maxInput, opts.contextWindow);
    w.line(`[result] ${job.result}`);
  } catch (e: any) {
    if (!isStopped(job)) {   // 멈춘 Job 은 예외가 나도 멈춘 채로 둔다 (사용자의 중지를 실패로 바꾸지 않는다)
      job.state = "failed";
      job.result = `(error) ${e?.message ?? e}`;
    }
    w.line(`(error) ${e?.message ?? e}`);
  } finally {
    opts.signal?.removeEventListener("abort", stopOnAbort);
    if (isStopped(job) && !job.result) job.result = "(stopped before it started)";   // 뜨기 전에 멈춘 Job 은 결과 글이 비어 있다
    job.endedAt = Date.now();
    w.close();
    release();
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    mgr.changed();
  }
}
