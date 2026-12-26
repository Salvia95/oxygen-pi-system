/**
 * oxy-jobs: 백그라운드 작업과 subagent 를 관리한다 (작은 컨텍스트를 아끼고, 진행 상황을 화면에 보여 준다).
 *
 * 도구
 *   background  긴 명령을 백그라운드로 실행 → 끝나면 모델을 깨워 결과를 알린다 (polling 불필요)
 *   subagent    독립된 컨텍스트의 도우미 agent 에게 작업을 맡긴다 (병렬 가능, wait:false 면 백그라운드)
 * 화면: 입력창 위 작업 패널 · 상태줄 · /jobs (로그 보기 · Windows Terminal 옆 창에 로그 · 중지)
 * 모니터: 대화형 모드에서는 agent/jobs/run-<pid>-<시작 시각>/state.json 에 상태를 쓰고 control/ 의 중지 요청을 받는다 (state.ts, docs/monitor-spec.md §3)
 * 비대화형(-p, json) 모드: 대화가 끝나기 전에 남은 작업을 기다렸다가 결과를 모아 이어서 진행한다.
 *
 * 환경변수: OXY_LLM_MAX_CONCURRENT (subagent 동시 실행, 기본 2), OXY_JOBS_MAX_CONCURRENT (bash 작업, 기본 4),
 *           OXY_SUBAGENT_MAX_DEPTH (기본 1: subagent 안에서는 subagent 를 쓰지 않음), OXY_VLLM_METRICS=on (혼잡 시 시작 대기),
 *           OXY_JOBS_WAIT_MS (비대화형에서 작업을 기다리는 최대 시간, 기본 subagent 총 시간 한도 + 5분 = 65분), 끄기 OXY_JOBS=off
 * 이어서 시키기 (docs/system-prompt-spec.md §3, resume.ts): OXY_SUBAGENT_RESUME=on 이면 subagent 가 세션을 남기고 resume="job-3" 으로 끝난 helper 에 이어서 시킨다 (기본 꺼짐)
 * 수명 관리 (docs/job-lifecycle-spec.md §4 §5, sweep.ts): OXY_JOBS_SWEEP_SEC (점검 간격, 기본 30), OXY_JOBS_IDLE_NOTICE (background 무출력 알림 분, 기본 10),
 *           OXY_SUBAGENT_IDLE_NOTICE (subagent 진행 없음 알림 분, 기본 15), OXY_SUBAGENT_MAX_MINUTES (subagent 총 시간 한도 분, 기본 60),
 *           OXY_JOBS_LOG_MAX_MB (작업 로그 상한, 기본 20). 시험 전용 밀리초 값: OXY_JOBS_SWEEP_MS · OXY_JOBS_IDLE_NOTICE_MS · OXY_SUBAGENT_IDLE_NOTICE_MS · OXY_SUBAGENT_MAX_MS
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { blocked, enabled, envInt, harnessHome } from "../_lib/common.ts";
import { resolveMuxTarget } from "../_lib/psmux.ts";
import { inspect } from "../oxy-bash-guard.ts";
import { clip } from "../oxy-context-budget.ts";
import { psmuxRunner } from "../oxy-monitor/pane.ts";
import { type Job, JobManager, bashJobScript, bashKiller, fmtDuration, isStopped } from "./manager.ts";
import { reclaimRuns } from "./reclaim.ts";
import { openLogPane, paneCommand, psmuxPaneRef, toPosix, writePaneScript, wtPaneArgs } from "./sidepane.ts";
import { createNotifier, createSweeper, fileIo, jobsWaitMs, noteLeftover, reclaimMessage, sweepConfig, sweepJobs } from "./sweep.ts";
import { RESUME_DESCRIPTION, RESUME_PARAM, type ResumePlan, highestJobNumber, planResume, resumeEnabled, sessionDirFor } from "./resume.ts";
import { type ControlResult, ControlInbox, StateWriter, pruneRuns, subRunFromEnv } from "./state.ts";
import { type AgentDef, type LevelTarget, loadAgents, runSubagent } from "./subagent.ts";
import { harnessRoot, INHERIT_ENV, sharedLlm } from "../oxy-llm.ts";

const ICON: Record<string, string> = { queued: "·", running: "⏳", done: "✓", failed: "✗", stopped: "■" };

function shellPath(agentDir: string): string {
  try {
    const s = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
    if (s.shellPath && existsSync(s.shellPath)) return s.shellPath;
  } catch { /* 기본값 사용 */ }
  return process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
}

/** 하네스에 반입된 psmux.exe (없으면 null). pane 안에서는 $TMUX 로 같은 서버를 찾는다 */
function psmuxExe(): string | null {
  const home = harnessHome();
  const p = home ? join(home, "bin", "psmux.exe") : "";
  return p && existsSync(p) ? p : null;
}

const ok = (text: string, details: Record<string, unknown> = {}) => ({ content: [{ type: "text" as const, text }], details });

/**
 * 세션이 바뀌어도 작업을 잇는다 (oxy-flow 세션 넘기기, docs/ui-unify-spec.md §2.5).
 * pi 는 세션을 바꿀 때 확장을 새로 불러 새 pi 객체를 준다. 예전 pi 로 알림을 보내면 "ctx is stale" 예외로 pi 가 죽었다 (2026-11-13 crashes.json).
 *   handoff: 넘기기 중이면 끝내는 쪽이 작업 관리자를 여기에 두고, 새로 불린 쪽이 받아 쓴다 (실행 중인 작업 · 번호가 이어진다)
 *   current: 지금 세션의 알림 함수. 예전 세션에서 시작한 작업이 끝나면 이것으로 알린다
 */
interface JobsShared { handoff?: JobManager; current?: { report: (j: Job) => void } }
const SHARED: JobsShared = ((globalThis as any)[Symbol.for("oxy.jobs.shared")] ??= {});
/** oxy-flow 가 세션 넘기기 직전에 두는 표시 (oxy-flow/index.ts ROLLOVER_KEY) */
const rollingOver = () => Boolean((globalThis as any)[Symbol.for("oxy.rollover")]);

export default async function (pi: ExtensionAPI) {
  if (!enabled("JOBS")) return;
  const agentDir = process.env.PI_CODING_AGENT_DIR || getAgentDir();
  // LLM 연결 · 작업 수준 (agent/llm.json, docs/tui-spec.md §11). 없으면 작업 수준 없이 부모 모델을 따른다
  let llmLib: any = null;
  let llm: any = null;
  try {
    llmLib = await import(pathToFileURL(join(harnessRoot(agentDir), "scripts", "llm-connections.mjs")).href);
    llm = llmLib.loadLlm(agentDir);
  } catch { /* 예전 배치 */ }
  const levels: Array<{ id: string; use?: string }> = llm?.levels ?? [];
  // subagent 로 실행되면 본 대화의 실행 폴더 아래에 상태를 쓴다 (docs/jobs-view-spec.md §3)
  const subRun = subRunFromEnv();
  const adopted = !subRun ? SHARED.handoff : undefined;
  SHARED.handoff = undefined;
  const mgr = adopted ?? new JobManager(join(agentDir, "jobs"), {
    maxBash: envInt("OXY_JOBS_MAX_CONCURRENT", 4),
    maxAgents: envInt("OXY_LLM_MAX_CONCURRENT", 2),
    logMaxBytes: envInt("OXY_JOBS_LOG_MAX_MB", 20) * 1024 * 1024,
    ...(subRun ? { runDir: subRun } : {}),
  });
  const depth = Number(process.env.OXY_SUBAGENT_DEPTH ?? 0);
  const allowSubagent = depth < envInt("OXY_SUBAGENT_MAX_DEPTH", 1);
  const outMax = envInt("OXY_TOOL_OUTPUT_MAX_CHARS", 12000);
  let uiCtx: any = null;
  let interactive = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  // ---------------------------------------------------------------- 화면 (패널·상태줄)
  const render = () => {
    if (!uiCtx?.hasUI) return;
    const now = Date.now();
    const shown = mgr.list().filter((j) => j.state === "queued" || j.state === "running" || (j.endedAt && now - j.endedAt < 120000)).slice(-6);
    const lines = shown.map((j) => {
      const dur = fmtDuration((j.endedAt ?? now) - (j.startedAt ?? j.createdAt));
      const last = (j.tail.filter((l) => l.trim()).at(-1) ?? "").replace(/\s+/g, " ").slice(0, 50);
      return `${ICON[j.state]} ${j.id} ${j.kind === "agent" ? "agent" : "bash "} ${j.label.slice(0, 40).padEnd(40)} ${dur.padStart(6)}  ${last}`;
    });
    // psmux 안에서는 하단 바와 모니터 pane 이 같은 역할을 해서 목록을 숨긴다 (docs/monitor-spec.md §2)
    uiCtx.ui.setWidget("oxy-jobs", lines.length && !barMode ? lines : undefined);
    const act = mgr.active();
    uiCtx.ui.setStatus("oxy-jobs", act.length
      ? (() => { const t = mgr.agentSlotTotals(); return `jobs ${act.length} · agents ${t.running}/${t.limit}${t.waiting ? ` (+${t.waiting} 대기)` : ""}`; })()
      : undefined);
    if (act.length && !timer) timer = setInterval(render, 1000);
    if (!act.length && timer) { clearInterval(timer); timer = null; }
  };
  const offs = [mgr.onChange(render)];

  // 하단 바(oxy-monitor)가 쓰는 요약과 변경 알림. psmux 안이면 입력창 위 작업 목록 대신 하단 바를 쓴다
  const barMode = Boolean(process.env.TMUX && process.env.TMUX_PANE && psmuxExe()) && enabled("MONITOR");
  (globalThis as any)[Symbol.for("oxy.jobs")] = {
    summary: () => {
      const now = Date.now();
      const list = mgr.list();
      return { active: list.filter((j) => j.state === "running" || j.state === "queued").length,
        recent: list.filter((j) => j.state !== "running" && j.state !== "queued" && j.endedAt && now - j.endedAt < 120000).length,
        // 하단 바의 × (docs/ui-unify-spec.md §2.2): 최근 2분 안에 끝난 것 가운데 실패
        failed: list.filter((j) => j.state === "failed" && j.endedAt && now - j.endedAt < 120000).length };
    },
    onChange: (fn: () => void) => mgr.onChange(fn),
    /** 이 실행의 폴더 (state.json · logs/ · oxy-monitor 의 live.json) */
    runDir: () => mgr.runDir,
    /** 작업 목록 (oxy-monitor 가 시작 · 끝을 실시간 활동으로 알린다) */
    jobs: () => mgr.list().map((j) => ({ id: j.id, state: j.state, label: j.label, exitCode: j.exitCode ?? null })),
  };
  const remember = (ctx: any) => { if (ctx?.hasUI) { uiCtx = ctx; interactive = true; } };
  const defaultAgents = envInt("OXY_LLM_MAX_CONCURRENT", 2);
  /** provider id(oxy-<연결 id>) → llm.json 의 연결 */
  const connectionOf = (provider?: string) => (provider?.startsWith("oxy-") ? llmLib?.findConnection(llm, provider.slice(4)) : undefined);
  const safeThinking = (): string | undefined => { try { return pi.getThinkingLevel?.() || undefined; } catch { return undefined; } };

  // ---------------------------------------------------------------- 모니터용 상태 파일 · 중지 요청 (대화형, 그리고 본 대화가 띄운 subagent)
  let writer: StateWriter | null = null;
  let inbox: ControlInbox | null = null;
  let lastControl: ControlResult | null = null;
  let stateCwd = process.cwd();
  offs.push(mgr.onChange(() => writer?.changed()));
  const startMonitorState = (ctx: any) => {
    if (writer || (!ctx?.hasUI && !subRun)) return;
    stateCwd = ctx.cwd ?? stateCwd;
    writer = new StateWriter(mgr.runDir, () => mgr.snapshot(stateCwd, lastControl));
    inbox = new ControlInbox(mgr.runDir, (req) => {
      const job = mgr.get(req.id);
      if (!job) return { ok: false, message: `unknown job id: ${req.id}` };
      if (!mgr.stop(job.id)) return { ok: false, message: `${job.id} is not running (${job.state}).` };
      uiCtx?.ui?.notify?.(`${job.id} 중지 (모니터)`, "warning");
      return { ok: true, message: `Stopped ${job.id}.` };
    }, (r) => { lastControl = r; writer?.changed(); });
  };

  // pi 가 스스로 죽는 경우(예외 · stdout 파이프 EPIPE 등)에도 session_shutdown 이 불리지 않는다: 이 실행의 작업을 exit 때 멈춘다 (background bash 의 MSYS 트리가 남지 않게).
  // 본 대화 pi 가 강제 종료되면 이 코드도 돌지 못한다: 그때는 다음 세션의 회수(reclaim.ts)가 맡는다
  const stopJobsOnExit = () => { mgr.sidePanes.closeAll(); mgr.stopAll(); writer?.close(); };
  process.once("exit", stopJobsOnExit);

  // ---------------------------------------------------------------- 완료 알림
  const summary = (j: Job, max = 4000) => {
    const dur = fmtDuration((j.endedAt ?? Date.now()) - (j.startedAt ?? j.createdAt));
    const why = j.stopNote ? `\n${j.stopNote}` : "";   // 시스템이 끝낸 이유는 이 완료 알림 한 건에 실린다
    if (j.kind === "agent") {
      // 이어서 한 Job 은 어느 helper 인지 처음 지시로 알린다 (번호만으로는 모델이 다른 helper 와 헷갈릴 수 있다)
      const first = j.resumes ? mgr.get(j.session?.id ?? "")?.task : undefined;
      const cont = j.resumes ? `\nContinues ${j.resumes}${first ? ` (first task: "${first.replace(/\s+/g, " ").slice(0, 80)}")` : ""}.` : "";
      return `[oxy-jobs] ${j.id} (${j.label}) ${j.state} in ${dur}, ${j.usage?.turns ?? 0} turns:${why}${cont}\n${clip(j.result ?? "", max, "See the job log for the full answer.")}${j.contextNote ? `\n${j.contextNote}` : ""}`;
    }
    const tail = j.tail.filter((l) => l.trim()).slice(-15).join("\n");
    return `[oxy-jobs] ${j.id} ${j.state} (exit ${j.exitCode ?? "-"}) after ${dur}: ${j.label}${why}\nlast output:\n${clip(tail, max, "Use background action=output for more.")}`;
  };
  const reportHere = (j: Job) => {
    if (j.reported || !interactive) return;   // 비대화형은 agent_before_settle 에서 모아서 알린다
    j.reported = true;
    try {
      pi.sendMessage({ customType: "oxy-jobs", content: summary(j), display: true }, { triggerTurn: true, deliverAs: "followUp" });
    } catch { j.reported = false; }           // 바뀐 세션의 pi 면 다음 세션이 알린다 (예외로 pi 가 죽지 않게)
  };
  // 주기 점검의 의심 알림(무출력 · 멈춤 · 진행 없음): 대답을 시키지 않고 다음 요청에 실려 간다. 비대화형은 agent_before_settle 에서 모아서 넘긴다.
  // 시간 한도로 끝낸 것은 여기서 알리지 않는다: 완료 알림이 이유와 함께 알린다 (sweep.ts)
  const notifier = createNotifier((m, how) => pi.sendMessage(m, how), () => interactive);
  const sweepCfg = sweepConfig();
  const sweeper = createSweeper(Boolean(subRun), sweepCfg.intervalMs, () => sweepJobs(mgr.list(), fileIo(mgr, { notify: notifier.notify }), sweepCfg, Date.now()));
  const self = { report: reportHere };
  // 예전 세션에서 시작한 작업도 지금 세션으로 알린다
  const report = (j: Job) => (SHARED.current && SHARED.current !== self ? SHARED.current.report(j) : reportHere(j));

  // ---------------------------------------------------------------- bash 작업
  async function runBash(job: Job, command: string, cwd: string) {
    const w = mgr.writer(job);
    const release = await mgr.bashSlots.acquire();
    try {
      if (job.state === "stopped") return;
      job.state = "running";
      job.startedAt = Date.now();
      w.line(`$ ${command}`);
      mgr.changed();
      const sh = shellPath(agentDir);
      const pidFile = job.logFile.replace(/\.log$/, ".pid");
      const proc = spawn(sh, ["-c", bashJobScript(command, pidFile)], { cwd, env: process.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      job.proc = proc;
      mgr.track(job, proc);
      job.kill = bashKiller(sh, proc, pidFile);
      proc.stdout.on("data", (d) => w.chunk(d.toString()));
      proc.stderr.on("data", (d) => w.chunk(d.toString()));
      const code: number = await new Promise((r) => { proc.on("close", (c) => r(c ?? 1)); proc.on("error", () => r(1)); });
      job.exitCode = code;
      if (!isStopped(job)) job.state = code === 0 ? "done" : "failed";
      // 끝났는데 그 MSYS 그룹에 남은 프로세스는 끝내지 않고 알리기만 한다 (D8: 서버를 일부러 띄운 경우가 있다)
      if (process.platform === "win32") {
        await noteLeftover(job, w, sh, pidFile);
      }
      w.line(`[exit ${code}]`);
    } finally {
      job.endedAt = Date.now();
      w.close();
      release();
      mgr.changed();
    }
  }

  async function guard(command: string, ctx: any): Promise<string | null> {
    if (!enabled("BASH_GUARD")) return null;
    for (const f of inspect(command, ctx.cwd)) {
      if (f.rule.level === "deny") return blocked(`guard/${f.rule.id}`, f.rule.hint);
      if (!ctx.hasUI) return blocked(`guard/${f.rule.id}`, `${f.rule.hint} (no confirmation UI in this mode)`);
      const yes = await ctx.ui.confirm(`[oxy-guard] ${f.rule.title} (백그라운드)`, `${f.segment}\n\n실행을 허용할까요?`);
      if (!yes) return blocked(`guard/${f.rule.id}`, f.rule.hint);
    }
    return null;
  }

  pi.registerTool({
    name: "background",
    label: "Background job",
    description:
      "Run a long shell command (build, full test suite, server, data load) in the background. " +
      "action=start returns a job id at once; you are notified with the result when it finishes, so do NOT poll or sleep — continue other work or end your turn. " +
      "action=status lists jobs, action=output shows the last lines of a job, action=stop kills it. Use the normal bash tool for quick commands.",
    parameters: Type.Object({
      action: Type.Union([Type.Literal("start"), Type.Literal("status"), Type.Literal("output"), Type.Literal("stop")]),
      command: Type.Optional(Type.String({ description: "Shell command for action=start (Git Bash syntax)" })),
      id: Type.Optional(Type.String({ description: "Job id for output/stop, e.g. job-3" })),
      lines: Type.Optional(Type.Number({ description: "Lines for action=output (default 40)" })),
    }),
    async execute(_id, params: any, _signal, _onUpdate, ctx) {
      remember(ctx);
      if (params.action === "start") {
        const command = String(params.command ?? "").trim();
        if (!command) throw new Error("command is required for action=start");
        const deny = await guard(command, ctx);
        if (deny) throw new Error(deny);
        const job = mgr.create("bash", command, true, { task: command });
        void runBash(job, command, ctx.cwd).then(() => report(job));
        return ok(`Started ${job.id}: ${command}\nYou will get a message when it finishes. Do not poll; continue with other work or end your turn.`, { id: job.id });
      }
      if (params.action === "status") {
        const jobs = mgr.list();
        if (!jobs.length) return ok("No jobs.");
        return ok(jobs.map((j) => `${j.id} ${j.kind} ${j.state}${j.exitCode != null ? ` exit=${j.exitCode}` : ""} ` +
          `${fmtDuration((j.endedAt ?? Date.now()) - (j.startedAt ?? j.createdAt))} ${j.label.slice(0, 80)}`).join("\n"));
      }
      const job = mgr.get(String(params.id ?? ""));
      if (!job) throw new Error(`unknown job id: ${params.id ?? "(none)"} — use action=status`);
      if (params.action === "output") {
        const n = Math.min(Math.max(Number(params.lines) || 40, 1), 200);
        const text = job.kind === "agent" && job.result ? job.result : job.tail.slice(-n).join("\n");
        return ok(clip(`${job.id} ${job.state}\n${text}`, outMax, "Ask for fewer lines."));
      }
      return ok(mgr.stop(job.id) ? `Stopped ${job.id}.` : `${job.id} is not running (${job.state}).`);
    },
  });

  // ---------------------------------------------------------------- subagent
  if (allowSubagent) {
    const agents = loadAgents(agentDir);
    const names = agents.map((a) => a.name);
    const list = agents.map((a) => `${a.name} (${a.description})`).join("; ");
    const find = (n: string): AgentDef => {
      const a = agents.find((x) => x.name === n);
      if (!a) throw new Error(`unknown agent "${n}". Available: ${names.join(", ") || "none"}`);
      return a;
    };
    const resumeOn = resumeEnabled();
    if (agents.length) {
      pi.registerTool({
        name: "subagent",
        label: "Subagent",
        description:
          `Delegate a self-contained task to a helper agent that has its own fresh context, so your context stays small. Agents: ${list}. ` +
          "The agent cannot see this conversation: write a complete task (goal, paths, what to return). " +
          "Use tasks=[...] for independent tasks in parallel. wait=false runs them in the background and notifies you when done." +
          (levels.length ? ` level sets the model and reasoning effort: ${levels.map((l) => `${l.id} = ${l.use ?? l.id}`).join("; ")}. Pick the lowest level that can do the task.` : "") +
          (resumeOn ? RESUME_DESCRIPTION : ""),
        parameters: Type.Object({
          agent: Type.Optional(Type.String({ description: `Agent name: ${names.join(" | ")}` })),
          task: Type.Optional(Type.String({ description: "Complete task description for a single agent" })),
          ...(levels.length ? { level: Type.Optional(Type.Union(levels.map((l) => Type.Literal(l.id)))) } : {}),
          tasks: Type.Optional(Type.Array(Type.Object({
            agent: Type.String(), task: Type.String(),
            ...(levels.length ? { level: Type.Optional(Type.Union(levels.map((l) => Type.Literal(l.id)))) } : {}),
          }), { description: "Independent tasks to run in parallel (max 8)" })),
          wait: Type.Optional(Type.Boolean({ description: "true (default): wait and return results. false: run in background" })),
          ...(resumeOn ? { resume: Type.Optional(Type.String({ description: RESUME_PARAM })) } : {}),
        }),
        async execute(_id, params: any, signal, onUpdate, ctx) {
          remember(ctx);
          // 이어서 시키기: 줄기의 가장 최근 Job 에서 이어서 한다. 판단과 Job 만들기 사이에 기다리는 곳이 없어 같은 줄기에 둘이 동시에 이어서 하지 않는다
          let plan: Extract<ResumePlan, { ok: true }> | undefined;
          if (resumeOn && params.resume !== undefined && params.resume !== "") {
            if (params.agent || params.level || params.tasks?.length) throw new Error("resume continues a finished helper with its own role and model: give only resume and task (no agent, level or tasks)");
            if (!String(params.task ?? "").trim()) throw new Error("task is required with resume");
            const p = planResume(mgr, String(params.resume), {
              cwd: ctx.cwd, role: (n) => loadAgents(agentDir).find((a) => a.name === n),   // 역할 파일은 지금 것을 다시 읽는다: 지워졌으면 이어서 하지 않고, 고쳤으면 고친 글로 조립한다
              connectionGone: (provider) => Boolean(llm && provider?.startsWith("oxy-") && !connectionOf(provider)),
            });
            if ("answer" in p) throw new Error(p.answer);
            plan = p;
          }
          const items: Array<{ agent: string; task: string; level?: string }> = plan ? [{ agent: plan.agent.name, task: String(params.task) }]
            : params.tasks?.length ? params.tasks
            : params.agent && params.task ? [{ agent: params.agent, task: params.task, level: params.level }] : [];
          if (!items.length) throw new Error("give agent+task, or tasks=[{agent, task}, ...]");
          if (items.length > 8) throw new Error("at most 8 tasks at once");
          const defs = plan ? [plan.agent] : items.map((t) => find(t.agent));
          // 대상: 도구의 level → agent 정의의 level → agent 정의의 provider/model/thinking → 부모의 지금 모델 · thinking
          // 수준이 기본 모델과 같으면 지금 대화의 모델을 따른다 (resolveLevelFor)
          const current = { provider: ctx.model?.provider, id: ctx.model?.id };
          const level = (id: string) => (llmLib?.resolveLevelFor ? llmLib.resolveLevelFor(llm, id, current) : llmLib?.resolveLevel(llm, id)) as LevelTarget | null;
          const targets = items.map((t, i) => {
            if (plan) return null;   // 이어서 하는 실행은 앞의 모델 그대로 (plan.target)
            const asked = t.level ?? (params.tasks?.length ? params.level : undefined);
            if (asked) {
              const r = level(asked);
              if (!r) throw new Error(`unknown level "${asked}". Levels: ${levels.map((l) => l.id).join(", ") || "none"}`);
              return r;
            }
            return defs[i].level ? level(defs[i].level) : null;
          });
          const wait = params.wait !== false;
          const parent = { provider: ctx.model?.provider, id: ctx.model?.id, thinking: safeThinking() };
          const jobs = items.map((t, i) => mgr.create("agent", `${defs[i].name}: ${t.task.replace(/\s+/g, " ").slice(0, 60)}`, !wait, {
            agent: defs[i].name, task: t.task,
            ...(plan ? { resumes: plan.from.id, session: { ...plan.session } } : {}),
            target: plan ? { ...plan.target } : targets[i] ? { level: targets[i]!.level, connection: targets[i]!.connection, provider: targets[i]!.provider, model: targets[i]!.id, thinking: targets[i]!.thinking }
              : { provider: defs[i].provider ?? parent.provider, model: defs[i].model ?? (defs[i].provider ? undefined : parent.id), thinking: defs[i].thinking ?? parent.thinking },
          }));
          // 이어서 시킬 수 있게 모든 helper 가 줄기의 처음 Job 번호로 세션을 남긴다 (실행 폴더 아래, 실행 폴더와 함께 지워진다)
          if (resumeOn && !plan) for (const j of jobs) j.session = { id: j.id, dir: sessionDirFor(mgr.runDir, j.id), cwd: ctx.cwd };
          const windowOf = (j: Job): number | undefined => {
            const conn = connectionOf(j.target?.provider);
            const w = conn?.models?.find((m: any) => m.id === j.target?.model)?.contextWindow ?? (ctx.model?.id === j.target?.model ? ctx.model?.contextWindow : undefined) ?? Number(process.env.OXY_CONTEXT_WINDOW);
            return Number.isFinite(w) && w > 0 ? w : undefined;
          };
          const keys = sharedLlm()?.keys ?? {};
          const baseEnv: Record<string, string> = Object.keys(keys).length ? { [INHERIT_ENV]: Buffer.from(JSON.stringify(keys)).toString("base64") } : {};
          const runs = jobs.map((j, i) => {
            const conn = connectionOf(j.target?.provider);
            // 자식은 자기 작업(백그라운드 셸)을 본 대화의 실행 폴더 아래 sub/<작업 id> 에 쓴다 (모니터의 Subagent 구역)
            const childEnv = { ...baseEnv, OXY_JOBS_PARENT: mgr.runDir, OXY_JOBS_PARENT_JOB: j.id };
            return runSubagent(mgr, j, defs[i], items[i].task, j.session?.cwd ?? ctx.cwd, {
              parent, target: targets[i], childEnv, shell: shellPath(agentDir), agentDir,
              ...(j.session ? { session: { id: j.session.id, dir: j.session.dir }, contextWindow: windowOf(j) } : {}),
              ...(plan ? { fixedTarget: plan.target } : {}),
              slots: mgr.slotsFor(conn?.id, conn ? (conn.maxConcurrent || llmLib.LLM_KINDS[conn.kind]?.maxConcurrent || defaultAgents) : defaultAgents),
              metricsBaseUrl: conn?.kind === "vllm" ? conn.baseUrl : undefined,
              signal: wait ? signal : undefined,
              onProgress: wait ? () => onUpdate?.(ok(jobs.map((x) => `${ICON[x.state]} ${x.id} ${x.label} ${x.tail.at(-1) ?? ""}`).join("\n"))) : undefined,
            }).then(() => { if (!wait) report(j); });
          });
          if (!wait) {
            return ok(`Started ${jobs.map((j) => `${j.id} (${j.label})`).join(", ")}.\nYou will get a message with each result. Do not poll; continue or end your turn.`,
              { ids: jobs.map((j) => j.id) });
          }
          await Promise.all(runs);
          const per = Math.floor(outMax / jobs.length);
          // details.usage: 자식 pi 의 사용량 (모델에는 보이지 않는다. 비대화형에서는 상태 파일이 없어 평가 도구가 여기서 읽는다)
          return ok(jobs.map((j) => summary(j, per)).join("\n\n---\n\n"), { ids: jobs.map((j) => j.id), usage: jobs.map((j) => j.usage ?? null),
            timing: jobs.map((j) => ({ start: j.startedAt ?? null, end: j.endedAt ?? null })) });
        },
      });
    }
  }

  // ---------------------------------------------------------------- 비대화형: 끝나기 전에 남은 작업을 기다려 결과를 넘긴다
  pi.on("agent_before_settle", async (event: any, ctx: any) => {
    if (ctx?.hasUI) return undefined;
    const pending = mgr.active().filter((j) => j.notify);
    if (pending.length) await mgr.waitAll(pending, jobsWaitMs());
    const done = mgr.unreported();
    const stalled = notifier.drain((id) => mgr.get(id));
    if (!done.length && !stalled.length) return undefined;
    for (const j of done) j.reported = true;
    return {
      entries: [...event.entries, { type: "custom_message", customType: "oxy-jobs", content: [...stalled, ...done.map((j) => summary(j))].join("\n\n"), display: true }],
      continue: true,
    };
  });

  // ---------------------------------------------------------------- /jobs
  pi.registerCommand("jobs", {
    description: "백그라운드 작업·subagent 목록, 로그 보기, 중지",
    handler: async (_args: string, ctx: any) => {
      remember(ctx);
      const jobs = mgr.list().reverse();
      if (!jobs.length) { ctx.ui.notify("작업이 없습니다", "info"); return; }
      const pick = await ctx.ui.select("작업", jobs.map((j) => `${ICON[j.state]} ${j.id}  ${j.kind}  ${j.label.slice(0, 50)}`));
      const job = jobs.find((j) => pick?.includes(` ${j.id} `));
      if (!job) return;
      // psmux 안($TMUX)이면 같은 세션에 pane 을 나누고, 아니면 Windows Terminal 창을 나눈다
      const psmux = process.env.TMUX ? psmuxExe() : null;
      const actions = ["로그 보기",
        ...(psmux ? ["옆 pane 에 로그 열기 (psmux)"] : process.env.WT_SESSION ? ["옆 창에 로그 열기 (Windows Terminal)"] : []),
        ...(job.state === "running" || job.state === "queued" ? ["중지"] : []), "닫기"];
      const act = await ctx.ui.select(`${job.id} · ${job.state}`, actions);
      const posix = toPosix(job.logFile);
      const running = job.state === "running" || job.state === "queued";
      // 실행 중인 작업의 pane 은 작업과 함께 닫힌다 (sidepane.ts). 이미 끝난 작업의 로그는 닫을 때가 없어 예전처럼 tail 만 붙인다
      const paneCmd = () => (running ? paneCommand(toPosix(writePaneScript(job))) : `tail -n 100 -f '${posix}'`);
      if (act === "로그 보기") {
        const text = existsSync(job.logFile) ? readFileSync(job.logFile, "utf8").split(/\r?\n/).slice(-300).join("\n") : job.tail.join("\n");
        await ctx.ui.editor(`${job.id} 로그 (마지막 300줄 · 편집 내용은 저장되지 않음)`, text);
      } else if (act?.startsWith("옆 pane") && psmux) {
        // pane 셸(Git Bash)이 명령을 해석한다. -d: 포커스는 pi 에 둔다
        // 서버 · 세션을 못 박는다 (_lib/psmux.ts: $TMUX 의 서버에 닿지 못하면 psmux 가 기본 서버의 다른 세션에 연다)
        const pin = resolveMuxTarget(psmux);
        if (!pin) { ctx.ui.notify("psmux 세션을 찾지 못했습니다. 잠시 뒤 다시 열어 보세요.", "warning"); return; }
        const run = psmuxRunner(psmux, [], pin);
        const id = openLogPane(run, process.env.TMUX_PANE ?? "", paneCmd());
        if (!id) { ctx.ui.notify("옆 pane 을 열지 못했습니다.", "warning"); return; }
        if (running) mgr.sidePanes.add(job, psmuxPaneRef(run, id));
      } else if (act?.startsWith("옆 창")) {
        const sh = shellPath(agentDir);
        spawn("wt.exe", running ? wtPaneArgs(job.id, sh, toPosix(writePaneScript(job))) : ["-w", "0", "split-pane", "--title", job.id, sh, "-c", `tail -n 100 -f '${posix}'`],
          { detached: true, stdio: "ignore", windowsHide: true }).unref();
        if (running) mgr.sidePanes.add(job, {});   // 핸들이 없다: 작업이 끝나면 끝남 표식을 보고 pane 의 스크립트가 안내를 보인 뒤 스스로 끝난다
      } else if (act === "중지") {
        mgr.stop(job.id);
        ctx.ui.notify(`${job.id} 중지`, "warning");
      }
    },
  });

  pi.on("session_start", async (_e: any, ctx: any) => {
    remember(ctx);
    // 다시 연 대화(-c · /resume)에 남은 예전 job-N 을 이 pi 의 새 작업이 다시 쓰면 모델이 엉뚱한 helper 에 이어서 시키므로, 그 번호 다음부터 센다 (예전 번호는 "모르는 번호")
    if (!subRun && resumeEnabled()) { try { mgr.skipTo(highestJobNumber(ctx.sessionManager?.getEntries?.() ?? [])); } catch { /* 기록을 읽지 못하면 1번부터 */ } }
    if (!subRun) SHARED.current = self;
    // 넘겨받은 작업 가운데 세션이 바뀌는 사이에 끝나 아직 알리지 못한 것을 알린다
    if (adopted) for (const j of mgr.list()) if (j.notify && j.endedAt && !j.reported) reportHere(j);
    // 비정상 종료한 pi 가 남긴 프로세스를 먼저 끝내고, 회수를 마친 폴더만 정리한다 (docs/job-lifecycle-spec.md §3.2)
    if (!subRun) {
      try {
        const r = reclaimRuns(mgr.jobsDir, { shell: shellPath(agentDir), except: [mgr.runDir] });
        if (r.killed) {
          mgr.reclaim.note(`이전 세션이 남긴 작업 ${r.killed}개를 정리했습니다`);
          // 모델에만 알린다 (화면에 줄을 더하지 않고, 대답을 시키지 않는다: 다음 턴에 맥락으로 들어간다)
          try { const n = reclaimMessage(r.killed); pi.sendMessage(n.message, n.how); } catch { /* 알리지 못해도 회수는 끝났다 */ }
        }
        pruneRuns(mgr.jobsDir, 20, [mgr.runDir, ...r.pending]);
        mgr.pruneLogs();
      } catch { /* 회수 · 정리 실패는 무시: 지우지 않고 다음 세션이 다시 본다 */ }
    }
    startMonitorState(ctx);
    sweeper.start();
    render();
  });
  pi.on("turn_start", async (_e: any, ctx: any) => { remember(ctx); startMonitorState(ctx); });
  pi.on("session_shutdown", async (e: any) => {
    if (SHARED.current === self) SHARED.current = undefined;
    // 세션 넘기기(새 세션)면 작업을 멈추지 않고 새 세션에 넘긴다. 끝내기 · /new 등은 전처럼 멈춘다
    if (!subRun && e?.reason === "new" && rollingOver()) {
      SHARED.handoff = mgr;
      for (const off of offs) off();
      uiCtx = null;
    } else { mgr.sidePanes.closeAll(); mgr.stopAll(); mgr.reclaim.close(); }
    if (timer) clearInterval(timer);
    sweeper.stop();
    process.off("exit", stopJobsOnExit);
    inbox?.close(); inbox = null;
    writer?.close(); writer = null;
  });
}
