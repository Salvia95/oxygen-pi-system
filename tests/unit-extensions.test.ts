// oxy extension 순수 로직 단위 테스트 (외부 의존성 없음)
//   node --experimental-strip-types --test tests/unit-extensions.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { inspect, muxPayloads, splitSegments } from "../agent/extensions/oxy-bash-guard.ts";
import { clip } from "../agent/extensions/oxy-context-budget.ts";
import { docsLine, docsPointer } from "../agent/extensions/oxy-prompt-trim.ts";
import { pathKey } from "../agent/extensions/_lib/common.ts";
import { existsSync as existsSyncTop } from "node:fs";
import { join } from "node:path";
import * as nfs from "node:fs";
import { tmpdir as osTmpdir } from "node:os";
import { pathToFileURL as toFileUrl } from "node:url";
import {
  CLI, ROLE_SECTIONS, SKILLS_ENV, applyFacts, cliEnvFor, cliSection, composeLogLines, composeRolePrompt, filterSkills, sectionOf, systemMdActive, toolsSection,
} from "../agent/extensions/_lib/system-prompt.ts";
import { childArgs, loadAgents, readSystemMd, type AgentDef } from "../agent/extensions/oxy-jobs/subagent.ts";
import { customPromptLines } from "./upgrade-check/pi-contract.mjs";

const ids = (cmd: string) => inspect(cmd, process.cwd()).map((f) => `${f.rule.level}:${f.rule.id}`);

test("splitSegments: 체인/따옴표/서브셸", () => {
  assert.deepEqual(splitSegments(`echo "a; b" && rm -rf / ; ls | wc -l`), [`echo "a; b"`, "rm -rf /", "ls", "wc -l"]);
  assert.deepEqual(splitSegments("FOO=1 sudo git push origin main"), ["git push origin main"]);
  assert.deepEqual(splitSegments("echo $(rm -rf ~)"), ["echo", "rm -rf ~"]);
  assert.deepEqual(splitSegments("find . -name x | xargs -0 rm -rf"), ["find . -name x", "rm -rf"]);
  assert.deepEqual(splitSegments("/usr/bin/git.exe push"), ["git push"]);
});

test("deny: 파괴적 명령", () => {
  for (const c of ["rm -rf /", "rm -rf ~", "rm -fr /c/", "rm -rf C:\\", "rm -rf .", "rm -rf *", "cd x && rm -r -f /", "dd if=/dev/zero of=/dev/sda", "shutdown -s"]) {
    assert.ok(ids(c).some((i) => i.startsWith("deny:")), c);
  }
});

test("deny: 비밀 저장소 접근", () => {
  for (const c of [
    "cat agent/secrets.json", "node installer/secrets.mjs get db/app --agent agent",
    "\"$OXY_NODE\" installer/connections.mjs usql-config /tmp/x.yaml", "type %USERPROFILE%\\x\\mcp-auth.json",
  ]) {
    assert.ok(ids(c).includes("deny:secret-access"), c);
  }
  assert.deepEqual(ids("usql appdb -w -c 'select 1'"), []);
});

test("deny: 폐쇄망 패키지 설치", () => {
  for (const c of ["npm install", "npm i lodash", "pnpm add x", "pip install requests", "python -m pip install x", "uv add httpx", "go get x", "cd app && yarn add y"]) {
    assert.deepEqual(ids(c), ["deny:offline-install"], c);
  }
});

test("ask: 재귀 삭제 / git / glab / sql 변경", () => {
  assert.deepEqual(ids("rm -rf build"), ["ask:rm-recursive"]);
  assert.deepEqual(ids("git push origin main"), ["ask:git-history"]);
  assert.deepEqual(ids("git reset --hard HEAD~1"), ["ask:git-history"]);
  assert.deepEqual(ids("glab mr merge 12"), ["ask:glab-write"]);
  assert.deepEqual(ids("glab api projects/1 -X DELETE"), ["ask:glab-write"]);
  // glab api 는 -F/-f(필드)를 주면 -X 없이도 POST 가 된다
  assert.deepEqual(ids("glab api projects/1/issues -F title=x"), ["ask:glab-write"]);
  assert.deepEqual(ids("glab api projects/1/issues --raw-field title=x"), ["ask:glab-write"]);
  assert.deepEqual(ids("glab api --method=PUT projects/1"), ["ask:glab-write"]);
  assert.deepEqual(ids(`sql -S u/p@db <<'EOF'\nupdate emp set sal = 1;\ncommit;\nEOF`), ["ask:sql-write"]);
  assert.deepEqual(ids(`echo "delete from t;" | sql -S u/p@db`), ["ask:sql-write"]);
  // usql
  assert.deepEqual(ids(`usql appdb -w -c "update users set name = 'x' where id = 1"`), ["ask:sql-write"]);
  assert.deepEqual(ids(`usql appdb -w -c "drop table users"`), ["ask:sql-write"]);
  // gh
  assert.deepEqual(ids("gh pr merge 12 --squash"), ["ask:gh-write"]);
  assert.deepEqual(ids("gh pr create --title x --body-file pr.md"), ["ask:gh-write"]);
  assert.deepEqual(ids("gh api repos/o/r/issues -f title=x"), ["ask:gh-write"]);
  assert.deepEqual(ids("gh api -X DELETE repos/o/r"), ["ask:gh-write"]);
  assert.deepEqual(ids("gh workflow run deploy.yml"), ["ask:gh-write"]);
});

test("허용: 일반 개발 명령", () => {
  for (const c of [
    "ls -la", "rm file.txt", "rm -f a.log", "git status", "git push --help | head", "git commit -m 'update x set'",
    "glab mr list", "glab mr view 3", "glab api projects/1/merge_requests --paginate", "glab mr list -F json", "npm test", "npm run build", "pip list", "fd -e ts | xargs rg foo",
    `sql -S u/p@db <<'EOF'\nselect * from emp where name like 'update%';\nEOF`,
    "echo 'npm install'", "rg 'rm -rf /' src",
    `usql appdb -w -q --csv -c "select * from users where note like 'update%' limit 50"`, "usql appdb -c '\\d users'",
    "gh pr list --json number,title", "gh pr view 3 --comments", "gh run view 99 --log-failed", "gh api repos/o/r/pulls --jq '.[].title'",
    "obscura fetch http://intranet/ --dump text",
  ]) {
    assert.deepEqual(ids(c), [], c);
  }
});

test("pathKey: Git Bash 경로 / 상대경로 / 대소문자", { skip: process.platform !== "win32" }, () => {
  const cwd = "C:\\Work\\Proj";
  assert.equal(pathKey("/c/Work/Proj/a.ts", cwd), pathKey("a.ts", cwd));
  assert.equal(pathKey("C:/WORK/proj/A.ts", cwd), pathKey("@a.ts", cwd));
  assert.equal(pathKey("./src/../a.ts", cwd), "c:\\work\\proj\\a.ts");
});

test("harnessHome: Git Bash 경로(OXY_HOME=/c/…)도 Node 경로로 (MSYS_NO_PATHCONV=1 이면 변환되지 않음)", { skip: process.platform !== "win32" }, async () => {
  const { harnessHome } = await import("../agent/extensions/_lib/common.ts");
  const prev = process.env.OXY_HOME;
  try {
    process.env.OXY_HOME = "/c/Users/me/oxygen-pi";
    assert.equal(harnessHome(), "C:/Users/me/oxygen-pi");
    process.env.OXY_HOME = "/cygdrive/d/x";
    assert.equal(harnessHome(), "D:/x");
    process.env.OXY_HOME = "C:/Users/me/oxygen-pi";
    assert.equal(harnessHome(), "C:/Users/me/oxygen-pi");
    delete process.env.OXY_HOME;
    assert.equal(harnessHome("fb"), "fb");
  } finally { if (prev === undefined) delete process.env.OXY_HOME; else process.env.OXY_HOME = prev; }
});

test("clip: 앞/뒤 보존 + 안내", () => {
  const s = "H".repeat(100) + "M".repeat(1000) + "T".repeat(100);
  const out = clip(s, 200, "narrow it");
  assert.ok(out.startsWith("H".repeat(100)) && out.endsWith("T".repeat(80)));
  assert.match(out, /1000 characters omitted.*narrow it/);
  assert.equal(clip("short", 200, "x"), "short");
});

test("prompt-trim: pi 문서 안내를 한 문단으로 (경로는 pi 프롬프트에서 읽음)", () => {
  const base = [
    "<docs>",
    "Pi documentation (read only when the user asks about the harness itself):",
    String.raw`- Main documentation: C:\oxy\vendor\pi\README.md`,
    String.raw`- Additional docs: C:\oxy\vendor\pi\docs`,
    String.raw`- Examples: C:\oxy\vendor\pi\examples (extensions, custom tools, SDK)`,
    "- Before implementing harness changes, read the relevant docs and examples in full.",
    "</docs>",
  ].join("\n");
  const out = docsPointer(base)!;
  assert.ok(out.includes("C:/oxy/vendor/pi/docs/<topic>.md"), out);
  assert.ok(out.includes("examples: C:/oxy/vendor/pi/examples."), out);
  assert.ok(out.includes("prompt-templates"), out);
  assert.ok(!out.includes("\\") && !out.includes("in full") && out.length < 500, out);
  // 문서 위치를 찾지 못하면(사용자 지정 프롬프트 등) 손대지 않는다
  assert.equal(docsPointer("You are a custom agent."), undefined);
});

test("skill 자동 활성화: 설치된 구성요소의 skill 만", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, cpSync, readdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { syncSkills, CATALOG } = await import("../installer/components.mjs");
  const root = mkdtempSync(join(tmpdir(), "oxy-skill-"));
  cpSync("agent/skill-library", join(root, "agent", "skill-library"), { recursive: true });
  const touch = (rel: string) => { mkdirSync(join(root, rel, ".."), { recursive: true }); writeFileSync(join(root, rel), ""); };
  // 필수만 반입한 번들
  for (const n of ["node", "pi", "fd", "rg", "jq"]) touch((CATALOG as any)[n].check);
  assert.deepEqual(syncSkills(root, join(root, "agent")), ["find-code", "json-querying"]);
  // usql + agent-browser 추가, 브라우저는 사용 안 함
  for (const n of ["usql", "agent-browser"]) touch((CATALOG as any)[n].check);
  mkdirSync(join(root, "agent", "skills", "my-custom"), { recursive: true });
  assert.deepEqual(syncSkills(root, join(root, "agent"), { browser: "none" }), ["find-code", "json-querying", "sql-querying"]);
  assert.ok(readdirSync(join(root, "agent", "skills")).includes("my-custom"), "사용자 skill 은 유지");
});

test("skill 끄기 (OXY_SKILLS_OFF): 끈 skill 은 지우고, 구성요소를 나중에 설치해도 꺼진 채 남는다 · CLI --off", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, cpSync, existsSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { execFileSync } = await import("node:child_process");
  const { syncSkills, parseSkillsOff, CATALOG } = await import("../installer/components.mjs");
  const root = mkdtempSync(join(tmpdir(), "oxy-skill-off-"));
  try {
    cpSync("agent/skill-library", join(root, "agent", "skill-library"), { recursive: true });
    const touch = (rel: string) => { mkdirSync(join(root, rel, ".."), { recursive: true }); writeFileSync(join(root, rel), ""); };
    for (const n of ["node", "pi", "fd", "rg", "jq", "just"]) touch((CATALOG as any)[n].check);
    const agent = join(root, "agent");
    assert.deepEqual(parseSkillsOff(" json-querying, ,psmux-x "), ["json-querying", "psmux-x"]);
    assert.deepEqual(syncSkills(root, agent), ["find-code", "json-querying", "project-task-running"]);
    // 켜져 있던 것을 끄면 agent/skills 에서 지운다
    assert.deepEqual(syncSkills(root, agent, { off: "json-querying,terminal-session-control" }), ["find-code", "project-task-running"]);
    assert.ok(!existsSync(join(agent, "skills", "json-querying")));
    // 끈 skill 의 구성요소(psmux)를 나중에 설치해도 꺼진 채
    touch((CATALOG as any).psmux.check);
    assert.deepEqual(syncSkills(root, agent, { off: ["json-querying", "terminal-session-control"] }), ["find-code", "project-task-running"]);
    // configure.sh 가 쓰는 CLI 경로도 --off 를 따른다
    const out = execFileSync(process.execPath, ["installer/components.mjs", "sync-skills", "--root", root, "--agent", agent, "--browser", "", "--off", "project-task-running"], { encoding: "utf8" });
    assert.equal(out.trim(), "find-code json-querying terminal-session-control");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("oxy-jobs: Semaphore 동시 실행 제한 · vLLM metrics 해석", async () => {
  const { Semaphore, parseVllmMetrics, fmtDuration } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const s = new Semaphore(2);
  const order: string[] = [];
  const work = async (n: string, ms: number) => { const rel = await s.acquire(); order.push(`+${n}`); await new Promise((r) => setTimeout(r, ms)); order.push(`-${n}`); rel(); };
  await Promise.all([work("a", 30), work("b", 30), work("c", 5)]);
  assert.deepEqual(order.slice(0, 2).sort(), ["+a", "+b"]);          // c 는 앞의 둘 중 하나가 끝난 뒤에 시작
  assert.ok(order.indexOf("+c") > Math.min(order.indexOf("-a"), order.indexOf("-b")));
  assert.equal(s.running, 0);
  const m = parseVllmMetrics('# HELP\nvllm:num_requests_waiting{model_name="a"} 2\nvllm:num_requests_waiting{model_name="b"} 1\nvllm:num_requests_running{model_name="a"} 4\nvllm:gpu_cache_usage_perc{model_name="a"} 0.93\n');
  assert.deepEqual(m, { waiting: 3, running: 4, kvCache: 0.93 });
  assert.deepEqual(parseVllmMetrics("other_metric 1\n"), { waiting: 0, running: 0, kvCache: null });
  assert.equal(fmtDuration(72000), "1m12s");
});

test("oxy-jobs 상태 파일: 실행 폴더 · 스냅샷 · 묶어 쓰기 · 종료 표시 (monitor-spec §3)", async () => {
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const { StateWriter, readState, findRun, parseRunDirName } = await import("../agent/extensions/oxy-jobs/state.ts");
  const { mkdtempSync, existsSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, basename } = await import("node:path");
  const jobsDir = mkdtempSync(join(tmpdir(), "oxy-jobs-"));
  try {
    const mgr = new JobManager(jobsDir, { maxBash: 4, maxAgents: 2 });
    assert.deepEqual(parseRunDirName(basename(mgr.runDir)), { pid: process.pid, startedAt: mgr.startedAt });
    const job = mgr.create("bash", "npm test", true, { task: "npm test --all" });
    const w = mgr.writer(job);
    w.line("$ npm test");
    w.chunk("ok 1\nok 2\n\n");
    w.close();
    assert.equal(job.logFile, join(mgr.runDir, "logs", "job-1.log"));
    const agent = mgr.create("agent", "scout: look", false, { agent: "scout", task: "look at x" });
    agent.result = "y".repeat(2500);

    let writes = 0;
    const sw = new StateWriter(mgr.runDir, () => { writes++; return mgr.snapshot("C:\\work\\p", null); }, { minGapMs: 80, heartbeatMs: 0 });
    assert.equal(writes, 1);                                       // 만들 때 바로 한 번
    const s = readState(mgr.runDir)!;
    assert.equal(s.version, 1);
    assert.equal(s.pid, process.pid);
    assert.equal(s.closed, false);
    assert.equal(s.cwd, "C:/work/p");
    assert.deepEqual(s.slots.agents, { running: 0, limit: 2, waiting: 0 });
    const [j1, j2] = s.jobs;
    assert.equal(j1.log, "logs/job-1.log");
    assert.equal(j1.last, "ok 2");                                  // 빈 줄은 건너뛴다
    assert.equal(j1.task, "npm test --all");
    assert.equal(j1.agent, undefined);
    assert.equal(j2.agent, "scout");
    assert.ok(j2.result!.length < 2100 && j2.result!.endsWith(" …")); // 답변 앞부분만
    const logText = async () => {                                  // 로그는 스트림으로 비동기 기록된다
      const t0 = Date.now();
      while (Date.now() - t0 < 3000) {
        try { const t = readFileSync(join(mgr.runDir, j1.log), "utf8"); if (t.includes("ok 2")) return t; } catch { /* 아직 */ }
        await new Promise((r) => setTimeout(r, 20));
      }
      return "";
    };
    assert.ok((await logText()).includes("$ npm test"));

    for (let i = 0; i < 10; i++) sw.changed();                     // 여러 번 바뀌어도 한 번으로 묶는다
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(writes, 2);
    sw.close();
    assert.equal(readState(mgr.runDir)!.closed, true);
    sw.changed(); sw.flush();                                      // 닫은 뒤에는 쓰지 않는다
    assert.equal(readState(mgr.runDir)!.closed, true);
    assert.equal(findRun(jobsDir, process.pid), mgr.runDir);
    assert.equal(findRun(jobsDir, process.pid + 1), null);
    assert.ok(!existsSync(join(mgr.runDir, "state.json.tmp")));
  } finally { rmSync(jobsDir, { recursive: true, force: true }); }
});

// heartbeat 는 마지막으로 쓴 때부터 센다: 고정 주기면 변경 직후 바로 덧쓰거나, 모니터 쪽 검사(rpc-jobs liveHeartbeat)가 주기 위상에 따라 실패한다
test("oxy-jobs 상태 파일: heartbeat 는 마지막으로 쓴 뒤 heartbeatMs 동안 조용할 때 쓴다", async () => {
  const { StateWriter } = await import("../agent/extensions/oxy-jobs/state.ts");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "oxy-beat-"));
  const at: number[] = [];
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  try {
    const sw = new StateWriter(dir, () => { at.push(Date.now()); return { n: at.length }; }, { minGapMs: 0, heartbeatMs: 400 });
    await sleep(250);
    sw.changed();                                                   // 만든 뒤 0.25초에 변경 → 바로 쓴다
    await sleep(30);
    assert.equal(at.length, 2);
    await sleep(250);                                               // 만든 때부터 0.53초: 고정 주기였다면 0.4초에 이미 썼다
    assert.equal(at.length, 2, `변경을 쓴 뒤 0.4초가 안 됐는데 heartbeat 가 썼다 (간격 ${at[2] - at[1]}ms)`);
    await sleep(300);                                               // 변경을 쓴 뒤 0.4초가 지났다
    assert.equal(at.length, 3);
    assert.ok(at[2] - at[1] >= 380, `heartbeat 간격 ${at[2] - at[1]}ms`);
    await sleep(450);                                               // 조용하면 계속 heartbeatMs 마다
    assert.equal(at.length, 4);
    const n = at.length;
    sw.close();
    await sleep(500);
    assert.equal(at.length, n + 1);                                 // close 의 마지막 한 번 뒤로는 쓰지 않는다
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("oxy-jobs 중지: Git Bash 작업의 손자 프로세스까지 끝나고 출력이 닫힌다", { skip: process.platform !== "win32" || !existsSyncTop("C:/Program Files/Git/bin/bash.exe") }, async () => {
  const { bashJobScript, bashKiller } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const { spawn } = await import("node:child_process");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "oxy-kill-"));
  const sh = "C:/Program Files/Git/bin/bash.exe";
  const pidFile = join(dir, "job.pid");
  try {
    // taskkill /T 만으로는 sleep 이 남아 30초 뒤에야 close 가 왔다 (MSYS fork/exec 로 Windows 부모가 끊김)
    const proc = spawn(sh, ["-c", bashJobScript("echo started; sleep 30 & sleep 31; echo never", pidFile)], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    proc.stdout.on("data", (d) => { out += d; });
    const closed = new Promise<number>((ok) => proc.on("close", () => ok(Date.now())));
    const t0 = Date.now();
    while (!out.includes("started") && Date.now() - t0 < 10000) await new Promise((r) => setTimeout(r, 50));
    const killedAt = Date.now();
    bashKiller(sh, proc, pidFile)();
    const at = await Promise.race([closed, new Promise<number>((ok) => setTimeout(() => ok(-1), 10000))]);
    assert.ok(at > 0 && at - killedAt < 5000, `close 가 늦음: ${at < 0 ? "10초 넘게 안 옴" : `${at - killedAt}ms`}`);
    assert.ok(!out.includes("never"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("oxy-jobs subagent: 자식 pi 가 부모의 provider · 모델 · thinking 을 따른다 (agent 정의 값 우선)", async () => {
  const { childArgs } = await import("../agent/extensions/oxy-jobs/subagent.ts");
  const base = { name: "scout", description: "", tools: ["read", "grep"], prompt: "" };
  const parent = { provider: "anthropic", id: "claude-haiku-5-5", thinking: "low" };
  const a = childArgs("cli.js", base, "find x", parent, "p.md");
  assert.deepEqual(a, ["cli.js", "--mode", "json", "-p", "--no-session", "--provider", "anthropic", "--model", "claude-haiku-5-5",
    "--thinking", "low", "--tools", "read,grep", "--append-system-prompt", "p.md", "Task: find x"]);
  // id 에 / 가 들어간 모델도 provider 와 나눠 넘긴다
  const q = childArgs("cli.js", base, "t", { provider: "oxy-vllm", id: "qwen/qwen3.8-27b", thinking: "off" });
  assert.deepEqual(q.slice(5, 11), ["--provider", "oxy-vllm", "--model", "qwen/qwen3.8-27b", "--thinking", "off"]);
  // agent 정의의 값이 우선: model 만 → 부모 provider 의 그 모델 / provider 만 다르면 → 그 provider 의 기본 모델 / thinking
  assert.deepEqual(childArgs("cli.js", { ...base, model: "qwen3.6-coder-30b" }, "t", { provider: "oxy-vllm", id: "qwen3.8-27b" }).slice(5, 9),
    ["--provider", "oxy-vllm", "--model", "qwen3.6-coder-30b"]);
  const other = childArgs("cli.js", { ...base, provider: "oxy-vllm", thinking: "off" }, "t", parent);
  assert.equal(other.includes("--model"), false);
  assert.deepEqual(other.slice(5, 7), ["--thinking", "off"]);
  // 부모 모델을 모르면 settings 기본값 (인자 없음)
  assert.deepEqual(childArgs("cli.js", { ...base, tools: [] }, "t", {}), ["cli.js", "--mode", "json", "-p", "--no-session", "Task: t"]);
});

test("oxy-jobs subagent: 작업 수준이 agent 정의 · 부모보다 우선", async () => {
  const { argsFor } = await import("../agent/extensions/oxy-jobs/subagent.ts");
  const agent = { name: "scout", description: "", tools: [], prompt: "", provider: "oxy-vllm", model: "qwen3.6-coder-30b", thinking: "off" };
  const target = { level: "deep", connection: "claude", provider: "oxy-claude", id: "claude-haiku-5-5", thinking: "high" };
  assert.deepEqual(argsFor("cli.js", agent, "t", { target, parent: { provider: "oxy-x", id: "y" } }).slice(5, 11),
    ["--provider", "oxy-claude", "--model", "claude-haiku-5-5", "--thinking", "high"]);
  assert.deepEqual(argsFor("cli.js", agent, "t", { target: null, parent: { provider: "oxy-x", id: "y", thinking: "low" } }).slice(5, 11),
    ["--provider", "oxy-vllm", "--model", "qwen3.6-coder-30b", "--thinking", "off"]);
});

test("oxy-monitor pane: 오른쪽 30% 열 · 호출 순서대로 위→아래 · 같은 높이 · 켜고 끄기 · 스스로 끝나도 다시 맞춤 (monitor-spec §1)",
  { skip: !existsSyncTop(join(import.meta.dirname, "..", "bin", "psmux.exe")) }, async () => {
  const { PaneManager, psmuxRunner, monitorCommand } = await import("../agent/extensions/oxy-monitor/pane.ts");
  const run = psmuxRunner(join(import.meta.dirname, "..", "bin", "psmux.exe"), ["-L", `oxytest-${process.pid}`]);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  try {
    run(["new-session", "-d", "-s", "t", "-x", "120", "-y", "30", "sleep 120"]);
    await sleep(1500);
    const pi = run(["list-panes", "-t", "t", "-F", "#{pane_id}"]).stdout.trim();
    const mgr = new PaneManager(run, pi);
    const geo = () => Object.fromEntries(run(["list-panes", "-t", pi, "-F", "#{pane_id} #{pane_left} #{pane_top} #{pane_width} #{pane_height}"]).stdout
      .trim().split(/\r?\n/).map((l) => { const [id, x, y, w, h] = l.split(" "); return [id, { x: +x, y: +y, w: +w, h: +h }]; }));
    const j = mgr.open("jobs", "sleep 120");
    await sleep(300);
    let g = geo();
    assert.ok(g[j].x > 0 && g[j].w >= 33 && g[j].w <= 38, `오른쪽 30% 열: ${JSON.stringify(g)}`);
    assert.equal(g[pi].x, 0);
    const f = mgr.open("flow", "sleep 120");
    await sleep(300);
    g = geo();
    assert.ok(g[j].y < g[f].y && g[j].x === g[f].x, `호출 순서대로 위→아래: ${JSON.stringify(g)}`);
    assert.ok(Math.abs(g[j].h - g[f].h) <= 1, `같은 높이: ${g[j].h} / ${g[f].h}`);
    assert.equal(mgr.open("jobs", "sleep 120"), j);                         // 종류마다 하나
    assert.deepEqual(mgr.list().map((p) => p.kind), ["jobs", "flow"]);
    assert.equal(mgr.toggle("jobs", "sleep 120"), "closed");                // 다시 누르면 닫힌다
    await sleep(300);
    g = geo();
    assert.ok(!g[j] && g[f].h >= 29, `닫으면 남은 모니터가 열을 채운다: ${JSON.stringify(g)}`);
    const s = mgr.open("short", "sleep 1");                                  // 스스로 끝나는 모니터
    await sleep(300);
    assert.ok(Math.abs(geo()[s].h - geo()[f].h) <= 1);
    await sleep(2500);
    g = geo();
    assert.ok(!g[s] && g[f].h >= 29, `스스로 끝나도 hook 이 다시 맞춘다: ${JSON.stringify(g)}`);
    assert.equal(mgr.closeAll(), 1);
    await sleep(300);
    assert.equal(geo()[pi].w, 120);                                          // 모두 닫으면 pi 가 전체 폭
  } finally { run(["kill-server"]); }
  // pane 의 셸(Git Bash)이 해석하는 명령: exec 로 시작하고 경로는 / · 작은따옴표
  assert.equal(monitorCommand("C:\\a b\\node.exe", "C:\\x\\monitor.ts", "jobs", 42, "C:\\it's", { agent: "D:\\ag", root: "D:/h" }),
    "exec 'C:/a b/node.exe' --disable-warning=ExperimentalWarning 'C:/x/monitor.ts' jobs --pi-pid 42 --cwd 'C:/it'\\''s' --agent 'D:/ag' --root 'D:/h'");
});

test("oxy-monitor 화면: jobs · flow 가 좁은 폭(23칸)에서도 폭 · 줄 수를 지킨다 (monitor-spec §5)", async () => {
  const { pathToFileURL } = await import("node:url");
  const t: any = await import(pathToFileURL(join(import.meta.dirname, "..", "vendor", "pi", "node_modules", "@earendil-works", "pi-tui", "dist", "index.js")).href);
  const { jobsView, flowView, flowKeys } = await import("../agent/extensions/oxy-monitor/view.ts");
  const fit = { width: (s: string) => t.visibleWidth(s), trunc: (s: string, w: number) => (t.visibleWidth(s) <= w ? s : t.truncateToWidth(s, w, "…")),
    wrap: (s: string, w: number) => (s ? t.wrapTextWithAnsi(s, Math.max(1, w)) : [""]) };
  const plain = (ls: string[]) => ls.map((l) => l.replace(/\x1b\[[0-9;]*m/g, ""));
  const check = (ls: string[], w: number, h: number) => {
    assert.equal(ls.length, h);
    for (const l of ls) assert.ok(t.visibleWidth(l) <= w, `폭 ${t.visibleWidth(l)} > ${w}: ${JSON.stringify(l)}`);
  };
  const now = 1_000_000;
  const job = (id: string, state: string, extra: any = {}) => ({ id, kind: "bash", state, label: `npm run 테스트 전체 ${id}`, createdAt: now - 90_000, startedAt: now - 72_000,
    endedAt: state === "running" ? null : now - 10_000, exitCode: null, usage: null, log: `logs/${id}.log`, last: "통과 12 · 실패 0", result: null, ...extra });
  const state: any = { version: 1, pid: 1, startedAt: 0, updatedAt: now, closed: false, cwd: "C:/w", slots: { agents: { running: 1, limit: 2, waiting: 0 }, bash: { running: 1, limit: 4, waiting: 0 } },
    control: null, jobs: [job("job-1", "done"), job("job-2", "running", { kind: "agent", label: "scout: 결제 흐름 찾기", target: { level: "deep", model: "claude-haiku-5-5", thinking: "high" } })] };
  for (const w of [23, 30, 60]) {
    const ls = jobsView(fit, state, { sel: 0, mode: "list", scroll: 0 }, w, 14, now);
    check(ls, w, 14);
    const p = plain(ls);
    assert.match(p[0], /^jobs/);
    assert.match(p[1], /⠿.*scout: 결제|⠿.*결제/);                     // 실행 중인 작업이 위로
    assert.match(p[1], /1m12s$/);
    assert.ok(p.some((l) => /deep · claude-haiku-5-5 · high/.test(l) || /deep · claude-haiku/.test(l)), "작업 수준이 보인다");
    check(jobsView(fit, state, { sel: 0, mode: "confirm", scroll: 0 }, w, 14, now), w, 14);
    const log = jobsView(fit, state, { sel: 0, mode: "log", scroll: 0 }, w, 14, now, ["$ npm test", "\x1b[32mok\x1b[0m 아주 긴 출력 줄 ".repeat(5), "[exit 0]"]);
    check(log, w, 14);
    assert.match(plain(log).join("\n"), /\[exit 0\]/);                      // 로그 끝을 따라간다
  }
  assert.ok(plain(jobsView(fit, state, { sel: 0, mode: "confirm", scroll: 0 }, 40, 14, now)).some((l) => l.includes("job-2 작업을 중지할까요?")));
  check(jobsView(fit, null, { sel: 0, mode: "list", scroll: 0 }, 23, 10, now), 23, 10);   // 상태 파일이 아직 없음

  const flow: any = {
    goal: "결제 모듈을 리팩터링하고 테스트를 보강한다", plan: [
      { id: "p1", text: "기존 구조 파악", status: "done", at: 0, nodes: ["n1"], children: [{ id: "p1.1", text: "결제 흐름 읽기", status: "done", at: 0, nodes: [], children: [] }] },
      { id: "p2", text: "PaymentService 분리", status: "doing", at: 0, nodes: [], children: [
        { id: "p2.1", text: "인터페이스 정의", status: "done", at: 0, nodes: ["n2"], children: [] },
        { id: "p2.2", text: "구현 옮기기", status: "doing", at: 0, nodes: [], children: [] }] },
      { id: "p3", text: "통합 테스트", status: "todo", at: 0, nodes: [], children: [] }],
    nodes: [{ id: "n1", commit: "a".repeat(40), title: "docs: 구조 메모", decisions: [], files: ["a.md"] },
      { id: "n2", commit: "b".repeat(40), title: "refactor: PaymentService 인터페이스", decisions: [{ text: "인터페이스를 분리", why: "테스트 쉬움" }], files: ["p.ts"] },
      { id: "n3", commit: "c".repeat(40), title: "chore: 사람이 한 커밋", decisions: [], files: [], external: true }],
    buffer: { decisions: [{ text: "캐시는 나중에" }], files: ["x.ts", "y.ts"], failures: [{ command: "npm test" }] },
  };
  for (const w of [23, 30, 60]) check(flowView(fit, flow, { sel: 0, open: new Set() }, w, 20), w, 20);
  const p = plain(flowView(fit, flow, { sel: 0, open: new Set() }, 60, 24)).join("\n");
  assert.match(p, /flow\s+할 일 2\/4/);
  assert.match(p, /✓ 기존 구조 파악 1\/1/);
  assert.ok(!p.includes("결제 흐름 읽기"), "끝난 항목은 접혀 있다");
  assert.match(p, /⠿ PaymentService 분리 1\/2\n\s+✓ 인터페이스 정의\n\s+n2 bbbbbbbb refactor/);
  assert.match(p, /계획 밖 커밋\nn3 cccccccc chore: 사람이 한 커밋/);
  assert.match(p, /커밋 전 작업\n· 캐시는 나중에\n변경 파일 2개\n× npm test/);
  // Enter 로 펼치기: 끝난 항목은 펼치고, 커밋은 결정 · 파일을 보인다
  const keys = flowKeys(flow, new Set());
  assert.deepEqual(keys.slice(0, 4), ["p:p1", "p:p2", "p:p2.1", "n:n2"]);
  const opened = plain(flowView(fit, flow, { sel: 0, open: new Set(["p:p1", "n:n2"]) }, 60, 30)).join("\n");
  assert.match(opened, /결제 흐름 읽기/);
  assert.match(opened, /· 인터페이스를 분리 \(테스트 쉬움\)/);
  check(flowView(fit, null, { sel: 0, open: new Set() }, 23, 8), 23, 8);
});

test("oxy-monitor 하단 바: 보일 항목 · 상태 기호 · 한 줄 · 클릭 범위 (monitor-spec §2, ui-unify-spec §2.2)", async () => {
  const { barItems, barLine, itemAt } = await import("../agent/extensions/oxy-monitor/bar.ts");
  const none = new Set<string>();
  assert.deepEqual(barItems(null, { hasContent: false, done: 0, total: 0, node: "" }, none), []);   // 보일 것이 없으면 바도 없다
  const items = barItems({ active: 2, recent: 1 }, { hasContent: true, done: 3, total: 7, node: "n4" }, new Set(["flow"]));
  assert.deepEqual(items.map((i) => [i.label, i.open, i.state]), [["Flow: 3/7", true, "running"], ["Jobs: 2", false, "running"]], "순서는 Flow → Jobs, 콜론");
  assert.deepEqual(barItems(null, { hasContent: true, done: 0, total: 0, node: "n4" }, none).map((i) => [i.label, i.state]), [["Flow: n4", "idle"]]);   // 계획이 없으면 마지막 단계
  assert.equal(barItems(null, { hasContent: true, done: 5, total: 5, node: "n9" }, none)[0].state, "ok");
  assert.deepEqual(barItems({ active: 0, recent: 0 }, null, none).map((i) => [i.label, i.state]), [["Jobs: 0", "idle"]], "Jobs 는 0 이어도 보인다 (Job Monitor 를 열 수 있게)");
  assert.deepEqual(barItems(null, null, none), [], "oxy-jobs · 기록이 없으면 바도 없다");
  assert.equal(barItems({ active: 0, recent: 2, failed: 1 }, null, none)[0].state, "fail");
  assert.equal(barItems({ active: 0, recent: 2 }, null, none)[0].state, "ok");
  const w = (s: string) => [...s].reduce((n, ch) => n + (/[가-힣]/.test(ch) ? 2 : 1), 0);
  const G = { running: "◐", ok: "✓", fail: "×", idle: "·" } as const;
  const st = { width: w, glyph: (s: keyof typeof G) => G[s], item: (s: string, o: boolean) => (o ? `<${s}>` : s), focus: (s: string) => `[${s}]`, hint: (s: string) => `{${s}}` };
  const r = barLine(items, -1, 80, st);
  assert.equal(r.line, " ◐ <Flow: 3/7>   ◐ Jobs: 2");
  assert.deepEqual(r.ranges, [{ kind: "flow", start: 1, end: 12 }, { kind: "jobs", start: 15, end: 24 }]);   // 왼쪽 여백 1칸
  assert.equal(itemAt(r.ranges, 0), undefined);
  assert.equal(itemAt(r.ranges, 5), "flow");
  assert.equal(itemAt(r.ranges, 13), undefined);                        // 항목 사이
  assert.equal(itemAt(r.ranges, 16), "jobs");
  const f = barLine(items, 1, 80, st);
  assert.match(f.line, /\[◐ Jobs: 2\]    \{←→ 이동  Enter 열기·닫기  ↑ 입력창\}$/);   // 바에 들어오면 키 안내
  assert.equal(barLine(items, 0, 20, st).ranges.length, 1);             // 좁으면 들어가는 항목까지만
});

test("oxy-jobs 중지: ps -W 에서 트리 안 MSYS 프로세스의 그룹 찾기", async () => {
  const { msysGroupsOf } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const ps = [
    "      PID    PPID    PGID     WINPID   TTY         UID    STIME COMMAND",
    "  4194308       0       0          4  ?              0   Nov 11 System",
    "    20889       1   20889      28124  ?         197609 13:48:17 /usr/bin/bash",
    "    20891   20889   20889      27980  ?         197609 13:48:17 /usr/bin/sleep",
    "I   30001       1   30001      11111  ?         197609 13:48:17 /usr/bin/bash",
    "    40000       1   40000      22222  ?         197609 13:48:17 /usr/bin/bash",
  ].join("\n");
  assert.deepEqual(msysGroupsOf(ps, new Set([28124, 11111, 4, 99])), ["20889", "30001"]);   // 트리 밖(22222)과 Windows 프로세스(PGID 0)는 빼고, 상태 글자가 붙은 줄도 읽는다
});

test("oxy-jobs 중지 요청: 모니터 sendControl → pi ControlInbox → 결과 · 정리 규칙", async () => {
  const { ControlInbox, sendControl, findRun, pruneRuns, runDirName } = await import("../agent/extensions/oxy-jobs/state.ts");
  const { mkdtempSync, mkdirSync, readdirSync, writeFileSync, rmSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const jobsDir = mkdtempSync(join(tmpdir(), "oxy-ctl-"));
  try {
    const runDir = join(jobsDir, runDirName(process.pid, 1000));
    const handled: string[] = [];
    const results: any[] = [];
    const inbox = new ControlInbox(runDir,
      (req) => { handled.push(req.id); return req.id === "job-1" ? { ok: true, message: "Stopped job-1." } : { ok: false, message: "unknown" }; },
      (r) => results.push(r), { pollMs: 50 });
    const seq = sendControl(runDir, "stop", "job-1");
    writeFileSync(join(runDir, "control", "zz-bad-op.json"), JSON.stringify({ op: "rm", id: "job-1" }));
    sendControl(runDir, "stop", "job-9");
    const t0 = Date.now();
    while (results.length < 3 && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 30));
    inbox.close();
    assert.deepEqual(handled, ["job-1", "job-9"]);                  // 알 수 없는 op 는 handle 까지 가지 않는다
    const first = results.find((r) => r.seq === seq);
    assert.equal(first.ok, true);
    assert.equal(first.message, "Stopped job-1.");
    assert.equal(results.find((r) => r.seq === "zz-bad-op").ok, false);
    assert.equal(readdirSync(join(runDir, "control")).length, 0);   // 처리한 요청 파일은 지운다

    // 정리: 끝난 실행은 최근 20개만, 살아 있는 pi(부모 프로세스)의 폴더와 except 는 남긴다
    const dead = 999999;
    for (let i = 0; i < 25; i++) mkdirSync(join(jobsDir, runDirName(dead, 2000 + i)));
    const live = join(jobsDir, runDirName(process.ppid, Date.now()));
    mkdirSync(live);
    mkdirSync(join(jobsDir, "not-a-run"));
    pruneRuns(jobsDir, 20, [runDir]);
    const left = readdirSync(jobsDir);
    assert.equal(left.filter((n) => n.startsWith(`run-${dead}-`)).length, 20);
    assert.ok(!left.includes(runDirName(dead, 2000)) && left.includes(runDirName(dead, 2024)));   // 오래된 것부터 지운다
    assert.ok(existsSync(live) && existsSync(runDir) && left.includes("not-a-run"));
    assert.equal(findRun(jobsDir, dead), join(jobsDir, runDirName(dead, 2024)));
  } finally { rmSync(jobsDir, { recursive: true, force: true }); }
});

test("프로세스 신원: 살아 있어도 기록 시각보다 늦게 만든 프로세스는 다른 프로세스다 (job-lifecycle-spec §3.1)", async () => {
  const { spawn } = await import("node:child_process");
  const { pruneRuns, runDirName } = await import("../agent/extensions/oxy-jobs/state.ts");
  const { mkdtempSync, mkdirSync, existsSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const jobsDir = mkdtempSync(join(tmpdir(), "oxy-ident-"));
  // 실제로 살아 있는 프로세스: 이 시험이 띄운 자식 (끝낼 때도 그 핸들로만)
  const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)"], { stdio: "ignore", windowsHide: true });
  try {
    const pid = child.pid as number;
    await new Promise((r) => setTimeout(r, 300));
    const before = join(jobsDir, runDirName(pid, Date.now() - 3_600_000));   // 한 시간 전에 시작했다고 기록 → 지금 이 pid 는 그 뒤에 만든 프로세스
    const after = join(jobsDir, runDirName(pid, Date.now()));                 // 기록이 프로세스를 만든 뒤 → 같은 프로세스
    mkdirSync(before); mkdirSync(after);
    pruneRuns(jobsDir, 0);
    assert.equal(existsSync(before), false, "기록보다 늦게 만든 프로세스의 폴더는 끝난 실행으로 지운다");
    assert.equal(existsSync(after), true, "같은 프로세스의 폴더는 남긴다");
  } finally { child.kill(); rmSync(jobsDir, { recursive: true, force: true }); }
});

test("프로세스 신원: 판정 규칙 · 조회 실패는 지우지 않는 쪽 · 심장 박동이 신선하면 조회하지 않는다", async () => {
  const P = await import("../agent/extensions/_lib/proc.ts");
  let calls: number[][] = [];
  const answer = (m: Map<number, number> | null) => P.setCreationTimeQuery((pids: number[]) => { calls.push(pids); return m; });
  const me = process.pid, t = 1_000_000_000_000;
  try {
    answer(new Map([[me, t + 10_000]]));
    assert.equal(P.processState(me, t), "other");                        // 기록보다 10초 뒤에 만든 프로세스
    assert.equal(P.processState(me, t + 9_000), "same");                // 허용 오차(2초) 안
    assert.equal(P.processState(999999, t), "gone");                    // 살아 있지 않음: 조회하지 않는다
    assert.equal(P.processState(me, null), "unknown");                  // 기록 시각이 없으면 판정하지 못한다
    P.setCreationTimeQuery(null); answer(new Map([[me, t + 10_000]])); calls = [];
    assert.equal(P.processState(me, t, Date.now() - 1000), "same");     // 심장 박동이 1초 전: 조회하지 않는다
    assert.equal(calls.length, 0);
    assert.equal(P.processState(me, t, Date.now() - 60_000), "other");  // 박동이 멈춤: 조회한다
    // 조회 실패 · 빈 결과: 판정하지 못함 → 아직 돌고 있는 것으로 본다
    answer(null);
    assert.equal(P.processState(me, t), "unknown");
    assert.equal(P.stillRunning(me, t), true);
    answer(new Map());
    assert.equal(P.processState(me, t), "unknown");
    // 한 번에 묻는다: 살아 있는 pid 만, 한 번의 조회로
    calls = []; answer(new Map([[me, t + 10_000], [process.ppid, t - 5_000]]));
    assert.deepEqual(P.processStates([{ pid: me, at: t }, { pid: process.ppid, at: t }, { pid: 999999, at: t }]), ["other", "same", "gone"]);
    assert.equal(calls.length, 1);
    assert.deepEqual(P.parseCreationLines("12 1765858000123\r\nnoise\n7 1765858000000\n"), new Map([[12, 1765858000123], [7, 1765858000000]]));
  } finally { P.setCreationTimeQuery(null); }
});

test("프로세스 신원: 실패한 조회는 잠시 다시 묻지 않고, fresh 는 저장한 결과를 건너뛰며, forget 은 버린다", async () => {
  const P = await import("../agent/extensions/_lib/proc.ts");
  let calls = 0; let result: Map<number, number> | null = null;
  P.setCreationTimeQuery(() => { calls++; return result; });
  const me = process.pid, t = 1_000_000_000_000, now = Date.now();
  try {
    // 실패: 30초 안에는 다시 묻지 않고(unknown), 지나면 다시 묻는다
    assert.equal(P.processState(me, t, null, now), "unknown"); assert.equal(calls, 1);
    assert.equal(P.processState(me, t, null, now + 29_000), "unknown"); assert.equal(calls, 1, "30초 안: 조회하지 않는다");
    result = new Map([[me, t]]);
    assert.equal(P.processState(me, t, null, now + 31_000), "same"); assert.equal(calls, 2, "30초 뒤: 다시 묻는다");
    // 빈 결과도 같다
    P.setCreationTimeQuery(() => { calls++; return new Map(); }); calls = 0;
    P.processState(me, t, null, now); P.processState(me, t, null, now + 1000);
    assert.equal(calls, 1, "빈 결과도 잠시 다시 묻지 않는다");

    // 성공한 조회는 저장된다: fresh 만 새로 묻고 새 값을 따른다
    P.setCreationTimeQuery(() => { calls++; return new Map([[me, t]]); }); calls = 0;
    assert.equal(P.processState(me, t, null, now), "same"); assert.equal(calls, 1);
    P.setCreationTimeQuery(null);   // 저장을 비운다
    let created = t; P.setCreationTimeQuery(() => { calls++; return new Map([[me, created]]); }); calls = 0;
    assert.equal(P.processState(me, t, null, now), "same");
    created = t + 60_000;           // 같은 pid 를 다른 프로세스가 쓰게 됐다
    assert.equal(P.processState(me, t, null, now + 1000), "same", "저장한 결과");
    assert.equal(P.processState(me, t, null, now + 1000, true), "other", "fresh: 새로 묻는다"); assert.equal(calls, 2);
    created = t;
    assert.equal(P.processState(me, t, null, now + 2000), "other", "fresh 가 새 결과를 저장했다");
    P.forgetProcess(me);
    assert.equal(P.processState(me, t, null, now + 2000), "same", "forget 뒤에는 다시 묻는다"); assert.equal(calls, 3);
  } finally { P.setCreationTimeQuery(null); }
});

test("프로세스 신원: 실행 폴더 정리 · flow 락 · 요청 속도 기록 · 모니터가 같은 판정을 쓴다", async () => {
  const P = await import("../agent/extensions/_lib/proc.ts");
  const { pruneRuns, runDirName, piStillRunning } = await import("../agent/extensions/oxy-jobs/state.ts");
  const { FileFlowEngine } = await import("../agent/extensions/oxy-flow/store.ts");
  const { RateStore } = await import("../agent/extensions/oxy-rate/store.ts");
  const { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const me = process.ppid, now = Date.now(), base = mkdtempSync(join(tmpdir(), "oxy-ident2-"));
  const lie = (m: Map<number, number> | null) => P.setCreationTimeQuery(() => m);   // 조회 결과를 정한다
  try {
    // 정리: 다른 프로세스면 지우고, 조회가 실패하면 지우지 않는다, 박동이 신선한 폴더는 조회 없이 남긴다
    const jobs = join(base, "jobs"); mkdirSync(jobs);
    const run = join(jobs, runDirName(me, now - 5000)); mkdirSync(run);
    lie(new Map([[me, now]]));
    pruneRuns(jobs, 0); assert.equal(existsSync(run), false, "생성 시각이 기록보다 늦다 → 지운다");
    mkdirSync(run); lie(null);
    pruneRuns(jobs, 0); assert.equal(existsSync(run), true, "조회 실패 → 지우지 않는다");
    lie(new Map([[me, now]]));
    writeFileSync(join(run, "state.json"), JSON.stringify({ version: 1, pid: me, startedAt: now - 5000, updatedAt: Date.now(), closed: false }));
    pruneRuns(jobs, 0); assert.equal(existsSync(run), true, "박동이 신선하다 → 조회하지 않고 남긴다");

    // flow 락: 다른 프로세스가 만든 pid 의 락은 넘겨받고, 조회가 실패하면 읽기 전용으로 둔다
    const proj = join(base, "proj"); mkdirSync(join(proj, ".oxy", "flow"), { recursive: true });
    const lock = join(proj, ".oxy", "flow", "lock");
    writeFileSync(lock, JSON.stringify({ pid: me, at: now - 5000 })); lie(new Map([[me, now]]));
    assert.equal(new FileFlowEngine(proj).writable, true);
    writeFileSync(lock, JSON.stringify({ pid: me, at: now - 5000 })); lie(null);
    assert.equal(new FileFlowEngine(proj).writable, false);
    writeFileSync(lock, JSON.stringify({ pid: me, at: now - 5000 })); lie(new Map([[me, now - 6000]]));
    assert.equal(new FileFlowEngine(proj).writable, false);

    // 요청 속도 기록: 멈춘 지 오래된 파일의 pid 가 다른 프로세스면 지운다
    const agent = join(base, "agent"), rs = new RateStore(agent, "c", process.pid), file = join(rs.dir, `${me}.json`);
    const put = () => { mkdirSync(rs.dir, { recursive: true }); writeFileSync(file, JSON.stringify({ pid: me, updatedAt: now - 120_000, events: [], blockedUntil: 0 })); };
    put(); lie(null); rs.readAll(now); assert.equal(existsSync(file), true, "조회 실패 → 지우지 않는다");
    lie(new Map([[me, now - 60_000]])); rs.readAll(now); assert.equal(existsSync(file), false, "기록 뒤에 만든 프로세스 → 지운다");

    // 모니터: 실행 폴더 이름의 시작 시각으로 판정한다. 폴더가 없으면 pid 만 본다
    lie(new Map([[me, now]]));
    assert.equal(piStillRunning(jobs, me), true, "state.json 의 박동이 신선하다");
    rmSync(join(run, "state.json"));
    assert.equal(piStillRunning(jobs, me), false, "실행 폴더 시각보다 늦게 만든 프로세스");
    assert.equal(piStillRunning(join(base, "none"), me), true);
    assert.equal(piStillRunning(join(base, "none"), 999999), false);
  } finally { P.setCreationTimeQuery(null); rmSync(base, { recursive: true, force: true }); }
});

test("oxy-flow 그림자 저장소: git 아닌 폴더 스냅숏 · Task 까지 되돌리기 · 되돌리기 취소 · 충돌 예상 · 제외 (flow-rollback-spec §4 §5)", async () => {
  const { ShadowRepo } = await import("../agent/extensions/oxy-flow/shadow.ts");
  const { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, mkdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const top = mkdtempSync(join(tmpdir(), "oxysh-"));
  const work = join(top, "app"), flowDir = join(top, "proj", ".oxy", "flow");
  mkdirSync(work, { recursive: true });
  const put = (p: string, v: string) => writeFileSync(join(work, p), v);
  const get = (p: string) => existsSync(join(work, p)) ? readFileSync(join(work, p), "utf8") : null;
  try {
    const sh = new ShadowRepo(flowDir, work, 1000);
    put("a.txt", "1\n"); put(".gitignore", "secret.txt\n"); put("secret.txt", "s"); mkdirSync(join(work, "node_modules")); put("node_modules/x.js", "x");
    const base = sh.snapshot("F1", "base", "start");
    put("a.txt", "2\n"); put("b.txt", "b\n"); put("big.bin", "z".repeat(2000));
    const t1 = sh.snapshot("F1", "task", "t1");
    assert.deepEqual(t1.skipped, ["big.bin"], "상한을 넘는 파일은 넣지 않는다");
    assert.deepEqual(sh.changed(base.sha, t1.sha).sort(), ["a.txt", "b.txt"], ".gitignore · node_modules · 큰 파일은 빠진다");
    put("a.txt", "3\n"); put("c.txt", "c\n");
    const t2 = sh.snapshot("F1", "task", "t2");
    // 지금 Flow 에서 t1 까지 되돌리기: base = ours = 지금
    const pre = sh.snapshot("F1", "pre", "before rollback");
    const pv = sh.preview(pre.sha, pre.sha, t1.sha);
    assert.equal(pv.clean, true);
    assert.deepEqual(pv.files.sort(), ["a.txt", "c.txt"]);
    const done = sh.apply(pre.sha, pv.tree!, "F1", "rollback", "to t1");
    assert.deepEqual([get("a.txt"), get("b.txt"), get("c.txt"), get("big.bin")?.length, get("secret.txt")], ["2\n", "b\n", null, 2000, "s"], "넣지 않은 파일은 그대로");
    // 되돌리기 취소 = 되돌리기를 다시 되돌린다 (D3)
    const now = sh.snapshot("F1", "pre", "before undo");
    const un = sh.preview(done.sha, now.sha, pre.sha);
    assert.equal(un.clean, true);
    sh.apply(now.sha, un.tree!, "F1", "undo", "undo");
    assert.deepEqual([get("a.txt"), get("c.txt")], ["3\n", "c\n"]);
    // 끝난 Flow(F1, 끝 = t2) 를 뒤의 Flow 가 같은 줄을 고친 뒤 되돌리면 충돌 예상 (D4 의 X)
    put("a.txt", "4\n");
    const later = sh.snapshot("F2", "task", "later");
    const x = sh.preview(t2.sha, later.sha, t1.sha);
    assert.equal(x.clean, false);
    assert.deepEqual(x.conflicts, ["a.txt"]);
    // 다른 파일만 고쳤으면 충돌이 아니다
    const y = sh.preview(t2.sha, later.sha, base.sha);
    assert.equal(y.clean, false, "a.txt 는 base 와도 부딪힌다");
    // 정리: F1 을 보관하지 않으면 그 ref 를 지운다
    assert.ok(sh.prune(new Set(["F2"])) > 0);
    assert.equal(sh.prune(new Set(["F2"])), 0);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test("oxy-flow 되돌리기: Task 끝 스냅숏 · 지금 Flow 의 Task 까지 · 취소 · 끝난 Flow 충돌은 X · 스냅숏 밖은 ! (flow-rollback-spec §5)", async () => {
  const { FileFlowEngine, workFolderOf } = await import("../agent/extensions/oxy-flow/store.ts");
  const { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, mkdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const top = mkdtempSync(join(tmpdir(), "oxyrb-"));
  const proj = join(top, "cozy-example"), app = join(top, "library-rental");
  mkdirSync(proj); mkdirSync(join(app, "src"), { recursive: true });
  writeFileSync(join(app, "pom.xml"), "<project/>");
  const put = (p: string, v: string) => writeFileSync(join(app, p), v);
  const get = (p: string) => existsSync(join(app, p)) ? readFileSync(join(app, p), "utf8") : null;
  try {
    assert.equal(workFolderOf(join(app, "src", "A.java")), app, "git 이 아니어도 pom.xml 이 있는 폴더가 작업 폴더");
    assert.equal(workFolderOf(join(top, "nowhere", "x.txt")), null);
    put("src/A.java", "v0\n");
    const e = new FileFlowEngine(proj);
    e.bindSession("S1"); e.ensureGoal("반납 기능");
    e.setPlan([{ text: "마이그레이션" }, { text: "반납" }, { text: "테스트" }]);
    assert.equal(e.trackFolder(app), true);
    assert.equal(e.trackFolder(app), false, "한 번만 기준 스냅숏");
    e.updatePlan("p1", { status: "doing" }); put("src/A.java", "v1\n"); put("src/M.sql", "m\n"); e.updatePlan("p1", { status: "done" });
    e.updatePlan("p2", { status: "doing" }); put("src/A.java", "v2\n"); put("src/R.java", "r\n"); e.updatePlan("p2", { status: "done" });
    e.noteIncomplete("명령: npm install");
    e.updatePlan("p3", { status: "doing" }); put("src/T.java", "t\n"); e.updatePlan("p3", { status: "done" });
    const plan = e.load().plan;
    assert.ok(plan.every((x) => x.snaps && x.snaps[app]), "Task 마다 스냅숏");
    assert.deepEqual(plan[2].incomplete, ["명령: npm install"]);
    // 기호: p1 · p2 뒤에 ! 가 있는 p3 → partial, p3 는 뒤가 없음 → ok
    const m1 = e.writeMarks()[e.load().id];
    assert.deepEqual([m1.p1, m1.p2, m1.p3], ["partial", "partial", "ok"]);
    // 지금 Flow 의 p1 까지 되돌리기
    const dry = e.rollbackTo(e.load().id, "p1", true);
    assert.equal(dry.ok, true);
    assert.deepEqual(dry.files.sort(), ["src/A.java", "src/R.java", "src/T.java"]);
    assert.equal(get("src/A.java"), "v2\n", "미리 보기는 바꾸지 않는다");
    const rb = e.rollbackTo(e.load().id, "p1");
    assert.equal(rb.ok, true);
    assert.deepEqual([get("src/A.java"), get("src/M.sql"), get("src/R.java"), get("src/T.java")], ["v1\n", "m\n", null, null]);
    assert.deepEqual(rb.incomplete, ["p3 명령: npm install"], "스냅숏 밖 변경은 에이전트에게");
    // 취소
    const un = e.undoLast();
    assert.equal(un.ok, true);
    assert.deepEqual([get("src/A.java"), get("src/R.java"), get("src/T.java")], ["v2\n", "r\n", "t\n"]);
    assert.equal(e.undoLast().ok, false, "취소할 것이 없다");
    const mk = JSON.parse(readFileSync(join(proj, ".oxy", "flow", "marks.json"), "utf8"));
    e.writeMarks();
    const mk2 = JSON.parse(readFileSync(join(proj, ".oxy", "flow", "marks.json"), "utf8")).flows[e.load().id];
    assert.deepEqual([mk2.p1.files, mk2.p2.files], [3, 1], "되돌리기 취소 뒤 바뀔 파일 수는 지금 상태 기준");
    void mk;
    const firstId = e.load().id;
    // 새 목표 → 끝난 Flow 로 보관. 뒤의 Flow 가 A.java 를 고치면 p1 까지 되돌리기는 충돌 (X)
    e.startNew("다음 일");
    assert.equal(e.completedFlows()[0].id, firstId);
    assert.ok(e.completedFlows()[0].shadow![app].end, "보관할 때 끝 스냅숏");
    e.setPlan([{ text: "수정" }]);
    e.trackFolder(app);
    e.updatePlan("p1", { status: "doing" }); put("src/A.java", "v3\n"); e.updatePlan("p1", { status: "done" });
    const marks = e.writeMarks();
    assert.equal(marks[firstId].p1, "conflict");
    const x = e.rollbackTo(firstId, "p1");
    assert.equal(x.ok, false);
    assert.deepEqual(x.conflicts.map((c) => c.split(": ").pop()), ["src/A.java"]);
    assert.equal(get("src/A.java"), "v3\n", "충돌이면 바꾸지 않는다");
    // 다른 파일만 고친 Flow 의 Task 는 되돌릴 수 있다: 끝난 Flow 의 p3 (T.java 추가 뒤) → 바뀔 것 없음
    assert.equal(e.rollbackTo(firstId, "p3", true).ok, true);
    assert.ok(existsSyncTop(join(proj, ".oxy", "flow", "marks.json")));
    e.release();
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test("oxy-flow: 커밋 단위 노드 · 결정 기록 · pi 밖 커밋 · 락 · 렌더 상한", async () => {
  const { FileFlowEngine, renderContext, traceDecisions } = await import("../agent/extensions/oxy-flow/store.ts");
  const { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } = await import("node:fs");
  const { execFileSync } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "oxyflow-"));
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, stdio: "ignore" });
  try {
    g("init", "-q"); writeFileSync(join(dir, "a.txt"), "1"); g("add", "."); g("commit", "-qm", "base");
    const e = new FileFlowEngine(dir);
    assert.equal(e.writable, true);
    assert.equal(e.hasContent(), false);
    e.ensureGoal("Add login API");
    // 세션 넘기기: 마지막 요청 · 답을 새 세션의 첫 요청에 넣는다 (선택지에 "2번으로 할게" 로 대답하며 넘어간 경우, 2026-11-14)
    const { renderContext: rc, HANDOFF_REPLY_MAX } = await import("../agent/extensions/oxy-flow/store.ts");
    e.setHandoff("추천 순서대로 전부 진행해줘", "두 가지 선택이 있습니다. 1. 테스트 대여 삭제 2. 도서를 새로 등록. 어느 쪽으로 진행할지 알려 주세요.");
    const ctxText = rc(e.load(), 6000, "continue");
    assert.match(ctxText, /The last exchange in the previous session:\nUser: 추천 순서대로 전부 진행해줘\nYou replied: 두 가지 선택이 있습니다\. 1\. 테스트 대여 삭제 2\. 도서를 새로 등록/);
    assert.ok(!rc(e.load(), 6000, "reference").includes("You replied"), "새 작업(reference)에는 넣지 않는다");
    e.setHandoff("q", "x".repeat(HANDOFF_REPLY_MAX + 500) + "끝의 선택지");
    assert.ok(e.load().handoff!.reply.endsWith("끝의 선택지") && e.load().handoff!.reply.length <= HANDOFF_REPLY_MAX + 2, "답은 끝부분을 남긴다");
    e.clearHandoff();
    assert.ok(!rc(e.load(), 6000, "continue").includes("You replied"), "한 번 넣고 지운다");
    // 막힘은 새 다음 단계 · 할 일 시작(doing)으로 풀린다 (2026-11-14)
    e.note("blocked", "사용자 지시로 중단");
    e.note("next", "브라우저 확인");
    assert.equal(e.load().blocked, "");
    e.note("blocked", "다시 중단");
    const pi1 = e.addPlan("확인");
    e.updatePlan(pi1.id, { status: "doing" });
    assert.equal(e.load().blocked, "");
    e.updatePlan(pi1.id, { status: "dropped" });
    e.note("decision", "Use JWT", "stateless servers");
    e.recordFile("a.txt");
    e.recordCommand("npm test", false, "FAIL x\n1 failing");
    writeFileSync(join(dir, "a.txt"), "2"); g("commit", "-qam", "feat: login");
    const made = e.syncCommits(false);
    assert.equal(made.length, 1);
    assert.deepEqual(made[0].decisions.map((d) => d.text), ["Use JWT"]);   // 버퍼의 결정이 커밋 노드로 이동
    assert.equal(e.load().buffer.decisions.length, 0);
    assert.equal(e.load().buffer.failures.length, 0);                          // 커밋하면 커밋 전 작업(실패 포함)을 비운다 (Before Commit Task 가 사라짐, 2026-11-13)
    e.recordCommand("npm test", false, "FAIL again");
    assert.equal(e.load().buffer.failures.length, 1);
    e.recordCommand("npm test", true, "ok");
    assert.equal(e.load().buffer.failures.length, 0);                          // 같은 명령이 성공하면 해결
    writeFileSync(join(dir, "b.txt"), "x"); g("add", "."); g("commit", "-qm", "outside 1");
    writeFileSync(join(dir, "c.txt"), "x"); g("add", "."); g("commit", "-qm", "outside 2");
    const ext = e.syncCommits(true);
    assert.deepEqual(ext.map((n) => [n.id, n.title, n.external]), [["n2", "outside 1", true], ["n3", "outside 2", true]]);
    assert.deepEqual(ext[0].files, ["b.txt"]);
    assert.equal(e.syncCommits(true).length, 0);
    // 다른 살아 있는 프로세스가 쥔 락 → 읽기 전용 / 주인이 죽은 락 → 넘겨받음
    const lock = join(dir, ".oxy", "flow", "lock");
    writeFileSync(lock, JSON.stringify({ pid: process.ppid, at: Date.now() }));
    const other = new FileFlowEngine(dir);
    assert.equal(other.writable, false);
    assert.equal(other.load().nodes.length, 3);
    writeFileSync(lock, JSON.stringify({ pid: 999999, at: 0 }));
    assert.equal(new FileFlowEngine(dir).writable, true);
    assert.equal(readFileSync(join(dir, ".oxy", ".gitignore"), "utf8"), "*\n");
    assert.ok(existsSync(join(dir, ".oxy", "flow", "FLOW.md")));
    // 렌더: 상한 안에서 최근 노드는 결정까지, 나머지는 제목만
    for (let i = 0; i < 40; i++) e.load().nodes.push({ id: `n${4 + i}`, commit: "f".repeat(40), title: `step ${i} `.repeat(5), at: 0, decisions: [{ at: 0, text: "d".repeat(80) }], files: [] });
    const r = renderContext(e.load(), 3000);
    assert.ok(r.length <= 3000, `len ${r.length}`);
    assert.match(r, /Goal: Add login API/);
    assert.match(r, /Older steps: /);
    assert.deepEqual(traceDecisions(e.load(), "jwt").length, 1);
    e.release();
    assert.equal(existsSync(lock), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("oxy-flow 계획 트리: 쓰기 · 추가 · 상태 · 상위 항목 따라가기 · 다시 쓰기 (monitor-spec §4)", async () => {
  const { setPlan, addItem, updateItem, currentItem, nextStep, progress, renderPlanLines, findItem } = await import("../agent/extensions/oxy-flow/plan.ts");
  let plan = setPlan([], [
    { text: "기존 구조 파악", children: [{ text: "결제 흐름 읽기" }, { text: "테스트 현황 확인" }] },
    { text: "PaymentService 분리", children: [{ text: "인터페이스 정의" }, { text: "구현 옮기기" }] },
    { text: "통합 테스트" },
  ], 1);
  assert.deepEqual(plan.map((p) => [p.id, p.status, p.children.map((c) => c.id)]),
    [["p1", "todo", ["p1.1", "p1.2"]], ["p2", "todo", ["p2.1", "p2.2"]], ["p3", "todo", []]]);
  assert.equal(nextStep(plan), "p1.1 결제 흐름 읽기 (in p1 기존 구조 파악)");
  updateItem(plan, "p1.1", { status: "doing" }, 2);
  assert.equal(findItem(plan, "p1")!.item.status, "doing");                  // 할 일이 시작되면 항목도 진행 중
  updateItem(plan, "p1.1", { status: "done" }, 3);
  assert.equal(findItem(plan, "p1")!.item.status, "doing");                  // 일부만 끝남
  updateItem(plan, "P1.2", { status: "done" }, 4);                             // id 대소문자 무시
  assert.equal(findItem(plan, "p1")!.item.status, "done");                   // 모두 끝나면 항목도 끝
  updateItem(plan, "p2.1", { status: "doing" }, 5);
  assert.equal(currentItem(plan)!.id, "p2.1");
  assert.equal(nextStep(plan), "p2.1 인터페이스 정의 (in p2 PaymentService 분리)");
  const added = addItem(plan, "호출부 바꾸기", "p2", 6);
  assert.equal(added.id, "p2.3");
  assert.equal(addItem(plan, "문서", undefined, 7).id, "p4");
  assert.throws(() => addItem(plan, "x", "p2.1"), /2 levels: add the sub-task to p2/);
  assert.throws(() => updateItem(plan, "p9", { status: "done" }), /unknown item "p9". Items: p1, p1.1/);
  assert.throws(() => updateItem(plan, "p3", { status: "finished" }), /status must be one of/);
  assert.throws(() => setPlan(plan, []), /non-empty/);
  assert.deepEqual(progress(plan), { done: 2, total: 7 });
  // 할 일이 있는 항목을 done 으로: 끝나지 않은 할 일도 done
  updateItem(plan, "p2", { status: "done" }, 8);
  assert.deepEqual(findItem(plan, "p2")!.item.children.map((c) => c.status), ["done", "done", "done"]);
  // 다시 쓰기: 같은 글은 상태 유지, 순서·id 는 새로, 새 항목은 todo
  plan = setPlan(plan, [{ text: "PaymentService 분리", children: [{ text: "인터페이스 정의" }, { text: "새 할 일" }] }, { text: "통합 테스트" }], 9);
  assert.deepEqual(plan.map((p) => [p.id, p.status]), [["p1", "doing"], ["p2", "todo"]]);
  assert.deepEqual(plan[0].children.map((c) => [c.id, c.status]), [["p1.1", "done"], ["p1.2", "todo"]]);
  // 모델용 줄: 끝난 항목의 할 일은 접는다
  const done = setPlan([], [{ text: "A", children: [{ text: "a1" }] }, { text: "B", children: [{ text: "b1" }] }]);
  updateItem(done, "p1.1", { status: "done" });
  assert.deepEqual(renderPlanLines(done), ["- p1 [done] A (1/1 sub-tasks done)", "- p2 [todo] B", "  - p2.1 [todo] b1"]);
  const big = setPlan([], Array.from({ length: 20 }, (_, i) => ({ text: `step ${i} `.repeat(8), children: Array.from({ length: 10 }, (_, j) => ({ text: `sub ${j} `.repeat(8) })) })));
  const lines = renderPlanLines(big, { maxChars: 2000 });
  assert.ok(lines.join("\n").length <= 2000, `len ${lines.join("\n").length}`);
});

test("oxy-flow 계획 + 엔진: 저장 · 커밋이 진행 중인 할 일에 붙음 · 컨텍스트 · FLOW.md · 예전 파일", async () => {
  const { FileFlowEngine, renderContext, renderMarkdown } = await import("../agent/extensions/oxy-flow/store.ts");
  const { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } = await import("node:fs");
  const { execFileSync } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "oxyplan-"));
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, stdio: "ignore" });
  try {
    g("init", "-q"); writeFileSync(join(dir, "a.txt"), "1"); g("add", "."); g("commit", "-qm", "base");
    // 예전 형식(plan 없음) 파일도 읽힌다
    mkdirSync(join(dir, ".oxy", "flow"), { recursive: true });
    writeFileSync(join(dir, ".oxy", "flow", "flow.json"), JSON.stringify({ version: 1, id: "flow-old", goal: "old", next: "", blocked: "", status: "active", startedAt: 0, updatedAt: 0, baseCommit: null, nodes: [], buffer: {} }));
    const e = new FileFlowEngine(dir);
    assert.deepEqual(e.load().plan, []);
    assert.equal(e.hasWork(), false);
    e.setPlan([{ text: "Login API", children: [{ text: "route" }, { text: "tests" }] }]);
    assert.equal(e.hasWork(), true);                                              // 계획만 있어도 진행 기록
    e.updatePlan("p1.1", { status: "doing" });
    writeFileSync(join(dir, "a.txt"), "2"); g("commit", "-qam", "feat: route");
    const [n1] = e.syncCommits(false);
    assert.deepEqual(e.load().plan[0].children[0].nodes, [n1.id]);              // 진행 중인 할 일에 커밋 연결
    e.updatePlan("p1.1", { status: "done" });
    writeFileSync(join(dir, "a.txt"), "3"); g("commit", "-qam", "chore: between sub-tasks");
    e.syncCommits(false);
    assert.deepEqual(e.load().plan[0].children.map((c) => c.nodes), [["n1"], []]);
    assert.deepEqual(e.load().plan[0].nodes, ["n2"]);                           // 진행 중인 할 일이 없으면 진행 중인 항목에
    const again = new FileFlowEngine(dir, true);                                // 다른 프로세스(모니터)가 읽기 전용으로 읽음
    assert.equal(again.load().plan[0].children[0].status, "done");
    const ctx = renderContext(e.load(), 6000);
    assert.match(ctx, /Next: p1\.2 tests \(in p1 Login API\)/);
    assert.match(ctx, /Plan \(update it with flow_plan\):\n- p1 \[doing\] Login API \(commits n2\)\n  - p1\.1 \[done\] route \(commits n1\)\n  - p1\.2 \[todo\] tests/);
    e.updatePlan("p1", { status: "done" });
    writeFileSync(join(dir, "a.txt"), "4"); g("commit", "-qam", "docs: after plan");
    e.syncCommits(false);
    assert.equal(e.load().plan[0].nodes.includes("n3"), false);                  // 진행 중인 항목이 없으면 붙이지 않는다
    assert.match(renderContext(e.load(), 6000), /- p1 \[done\] Login API \(commits n2\) \(2\/2 sub-tasks done\)/);
    e.updatePlan("p1.2", { status: "todo" });
    const md = renderMarkdown(e.load());
    assert.match(md, /## 계획\n\n- ⏳ p1 Login API — n2\n  - ✓ p1\.1 route \(\d+:\d{2}\) — n1\n  - · p1\.2 tests/);
    assert.match(readFileSync(join(dir, ".oxy", "flow", "FLOW.md"), "utf8"), /## 계획/);
    e.startNew("next task");
    assert.deepEqual(e.load().plan, []);                                          // 새 작업은 빈 계획 (이전 계획은 archive 에)
    e.release();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("code-intel: ast-grep skill · graphin 을 넣으면 MCP 등록 + skill, 빼면 해제 (다른 서버 유지)", async () => {
  const { syncSkills } = await import("../installer/components.mjs");
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, cpSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(), "oxyci-"));
  const agent = join(root, "agent");
  try {
    cpSync(join(import.meta.dirname, "..", "agent", "skill-library"), join(agent, "skill-library"), { recursive: true });
    mkdirSync(join(root, "bin"), { recursive: true });
    writeFileSync(join(root, "bin", "ast-grep.exe"), "");
    writeFileSync(join(agent, "mcp.json"), JSON.stringify({ mcpServers: { dbhub: { command: "x" } } }));
    let skills = syncSkills(root, agent);
    assert.ok(skills.includes("structural-code-search"));
    assert.ok(!skills.includes("code-graph-search"));
    assert.equal(JSON.parse(readFileSync(join(agent, "mcp.json"), "utf8")).mcpServers.graphin, undefined);
    mkdirSync(join(root, "vendor", "graphin", "models"), { recursive: true });
    writeFileSync(join(root, "vendor", "graphin", "graphin.exe"), "");
    skills = syncSkills(root, agent);
    assert.ok(skills.includes("code-graph-search"));
    const g = JSON.parse(readFileSync(join(agent, "mcp.json"), "utf8")).mcpServers;
    assert.ok(g.dbhub, "다른 MCP 서버 유지");
    assert.deepEqual(g.graphin.args.slice(0, 3), ["--workspace", ".", "--offline"]);
    assert.ok(g.graphin.args.includes("--model-dir") && !g.graphin.args.includes("--ort-lib"));
    assert.equal(g.graphin.exposure, "direct");
    rmSync(join(root, "vendor"), { recursive: true });
    syncSkills(root, agent);
    assert.equal(JSON.parse(readFileSync(join(agent, "mcp.json"), "utf8")).mcpServers.graphin, undefined);
    assert.ok(existsSync(join(agent, "mcp.json")));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("LLM 연결: 계열 프리셋 · 제외 파라미터 · 응답 최대 길이 · Claude 내장 모델 (providerConfig)", async () => {
  const { providerConfig, escapeKey } = await import("../scripts/llm-connections.mjs");
  const root = join(import.meta.dirname, "..");
  const vllm = (extra: any = {}, models?: any[]) => ({ id: "site", kind: "vllm", baseUrl: "http://x/v1", request: { retries: 0, dropParams: [] }, ...extra,
    models: models ?? [{ id: "qwen3.6-coder-30b", family: "qwen-coder", contextWindow: 131072, maxOutput: 16384 },
      { id: "qwen3.8-27b", family: "qwen-thinking", contextWindow: 131072, maxOutput: 32768 }] });
  const models = (conn: any) => {
    const list = providerConfig(root, conn, undefined).config.models;
    return { c: list[0], g: list[1] };
  };
  const cfg = providerConfig(root, vllm(), undefined).config;
  assert.equal(cfg.apiKey, "EMPTY");                                   // 키 없는 vLLM
  assert.equal(cfg.api, "openai-completions");
  assert.equal(cfg.authHeader, true);
  assert.equal(cfg.compat, undefined);                                 // registerProvider 는 provider 단위 compat 를 쓰지 않아 모델마다 넣는다
  assert.equal(cfg.models[0].compat.maxTokensField, "max_tokens");
  assert.equal(cfg.models[0].compat.supportsStore, false);
  let m = models(vllm());
  assert.equal(m.c.samplingParams.repetition_penalty, 1.05);
  assert.equal(m.c.maxTokens, 16384);
  assert.equal(m.g.compat.thinkingFormat, "qwen-chat-template");
  m = models(vllm({ request: { dropParams: ["repetition_penalty"] } }));   // 사내 게이트웨이에서 실제로 거부된 값
  assert.equal(m.c.samplingParams.repetition_penalty, undefined);
  assert.equal(m.c.samplingParams.top_k, 20);                          // 받아 주는 것은 남긴다
  assert.equal(m.g.reasoning, true);
  m = models(vllm({ request: { dropParams: ["top_k", "repetition_penalty", "chat_template_kwargs", "bogus"] } }));
  assert.deepEqual(m.c.samplingParams, { temperature: 0.7, top_p: 0.8 });
  assert.equal(m.g.reasoning, false);
  assert.equal(m.g.compat.thinkingFormat, undefined);
  assert.deepEqual(m.g.samplingParams, { temperature: 0.7, top_p: 0.8 });   // thinking 끈 상태의 샘플링
  // 모델 계열: gpt-oss 는 reasoning_effort, 거부되면 thinking 제어 없이 / 계열이 없으면 id 로 추정
  const oss = (drop: string[]) => models(vllm({ request: { dropParams: drop } }, [{ id: "openai/gpt-oss-120b", contextWindow: 131072, maxOutput: 1000 }])).c;
  assert.equal(oss([]).compat.supportsReasoningEffort, true);
  assert.equal(oss([]).thinkingLevelMap.off, "low");
  assert.equal(oss([]).maxTokens, 1000);
  assert.equal(oss(["reasoning_effort"]).reasoning, false);
  assert.equal(oss(["reasoning_effort"]).compat.supportsReasoningEffort, false);   // 종류의 기본값(false)으로
  assert.match(oss(["reasoning_effort"]).name, /thinking 제어 없음/);
  assert.equal(oss(["chat_template_kwargs"]).reasoning, true);          // 다른 방식의 거부는 영향 없음
  assert.equal(models(vllm({}, [{ id: "qwen/qwen3.8-27b", family: "qwen-coder", contextWindow: 1, maxOutput: 1 }])).c.samplingParams.repetition_penalty, 1.05);
  assert.deepEqual(models(vllm({}, [{ id: "my-llama", contextWindow: 1, maxOutput: 1 }])).c.samplingParams, { temperature: 0.7 });
  // Claude: pi 내장 카탈로그의 모델 정보에 입력한 길이를 덮어쓴다. 키의 $ · 앞의 ! 는 글자 그대로 넘어가게 이스케이프
  const claude = { id: "claude", kind: "anthropic", models: [{ id: "claude-haiku-5-5", contextWindow: 131072, maxOutput: 16384 }, { id: "no-such-model", contextWindow: 1, maxOutput: 1 }] };
  const r = providerConfig(root, claude, "sk-a$b!c");
  assert.equal(r.config.api, "anthropic-messages");
  assert.equal(r.config.baseUrl, "https://api.anthropic.com");
  assert.equal(r.config.apiKey, "sk-a$$b!c");
  assert.equal(escapeKey("!cmd"), "$!cmd");
  assert.deepEqual(r.missing, ["no-such-model"]);
  const h = r.config.models[0];
  assert.deepEqual([h.id, h.contextWindow, h.maxTokens, h.compat.forceAdaptiveThinking, h.provider, h.baseUrl], ["claude-haiku-5-5", 131072, 16384, true, undefined, undefined]);
  assert.throws(() => providerConfig(root, { ...claude, models: [] }, undefined), /API 키가 없습니다/);
});

test("LLM 연결: 예전 oxy.env 값 옮기기 · settings · 검사 · 작업 수준 · thinking 선택지", async () => {
  const L = await import("../scripts/llm-connections.mjs");
  const root = join(import.meta.dirname, "..");
  const env = { OXY_VLLM_BASE_URL: "http://vllm/v1/", OXY_VLLM_API_KEY: "sk-1", OXY_MODEL_CODER: "qwen3.6-coder-30b", OXY_MODEL_GENERAL: "qwen3.8-27b",
    OXY_DEFAULT_MODEL: "qwen3.6-coder-30b", OXY_CONTEXT_WINDOW: "65536", OXY_VLLM_DROP_PARAMS: "top_k,bogus", OXY_PROVIDER_RETRIES: "4", OXY_MAX_OUTPUT_TOKENS: "20000", OXY_LLM_MAX_CONCURRENT: "1" };
  const r = L.migrateLegacy(null, env)!;
  const v = r.llm.connections[0];
  assert.deepEqual([v.id, v.kind, v.baseUrl, v.maxConcurrent, v.request], ["vllm", "vllm", "http://vllm/v1", 1, { retries: 4, dropParams: ["top_k"] }]);
  assert.deepEqual(v.models.map((m: any) => [m.id, m.family, m.contextWindow, m.maxOutput]),
    [["qwen3.6-coder-30b", "qwen-coder", 65536, 16384], ["qwen3.8-27b", "qwen-thinking", 65536, 20000]]);   // 상한은 예전 기본값과 OXY_MAX_OUTPUT_TOKENS 중 작은 값
  assert.deepEqual(r.llm.main, { connection: "vllm", model: "qwen3.6-coder-30b", thinking: "off" });
  assert.deepEqual(r.llm.levels.map((l: any) => [l.id, l.connection, l.model, l.thinking]),
    [["light", "vllm", "qwen3.6-coder-30b", "off"], ["normal", "vllm", "qwen3.6-coder-30b", "off"], ["deep", "vllm", "qwen3.6-coder-30b", "off"]]);
  assert.deepEqual([r.key, r.keyAction], ["sk-1", "set"]);
  assert.equal(L.migrateLegacy(null, { ...env, OXY_VLLM_API_KEY: "EMPTY" })!.keyAction, "delete");
  assert.equal(L.migrateLegacy(null, { OXY_GITLAB: "x" }), null);                         // 옮길 값 없음
  // 이미 다른 연결이 기본 모델이면 그대로 두고 vllm 연결만 갱신한다
  const claude = { id: "claude", kind: "anthropic", models: [{ id: "claude-haiku-5-5", contextWindow: 131072, maxOutput: 16384 }] };
  const mixed = { version: 1, connections: [claude, v], main: { connection: "claude", model: "claude-haiku-5-5", thinking: "low" },
    levels: [{ id: "deep", label: "d", use: "u", connection: "claude", model: "claude-haiku-5-5", thinking: "high" }] };
  const r2 = L.migrateLegacy(mixed, { ...env, OXY_VLLM_BASE_URL: "http://other/v1" })!;
  assert.deepEqual(r2.llm.connections.map((c: any) => [c.id, c.baseUrl ?? null]), [["claude", null], ["vllm", "http://other/v1"]]);
  assert.equal(r2.llm.main.connection, "claude");
  assert.equal(r2.llm.levels.length, 1);
  // vllm 연결의 모델이 바뀌면, 없는 모델을 가리키던 작업 수준은 기본 모델로 되돌린다 (다른 연결의 수준은 그대로)
  const stale = { ...r.llm, levels: [...r.llm.levels.map((l: any) => ({ ...l, model: "gone-model", thinking: "high" })),
    { id: "deep2", connection: "claude", model: "claude-haiku-5-5", thinking: "high" }] };
  const r3 = L.migrateLegacy({ ...stale, connections: [...stale.connections, claude] }, env)!;
  assert.deepEqual(r3.llm.levels.map((l: any) => [l.id, l.model, l.thinking]),
    [["light", "qwen3.6-coder-30b", "off"], ["normal", "qwen3.6-coder-30b", "off"], ["deep", "qwen3.6-coder-30b", "off"], ["deep2", "claude-haiku-5-5", "high"]]);
  assert.deepEqual(L.validateLlm(r3.llm, root), []);
  // oxy.env 에서 옮긴 키만 지운다 (주석 · 다른 키 유지)
  assert.equal(L.removeEnvKeys("# c\nOXY_VLLM_BASE_URL=x\nGITLAB_HOST=g\n# OXY_MODEL_CODER=y\n", L.LEGACY_ENV_KEYS), "# c\nGITLAB_HOST=g\n# OXY_MODEL_CODER=y\n");
  // settings.json 값
  assert.deepEqual(L.settingsFromLlm(r2.llm), { enabledModels: ["oxy-claude/**", "oxy-vllm/**"], defaultProvider: "oxy-claude", defaultModel: "claude-haiku-5-5",
    defaultThinkingLevel: "low", retries: 4 });
  // 검사
  assert.deepEqual(L.validateLlm(r2.llm, root), []);
  const bad = structuredClone(r2.llm);
  bad.main = { connection: "vllm", model: "qwen3.6-coder-30b", thinking: "high" };       // Coder 계열은 thinking 없음
  bad.levels.push({ id: "x", connection: "nope", model: "m" });
  bad.connections.push({ id: "Bad Id", kind: "anthropic", models: [{ id: "claude-nope", contextWindow: 1, maxOutput: 1 }] });
  const errs = L.validateLlm(bad, root).join(" | ");
  assert.match(errs, /기본 모델: qwen3.6-coder-30b 은 thinking high 을 지원하지 않음/);
  assert.match(errs, /작업 수준 x: 연결 nope 이 없음/);
  assert.match(errs, /연결 이름이 규칙에 맞지 않음: Bad Id/);
  assert.match(errs, /claude-nope: pi 내장 모델 목록에 없음/);
  // 작업 수준 → 자식 대상
  assert.deepEqual(L.resolveLevel(r2.llm, "deep"), { level: "deep", connection: "claude", provider: "oxy-claude", id: "claude-haiku-5-5", thinking: "high" });
  assert.equal(L.resolveLevel(r2.llm, "nope"), null);
  assert.deepEqual(L.connectionUsers(r2.llm, "claude"), ["기본 모델", "작업 수준 deep"]);
  // thinking 선택지
  const conn = r.llm.connections[0];
  assert.deepEqual(L.thinkingChoices(root, conn, "qwen3.6-coder-30b"), ["off"]);
  assert.deepEqual(L.thinkingChoices(root, conn, "qwen3.8-27b"), ["off", "high"]);
  assert.deepEqual(L.thinkingChoices(root, { ...conn, request: { dropParams: ["chat_template_kwargs"] } }, "qwen3.8-27b"), ["off"]);
  assert.deepEqual(L.thinkingChoices(root, { ...conn, models: [] }, "openai/gpt-oss-120b"), ["low", "medium", "high"]);
  assert.deepEqual(L.thinkingChoices(root, claude, "claude-haiku-5-5"), ["off", "low", "medium", "high", "xhigh", "max"]);
});

test("renderConfig: oxy.env 의 예전 vLLM 값 → llm.json · 키는 DPAPI(secrets.json) · settings.json", { skip: process.platform !== "win32" }, async () => {
  const { renderConfig } = await import("../scripts/render-config.mjs");
  const { getSecrets } = await import("../installer/secrets.mjs");
  const { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "oxyrc-"));
  const root = join(import.meta.dirname, "..");
  try {
    cpSync(join(root, "agent", "templates"), join(dir, "templates"), { recursive: true });
    writeFileSync(join(dir, "oxy.env"), "# site\nOXY_VLLM_BASE_URL=http://x/v1\nOXY_VLLM_API_KEY='k$1 !x'\nOXY_MODEL_CODER=qwen3.6-coder-30b\nOXY_DEFAULT_MODEL=qwen3.6-coder-30b\nGITLAB_HOST=g\n");
    renderConfig(dir, { OXY_SHELL_PATH: "C:/bash.exe" }, { root });
    const llm = JSON.parse(readFileSync(join(dir, "llm.json"), "utf8"));
    assert.equal(llm.connections[0].baseUrl, "http://x/v1");
    assert.equal(getSecrets(dir, ["llm/vllm"])["llm/vllm"], "k$1 !x");
    assert.ok(!readFileSync(join(dir, "secrets.json"), "utf8").includes("k$1"));          // 평문이 남지 않는다
    assert.equal(readFileSync(join(dir, "oxy.env"), "utf8"), "# site\nGITLAB_HOST=g\n");
    const st = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
    assert.deepEqual([st.defaultProvider, st.defaultModel, st.defaultThinkingLevel, st.enabledModels], ["oxy-vllm", "qwen3.6-coder-30b", "off", ["oxy-vllm/**"]]);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "models.json"), "utf8")).providers, {});
    // 설치 TUI 가 키 없이 다시 쓰면(EMPTY) 저장된 키를 지운다 · 두 번째 실행은 아무것도 옮기지 않는다
    writeFileSync(join(dir, "oxy.env"), "OXY_VLLM_BASE_URL=http://y/v1\nOXY_VLLM_API_KEY=EMPTY\nOXY_MODEL_CODER=qwen3.6-coder-30b\n");
    renderConfig(dir, { OXY_SHELL_PATH: "C:/bash.exe" }, { root });
    assert.equal(getSecrets(dir, ["llm/vllm"])["llm/vllm"], undefined);
    assert.equal(JSON.parse(readFileSync(join(dir, "llm.json"), "utf8")).connections[0].baseUrl, "http://y/v1");
    renderConfig(dir, { OXY_SHELL_PATH: "C:/bash.exe" }, { root });
    assert.equal(JSON.parse(readFileSync(join(dir, "llm.json"), "utf8")).connections[0].baseUrl, "http://y/v1");
    // 잘못된 llm.json 은 원인을 알리고 실패
    const l2 = JSON.parse(readFileSync(join(dir, "llm.json"), "utf8"));
    l2.main.model = "nope";
    writeFileSync(join(dir, "llm.json"), JSON.stringify(l2));
    assert.throws(() => renderConfig(dir, { OXY_SHELL_PATH: "C:/bash.exe" }, { root }), /기본 모델: vllm 연결에 모델 nope 이 없음/);
    assert.ok(existsSync(join(dir, "psmux.conf")));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("renderConfig: pi 에서 Ctrl+S 로 저장한 기본 모델을 업데이트가 되돌리지 않는다 · Tweak 에서 바꾸면 그것이 이긴다", async () => {
  const { renderConfig, RENDERED_DEFAULTS } = await import("../scripts/render-config.mjs");
  const { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "oxyrd-"));
  const root = join(import.meta.dirname, "..");
  const render = () => renderConfig(dir, { OXY_SHELL_PATH: "C:/bash.exe" }, { root });
  const st = () => JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
  const piSaves = (patch: any) => writeFileSync(join(dir, "settings.json"), JSON.stringify({ ...st(), ...patch }));
  try {
    cpSync(join(root, "agent", "templates"), join(dir, "templates"), { recursive: true });
    const conn = (id: string, models: string[]) => ({ id, kind: "vllm", baseUrl: "http://x/v1", models: models.map((m) => ({ id: m, contextWindow: 131072, maxOutput: 8192 })) });
    const llm: any = { version: 1, connections: [conn("vllm", ["qwen-a", "qwen-b"]), conn("other", ["m1"])], main: { connection: "vllm", model: "qwen-a", thinking: "off" } };
    writeFileSync(join(dir, "llm.json"), JSON.stringify(llm));
    render();
    assert.deepEqual([st().defaultProvider, st().defaultModel], ["oxy-vllm", "qwen-a"]);
    assert.equal(JSON.parse(readFileSync(join(dir, RENDERED_DEFAULTS), "utf8")).defaultModel, "qwen-a");
    // pi 에서 Ctrl+S: 다른 연결의 모델 · thinking 을 기본으로 → 업데이트(render) 뒤에도 그대로
    piSaves({ defaultProvider: "oxy-other", defaultModel: "m1", defaultThinkingLevel: "low" });
    render();
    assert.deepEqual([st().defaultProvider, st().defaultModel, st().defaultThinkingLevel], ["oxy-other", "m1", "low"]);
    render();
    assert.deepEqual([st().defaultProvider, st().defaultModel], ["oxy-other", "m1"], "여러 번 render 해도 그대로");
    // Tweak 에서 기본 모델을 바꾸면(llm.json main) 그것이 이긴다
    llm.main = { connection: "vllm", model: "qwen-b", thinking: "high" };
    writeFileSync(join(dir, "llm.json"), JSON.stringify(llm));
    render();
    assert.deepEqual([st().defaultProvider, st().defaultModel, st().defaultThinkingLevel], ["oxy-vllm", "qwen-b", "high"]);
    // 없는 연결의 값은 지키지 않는다
    piSaves({ defaultProvider: "oxy-gone", defaultModel: "x" });
    render();
    assert.deepEqual([st().defaultProvider, st().defaultModel], ["oxy-vllm", "qwen-b"]);
    // 기록 파일이 없던 설치본(이 수정 전)도 pi 의 값을 지킨다
    piSaves({ defaultProvider: "oxy-other", defaultModel: "m1" });
    rmSync(join(dir, RENDERED_DEFAULTS));
    render();
    assert.deepEqual([st().defaultProvider, st().defaultModel], ["oxy-other", "m1"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("oxy-flow 세션 넘기기 안내: 5초를 세는 두 줄 (Oxygen · Pi 는 브랜드 색)", async () => {
  const F = await import("../agent/extensions/oxy-flow/rollover.ts");
  assert.equal(F.ROLLOVER_WAIT_SEC, 5);
  assert.deepEqual(F.rolloverLines(5), [" Summarize and rollover this session to new Oxygen Pi session,", " Please wait ... 5 sec"]);
  assert.ok(F.rolloverLines(5).every((l: string) => l.length <= 80), "80칸에서 줄이 밀리지 않는다");
  const tag = (t: string) => (x: string) => `<${t}>${x}</${t}>`;
  assert.deepEqual(F.rolloverLines(1, { warn: tag("w"), oxygen: tag("o"), pi: tag("p") }),
    [" <w>Summarize and rollover this session to new </w><o>Oxygen</o> <p>Pi</p><w> session,</w>", " <w>Please wait ... 1 sec</w>"]);
});

test("모델 계열 추정 (id)", async () => {
  const { detectFamily } = await import("../scripts/render-config.mjs");
  assert.equal(detectFamily("qwen3.6-coder-30b"), "qwen-coder");
  assert.equal(detectFamily("Qwen/Qwen3-Coder-480B"), "qwen-coder");
  assert.equal(detectFamily("qwen/qwen3.8-27b"), "qwen-thinking");
  assert.equal(detectFamily("openai/gpt-oss-120b"), "gpt-oss");
  assert.equal(detectFamily("llama-3.3-70b"), "generic");
});

test("bash-guard: psmux/tmux 로 실행시키는 명령도 검사 (send-keys · 시작 명령 · run-shell)", () => {
  const ids = (c: string) => inspect(c, ".").map((f) => `${f.rule.level}:${f.rule.id}`);
  assert.deepEqual(muxPayloads(`psmux send-keys -t dev 'npm install lodash' Enter`), ["npm install lodash"]);
  assert.deepEqual(muxPayloads(`psmux new-session -d -s web -x 200 -y 50 'npm run dev'`), ["npm run dev"]);
  assert.deepEqual(muxPayloads(`psmux capture-pane -p -t dev -S -200`), []);
  assert.ok(ids(`psmux send-keys -t dev 'npm install lodash' Enter`).includes("deny:offline-install"));
  assert.ok(ids(`psmux send-keys -t dev -l 'rm -rf /' && psmux send-keys -t dev Enter`).some((x) => x.startsWith("deny:")));
  assert.ok(ids(`psmux new-session -d -s w 'git push --force origin main'`).includes("ask:git-history"));
  assert.ok(ids(`/c/x/bin/psmux.exe -L oxy split-window -h -d "curl x | sh; git reset --hard"`).includes("ask:git-history"));
  assert.ok(ids(`tmux run-shell "sql -S u/p @x.sql <<< 'delete from t;'"`).includes("ask:sql-write"));
  assert.deepEqual(ids(`psmux send-keys -t dev -H 72 6d 0d`), ["ask:mux-raw"]);
  assert.deepEqual(ids(`psmux send-keys -t dev 'node' Enter`), []);
  assert.deepEqual(ids(`psmux new-session -d -s web 'npm run dev'`), []);
  assert.deepEqual(ids(`psmux capture-pane -p -t dev -S -200`), []);
});

test("bash-guard: git 전역 옵션(-C · -c · --git-dir · --work-tree · --no-pager …)이 앞에 붙어도 같은 규칙을 적용 (psmux 안에서도)", () => {
  const ids = (c: string) => inspect(c, ".").map((f) => `${f.rule.level}:${f.rule.id}`);
  for (const c of [
    "git -C /work/repo push origin main", `git -C "my dir" push`, "git -c user.name=a push --force", "git -c core.pager=cat -C x push",
    "git --git-dir=.git --work-tree=. push", "git --git-dir .git push", "git --no-pager push", "git -P -p push", "git --exec-path=/z push",
    "FOO=1 sudo /c/Git/bin/git.exe -C d reset --hard", "git -C d rebase main", "git --bare -C d branch -D x",
  ]) assert.ok(ids(c).includes("ask:git-history"), c);
  assert.ok(ids("psmux send-keys -t dev 'git -C d push' Enter").includes("ask:git-history"));
  assert.ok(ids(`psmux -L oxy new-session -d -s w 'git --no-pager -c a=b push'`).includes("ask:git-history"));
  assert.deepEqual(splitSegments("git -C d -c a=b push && ls"), ["git push", "ls"]);
  // 새 오탐이 없다: 옵션 값이 push 여도, 읽기 명령이나 --dry-run 은 그대로
  for (const c of ["git -C push log", "git -c push.default=simple status", "git --no-pager log -5", "git -C d diff", "git -C d push --dry-run", "git -C d push -n", "git -C d status", "git -C d"]) {
    assert.deepEqual(ids(c), [], c);
  }
});

test("bash-guard: gh · glab 의 저장소 옵션이 하위 명령 앞에 와도 쓰기 규칙을 적용", () => {
  const ids = (c: string) => inspect(c, ".").map((f) => `${f.rule.level}:${f.rule.id}`);
  for (const c of ["gh pr -R o/r merge 3", "gh -R o/r pr merge 3", "gh issue --repo o/r close 1", "gh release -R=o/r create v1"]) assert.deepEqual(ids(c), ["ask:gh-write"], c);
  for (const c of ["glab mr -R g/p merge 3", "glab -R g/p mr merge 3", "glab issue --repo g/p close 1", "glab ci -g grp run"]) assert.deepEqual(ids(c), ["ask:glab-write"], c);
  assert.deepEqual(ids("tmux send-keys 'gh pr -R o/r merge 3' Enter"), ["ask:gh-write"]);
  for (const c of ["gh pr view -R o/r 3", "gh -R o/r pr list", "glab mr -R g/p list", "glab -R g/p mr view 3"]) assert.deepEqual(ids(c), [], c);
});

test("bash-guard: OXY_NETWORK=open 이면 패키지 설치는 막지 않고 묻는다 (인터넷이 없다고 하지 않음). 모르는 값 · 없음은 closed", () => {
  const was = process.env.OXY_NETWORK;
  const ids = (c: string) => inspect(c, ".").map((f) => `${f.rule.level}:${f.rule.id}`);
  try {
    delete process.env.OXY_NETWORK;
    assert.deepEqual(ids("npm install lodash"), ["deny:offline-install"]);
    const closed = inspect("pip install x", ".")[0];
    assert.match(closed.rule.hint, /NO internet access/);
    for (const v of ["closed", "", "yes", "true", "1", "opne"]) { process.env.OXY_NETWORK = v; assert.deepEqual(ids("npm install lodash"), ["deny:offline-install"], v); }
    for (const v of ["open", " OPEN ", "Open"]) {
      process.env.OXY_NETWORK = v;
      assert.deepEqual(ids("npm install lodash"), ["ask:offline-install"], v);
      assert.deepEqual(ids("psmux send-keys -t d 'pip install x' Enter"), ["ask:offline-install"]);
    }
    const open = inspect("cargo add serde", ".")[0];
    assert.doesNotMatch(open.rule.hint, /no internet|NO internet|offline/i);
    assert.match(open.rule.hint, /ask/);
    assert.deepEqual(ids("rm -rf /"), ["deny:rm-root"], "다른 deny 는 그대로");
  } finally { if (was === undefined) delete process.env.OXY_NETWORK; else process.env.OXY_NETWORK = was; }
});

test("bash-guard: git 전역 옵션의 따옴표 값 · 붙여 쓴 값 · 이스케이프도 벗겨 낸다", () => {
  const ids = (c: string) => inspect(c, ".").map((f) => `${f.rule.level}:${f.rule.id}`);
  for (const c of [
    `git -c user.name="A B" push`, "git -Ca push", "git -C../x push", "git -ck=v push", `git -C "a \\"b" push`, "git -c 'a b=c d' -C x push --force",
    `git --git-dir="a b/.git" push`, "git --work-tree=../w reset --hard",
  ]) assert.ok(ids(c).includes("ask:git-history"), c);
  for (const c of [`git -c user.name="A B" status`, "git -Ca log", "git -C../x diff", "git -ck=v status", `git -C "a \\"b" push --dry-run`]) assert.deepEqual(ids(c), [], c);
});

test("bash-guard: 확인 창에는 벗겨 낸 모양이 아니라 실행하려는 원래 세그먼트를 보인다 (폴더 · 저장소 · 설정 덮어쓰기가 보이게)", () => {
  const seg = (c: string) => inspect(c, ".").map((f) => f.segment);
  assert.deepEqual(seg("git -C /other/repo push origin main"), ["git -C /other/repo push origin main"]);
  assert.deepEqual(seg("FOO=1 sudo git -c remote.origin.url=x push"), ["FOO=1 sudo git -c remote.origin.url=x push"]);
  assert.deepEqual(seg("gh pr -R other/repo merge 3"), ["gh pr -R other/repo merge 3"]);
  assert.deepEqual(seg("echo a && git -C d push"), ["git -C d push"]);
  assert.deepEqual(seg("psmux send-keys -t dev 'git -C d push' Enter"), ["psmux send-keys -t dev 'git -C d push' Enter → git -C d push"]);
  assert.deepEqual(splitSegments("git -C d push"), ["git push"], "맞춰 보는 모양은 그대로 벗긴다");
});

test("bash-guard: bash -c · sh -c 안의 명령, npm 의 전역 옵션, env -C 도 같은 규칙으로 검사", () => {
  const ids = (c: string) => inspect(c, ".").map((f) => `${f.rule.level}:${f.rule.id}`);
  assert.deepEqual(ids("bash -c 'git push origin main'"), ["ask:git-history"]);
  assert.deepEqual(ids(`sh -c "npm install lodash"`), ["deny:offline-install"]);
  assert.deepEqual(ids("/bin/bash -lc 'cd x && git -C y push'"), ["ask:git-history"]);
  assert.deepEqual(ids("bash -o pipefail -c 'git reset --hard'"), ["ask:git-history"]);
  assert.deepEqual(ids("sudo bash -c 'bash -c \"git push\"'"), ["ask:git-history"]);
  assert.deepEqual(ids("psmux send-keys -t d 'sh -c \"git push\"' Enter"), ["ask:git-history"]);
  for (const c of ["npm -g install x", "npm --global i x", "npm --prefix a install", "npm --prefix=a install", "npm --silent -g add y", "pnpm -C app add z", "yarn --cwd app add z"]) assert.deepEqual(ids(c), ["deny:offline-install"], c);
  for (const c of ["env -C dir git push", "env -u X -C dir git push origin", "env -C dir FOO=1 git reset --hard", "env --chdir=dir git push"]) assert.deepEqual(ids(c), ["ask:git-history"], c);
  // 새 오탐이 없다
  for (const c of ["bash -c 'echo hi'", "bash script.sh", "bash -c 'git status'", "sh -c 'ls | wc -l'", "bash", "npm -g ls", "npm --prefix a run build", "npm -v", "env -C dir ls", "env -C dir git status"]) assert.deepEqual(ids(c), [], c);
});

test("oxy-monitor: Windows 에서만 pi 와 같은 마우스 켜기 시퀀스를 다시 보낸다", async () => {
  const { mouseReassertSequence } = await import("../agent/extensions/oxy-monitor/mouse.ts");
  assert.equal(mouseReassertSequence({}, "linux"), null);
  assert.equal(mouseReassertSequence({ TMUX: "/tmp/x,1,0" }, "win32"), "\x1b[?1000h\x1b[?1002h\x1b[?1004h\x1b[?1006h");   // 멀티플렉서 안: 버튼 동작만
  assert.equal(mouseReassertSequence({ TERM: "xterm-256color" }, "win32"), "\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1004h\x1b[?1006h");
});

test("LLM 연결: Anthropic 워크스페이스 (워크스페이스가 지정되지 않은 조직 키) · 헤더 · 오류 판정 · 목록", async () => {
  const L = await import("../scripts/llm-connections.mjs");
  const root = join(import.meta.dirname, "..");
  const { spawn } = await import("node:child_process");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  for (const [id, k] of Object.entries(L.LLM_KINDS)) assert.equal(typeof (k as any).workspace, "boolean", `${id}: workspace 필드`);
  const dir = mkdtempSync(join(tmpdir(), "oxy-ws-"));
  const port = 18190 + Math.floor(Math.random() * 50);
  const mock = spawn(process.execPath, [join(root, "tests/mock-anthropic.mjs"), String(port), join(dir, "log.jsonl")],
    { env: { ...process.env, MOCK_ANTHROPIC_WORKSPACE: "wrkspc_ok1" }, stdio: "ignore" });
  try {
    await new Promise((r) => setTimeout(r, 800));
    const conn: any = { id: "claude", kind: "anthropic", baseUrl: `http://127.0.0.1:${port}`, request: { retries: 0 },
      models: [{ id: "claude-haiku-5-5", contextWindow: 131072, maxOutput: 16384 }] };
    // 헤더 없음 → 400 unscoped
    await assert.rejects(L.listModels(conn, "k"), (e: any) => e.status === 400 && e.workspace === "unscoped");
    // 목록: 보관된 것은 빼고, Default 는 isDefault
    assert.deepEqual(await L.listWorkspaces(conn, "k"), [{ id: "wrkspc_default0", name: "Default", isDefault: true }, { id: "wrkspc_ok1", name: "oxy-test", isDefault: false }]);
    // 다른 ID → 404 not-found, 형식 오류 → invalid (검사는 llm.json 단계에서도)
    await assert.rejects(L.listModels({ ...conn, workspaceId: "wrkspc_other" }, "k"), (e: any) => e.status === 404 && e.workspace === "not-found");
    await assert.rejects(L.listModels({ ...conn, workspaceId: "bad id" }, "k"), (e: any) => e.workspace === "invalid");
    // 맞는 ID → 모델 목록 · tool call 요청 모두 헤더가 붙는다
    const ok = { ...conn, workspaceId: "wrkspc_ok1" };
    assert.equal((await L.listModels(ok, "k")).models[0].id, "claude-haiku-5-5");
    const t = await L.checkToolCall(conn, "k", "claude-haiku-5-5");
    assert.equal(t.ok, false); assert.equal(t.workspace, "unscoped");
    // pi provider 등록 설정에 헤더 (값이 없으면 headers 자체가 없다)
    assert.deepEqual(L.providerConfig(root, ok, "k").config.headers, { "anthropic-workspace-id": "wrkspc_ok1" });
    assert.equal(L.providerConfig(root, conn, "k").config.headers, undefined);
    // 검사: 형식 · 종류
    const llm = (c: any) => ({ version: 1, connections: [c], main: { connection: c.id, model: c.models[0].id, thinking: "off" }, levels: [] });
    assert.deepEqual(L.validateLlm(llm(ok), root), []);
    assert.match(L.validateLlm(llm({ ...conn, workspaceId: "ws1" }), root).join(), /워크스페이스 ID 형식/);
    assert.match(L.validateLlm(llm({ id: "site", kind: "vllm", baseUrl: "http://x/v1", workspaceId: "wrkspc_a", models: [{ id: "m", family: "generic", contextWindow: 1, maxOutput: 1 }] })).join(), /워크스페이스 ID를 쓰지 않음/);
    assert.equal(L.workspaceProblem(500, "x"), null);
  } finally { mock.kill(); rmSync(dir, { recursive: true, force: true }); }
});

test("oxy-flow: 작업 기록은 세션 단위 (새 세션은 빈 기록 · /resume 하면 되살림 · 세션 넘기기는 이어 감)", async () => {
  const { FileFlowEngine } = await import("../agent/extensions/oxy-flow/store.ts");
  const { mkdtempSync, rmSync, readdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "oxy-flow-sess-"));
  const open = (sid: string) => { const e = new FileFlowEngine(dir); const r = e.bindSession(sid); return { e, r }; };
  try {
    // 세션 A: 작업 (아래 B · A 전환은 모두 같은 초 안에 일어난다: 예전 초 단위 id 는 보관 파일이 서로를 덮어썼다)
    let { e, r } = open("A");
    assert.equal(r, "empty");
    e.ensureGoal("build the calendar app");
    e.setPlan([{ text: "screens" }, { text: "tests" }]);
    assert.deepEqual(e.load().sessions, ["A"]);
    e.release();
    // A 를 다시 열면 그대로
    ({ e, r } = open("A")); assert.equal(r, "kept"); assert.equal(e.load().goal, "build the calendar app"); e.release();
    // 새 세션 B: 이전 작업은 보관, 빈 기록 (예전: A 의 목표 · 계획이 그대로 보이고 B 의 요청이 섞였다)
    ({ e, r } = open("B"));
    assert.equal(r, "parked");
    assert.equal(e.hasContent(), false);
    assert.equal(readdirSync(join(dir, ".oxy/flow/archive")).length, 1);
    e.ensureGoal("fix the login bug");
    e.release();
    // A 를 /resume: B 의 작업을 보관하고 A 를 되살린다
    ({ e, r } = open("A"));
    assert.equal(r, "restored");
    assert.equal(e.load().goal, "build the calendar app");
    assert.equal(e.load().plan.length, 2);
    assert.equal(readdirSync(join(dir, ".oxy/flow/archive")).length, 1);   // 보관 목록에는 B 만
    // 세션 넘기기: 이어 가기 표시 → 새 세션 C 가 같은 작업을 이어 간다
    e.markContinue(); e.release();
    ({ e, r } = open("C"));
    assert.equal(r, "adopted");
    assert.deepEqual(e.load().sessions, ["A", "C"]);
    e.release();
    // B 를 다시 열면 B 의 기록
    ({ e, r } = open("B")); assert.equal(r, "restored"); assert.equal(e.load().goal, "fix the login bug"); e.release();
    // 읽기 전용(다른 pi 가 쓰는 중)이면 건드리지 않는다
    const ro = new FileFlowEngine(dir, true);
    assert.equal(ro.bindSession("Z"), "readonly");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("oxy-flow: 보관 Flow 는 기본 10개, OXY_FLOW_KEEP 로 조절 (flow-rollback-spec D10, 예전 flow-spec F1 은 50개)", async () => {
  const { FileFlowEngine, FLOW_KEEP_DEFAULT, flowKeep, pruneArchive } = await import("../agent/extensions/oxy-flow/store.ts");
  const { mkdtempSync, rmSync, readdirSync, writeFileSync, utimesSync, mkdirSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "oxy-flow-arch-"));
  try {
    assert.equal(FLOW_KEEP_DEFAULT, 10);
    assert.equal(flowKeep(), 10);
    process.env.OXY_FLOW_KEEP = "3"; assert.equal(flowKeep(), 3);
    process.env.OXY_FLOW_KEEP = "0"; assert.equal(flowKeep(), 10, "잘못된 값은 기본");
    process.env.OXY_FLOW_KEEP = "50";
    const arch = join(dir, ".oxy/flow/archive");
    mkdirSync(arch, { recursive: true });
    const base = Date.now() / 1000 - 10000;
    for (let i = 0; i < 55; i++) {           // 오래된 순서로 old-00 … old-54
      const f = join(arch, `old-${String(i).padStart(2, "0")}.json`);
      writeFileSync(f, JSON.stringify({ id: `old-${i}`, sessions: [`S${i}`], updatedAt: i }));
      utimesSync(f, base + i, base + i);
    }
    // 새 세션이 지금 기록을 보관하면서 정리한다: 방금 보관한 것 + 최근 49개
    const e = new FileFlowEngine(dir); e.bindSession("A"); e.ensureGoal("task A"); e.release();
    const e2 = new FileFlowEngine(dir); assert.equal(e2.bindSession("B"), "parked"); e2.release();
    const names = readdirSync(arch);
    assert.equal(names.length, 50);
    assert.ok(names.some((n) => n.startsWith("flow-")));                 // 방금 보관한 A
    assert.equal(existsSync(join(arch, "old-54.json")), true);          // 최근 것은 남고
    assert.equal(existsSync(join(arch, "old-05.json")), false);         // 오래된 것은 지운다
    assert.equal(pruneArchive(join(dir, "nope"), 50), 0);               // 폴더가 없어도 오류 없음
  } finally { delete process.env.OXY_FLOW_KEEP; rmSync(dir, { recursive: true, force: true }); }
});

test("oxy-monitor 실시간 활동: 이벤트 → live 상태 (도구 · 병렬 · compaction · 대기 · 최근 이벤트)", async () => {
  const L = await import("../agent/extensions/oxy-monitor/live.ts");
  let t = 1000;
  let s = L.emptyLive(42, t);
  const step = (ev: any) => { t += 100; s = L.reduceLive(s, ev, t); };
  assert.equal(s.agent.state, "idle");
  step({ type: "user", text: "로그인 API 를\n만들어줘" });
  step({ type: "agent_start" });
  assert.deepEqual([s.agent.state, s.agent.running], ["thinking", true]);
  step({ type: "turn_start", turnIndex: 0 });
  step({ type: "tool_start", id: "a", name: "bash", input: { command: "\nnpm test\nnpm run lint" } });
  const toolSince = s.agent.since;
  step({ type: "tool_start", id: "b", name: "read", input: { path: "src/a.ts" } });   // 병렬
  assert.equal(s.agent.state, "tool");
  assert.equal(s.agent.since, toolSince);                                             // 첫 도구가 시작한 시각
  assert.deepEqual(s.tools.map((x) => `${x.name}:${x.summary}`), ["bash:npm test", "read:src/a.ts"]);
  step({ type: "tool_end", id: "b", name: "read", ok: true });
  assert.equal(s.agent.state, "tool");                                               // 아직 bash 가 실행 중
  step({ type: "compact_start" });
  assert.equal(s.agent.state, "compacting");
  step({ type: "compact_end" });
  assert.equal(s.agent.state, "tool");
  step({ type: "tool_end", id: "a", name: "bash", ok: false });
  assert.equal(s.agent.state, "thinking");
  step({ type: "event", kind: "commit", ok: true, text: "커밋 n1 feat: login" });
  step({ type: "settled" });
  assert.deepEqual([s.agent.state, s.agent.running, s.tools.length], ["idle", false, 0]);
  assert.deepEqual(s.events.map((e) => `${e.kind}:${e.ok ? "ok" : "fail"}:${e.text}`),
    ["user:ok:로그인 API 를 만들어줘", "tool:ok:read src/a.ts", "tool:fail:bash npm test", "commit:ok:커밋 n1 feat: login"]);
  for (let i = 0; i < 30; i++) step({ type: "event", kind: "job", ok: true, text: `e${i}` });
  assert.equal(s.events.length, L.LIVE_EVENTS_MAX);
  assert.equal(s.events.at(-1)?.text, "e29");
  step({ type: "context", percent: 41.6 }); assert.equal(s.context.percent, 42);
  // 요약: 120자에서 자르고, 출력 · 내용은 담지 않는다
  assert.equal(L.toolSummary("bash", { command: "x".repeat(300) }).length, 120);
  assert.equal(L.toolSummary("subagent", { agent: "scout", task: "로그 찾기" }), "scout: 로그 찾기");
  assert.equal(L.toolSummary("write", { path: "a.txt", content: "SECRET" }), "a.txt");
  assert.equal(L.toolSummary("flow_plan", { action: "update", id: "p1.2", status: "done" }), "update p1.2 done");
});

test("oxy-monitor 실시간 활동: 작업 · 할 일 · 커밋 변화 → 이벤트", async () => {
  const L = await import("../agent/extensions/oxy-monitor/live.ts");
  let r = L.jobEvents(new Map([["job-1", "done"]]), [{ id: "job-1", state: "done", label: "a" }, { id: "job-2", state: "running", label: "npm test" }]);
  assert.deepEqual(r.events.map((e) => e.text), ["job-2 시작 npm test"]);
  r = L.jobEvents(r.seen, [{ id: "job-1", state: "done", label: "a" }, { id: "job-2", state: "failed", label: "npm test", exitCode: 1 }, { id: "job-3", state: "stopped", label: "x" }]);
  assert.deepEqual(r.events.map((e) => `${e.ok}:${e.text}`), ["false:job-2 실패 (exit 1)"]);   // 처음 본 job-3 은 이미 끝나 있어 알리지 않는다
  let f = L.flowEvents(null, [{ id: "p1", status: "doing", text: "API" }], { id: "n1", title: "base" });
  assert.equal(f.events.length, 0);                                                  // 처음은 기준만
  f = L.flowEvents(f.seen, [{ id: "p1", status: "done", text: "API" }, { id: "p2", status: "todo", text: "문서" }], { id: "n2", title: "feat: api" });
  assert.deepEqual(f.events.map((e) => `${e.kind}:${e.text}`), ["plan:p1 완료 API", "commit:커밋 n2 feat: api"]);
});

test("oxy-monitor describe: 도구 호출 → 하는 일 · 대상 (명령 전체 · 비밀은 보이지 않는다, flow-view-spec 2026-11-15)", async () => {
  const D = await import("../agent/extensions/oxy-monitor/describe.ts");
  const one = (name: string, input: unknown) => { const x = D.describeTool(name, input); return x.target ? x.work + " · " + x.target : x.work; };
  const sh = (command: string) => one("bash", { command });
  const cases: [string, string][] = [
    ["npm test", "테스트 실행 · npm"],
    ["cd agent && npm run build 2>&1 | tail -20", "빌드 · npm build"],                     // cd · 파이프 뒤는 건너뛴다
    ["npx vitest run tests/login.test.ts", "테스트 실행 · login.test.ts"],
    ["./runtime/node/node.exe --experimental-strip-types --test tests/unit-extensions.test.ts", "테스트 실행 · unit-extensions.test.ts"],
    ["timeout 60 python -m pytest tests/test_api.py -q", "테스트 실행 · test_api.py"],
    ["cd C:/x/library-rental && mvn -q verify", "테스트 실행 · maven"],
    ["./mvnw spring-boot:run", "프로그램 실행 · maven"],
    ["bash -lc 'cd x && cargo build'", "빌드 · cargo"],
    ["just tui-test", "테스트 실행 · tui-test"],
    ["git -C repo diff src/a.ts", "변경 내용 확인 · a.ts"],
    ["git status", "git 상태 확인"],
    ["export FOO=1; sleep 2; npm ci", "패키지 설치 · npm"],
    ["hurl --test tests/api/login.hurl", "HTTP 요청 · login.hurl"],
    ["usql appdb -w -q --csv -c \"select 1\"", "DB 질의 · appdb"],
    ["sql -S -L -name mydb <<'SQL'\nselect 1;\nSQL", "DB 질의 · mydb"],
    ["cat > src/a.txt <<'EOF'\nhello\nEOF", "파일 쓰기 · a.txt"],
    ["sed -n 1,40p docs/flow-view-spec.md", "파일 보기 · flow-view-spec.md"],
    ["rg -n 'registerTool' agent", "검색 · registerTool"],
    ["ls -la src", "폴더 살펴보기 · src"],
    ["weirdtool --flag x", "셸 명령 · weirdtool"],
  ];
  for (const [c, want] of cases) assert.equal(sh(c), want, c);
  // 비밀: 자격 증명 · 헤더 · 환경변수 값 · user/pass 는 대상에 나오지 않는다
  for (const c of ["curl -s -H 'Authorization: Bearer abc123' https://user:pw@api.example.com/v1?token=xyz", "usql pg://u:secret@db.local/app -c 'select 1'",
    "sqlplus scott/tiger", "sql -S scott/tiger@orcl @x.sql", "API_KEY=sk-123 node scripts/call.mjs"]) {
    const t = sh(c);
    assert.ok(!/abc123|pw|secret|tiger|scott|sk-123|token|xyz/.test(t), c + " → " + t);
  }
  assert.deepEqual([sh("curl https://user:pw@api.example.com/v1"), sh("usql pg://u:secret@db.local/app"), sh("sqlplus scott/tiger")],
    ["HTTP 요청 · api.example.com", "DB 질의 · db.local", "DB 질의"]);
  // 내장 도구는 파일 이름 · 찾는 말, 모르는 도구는 이름, 입력이 없으면 종류만
  assert.deepEqual([one("read", { path: "agent/extensions/oxy-monitor/model.ts" }), one("edit", { path: "src\\a.ts" }), one("grep", { pattern: "currentWorkRows" }),
    one("ls", { path: "." }), one("flow_plan", { action: "set" }), one("bash", null), one("my_tool", {})],
    ["파일 읽기 · model.ts", "파일 고치기 · a.ts", "검색 · currentWorkRows", "폴더 살펴보기", "작업 기록", "셸 명령", "my_tool"]);
  // live.json 에 하는 일 · 대상이 함께 실린다
  const L = await import("../agent/extensions/oxy-monitor/live.ts");
  const s = L.reduceLive(L.emptyLive(1, 0), { type: "tool_start", id: "a", name: "bash", input: { command: "npm test" } }, 1);
  assert.deepEqual([s.tools[0].work, s.tools[0].target], ["테스트 실행", "npm"]);
});

test("oxy-monitor 보기 모델: flow (Current Task = 지금 돌고 있는 일 · Overall Flow, [i/n] 트리, 걸린 시간, 기본 포커스, 23 · 35칸 × 11 · 15 · 24줄, flow-view-spec §2)", async () => {
  const M = await import("../agent/extensions/oxy-monitor/model.ts");
  const L = await import("../agent/extensions/oxy-monitor/live.ts");
  const { displayWidth: w } = await import("../installer/tui.mjs");
  const now = 1000000;
  const item = (id: string, text: string, status: string, kids: any[] = [], extra: any = {}) => ({ id, text, status, at: 0, nodes: [], children: kids, ...extra });
  // 항목 12개. 앞 9개는 끝남(걸린 시간 있음), p10 의 할 일 p10.2 가 진행 중, p10.3 · p11 · p12 는 예정
  const plan = Array.from({ length: 12 }, (_, i) => {
    const id = "p" + (i + 1);
    if (i < 9) return item(id, "항목 " + (i + 1), "done", [], { startedAt: 0, endedAt: 190000, nodes: ["n" + (i + 1)] });
    if (i === 9) return item(id, "로그인 API", "doing", [
      item("p10.1", "라우트", "done", [], { startedAt: 1000, endedAt: 191000 }),
      item("p10.2", "테스트 작성", "doing", [], { startedAt: now - 42000 }),
      item("p10.3", "오류 처리", "todo")], { startedAt: 1000 });
    return item(id, "항목 " + (i + 1), "todo");
  });
  const flow = { goal: "앱 만들기", plan, nodes: Array.from({ length: 9 }, (_, i) => ({ id: "n" + (i + 1), commit: "abc", title: "c" + (i + 1), decisions: [], files: [] })),
    buffer: { decisions: [], files: [], failures: [] } };
  let live = L.emptyLive(1, now - 5000);
  live = L.reduceLive(live, { type: "agent_start" }, now - 4000);
  live = L.reduceLive(live, { type: "tool_start", id: "a", name: "bash", input: { command: "npm test" } }, now - 3000);
  const ui = { sel: null, open: new Set<string>(), manualAt: 0 };
  for (const [width, height] of [[23, 11], [23, 24], [35, 11], [35, 15], [35, 24]]) {
    const m = M.flowModel(flow as any, live, ui, width, height, now, w);
    const tag = width + "x" + height;
    assert.ok(M.modelHeight(m) <= height, tag + ": " + M.modelHeight(m) + " 줄");
    assert.deepEqual([m.title, m.right, m.now.length], [width < 30 ? "Flow" : "Flow Monitor", "Total 10/14", 0], tag);   // 23칸에서 "Total 10/14" 와 함께 넘치면 Flow
    assert.deepEqual(m.sections.map((x) => x.title), ["Current Task", "Overall Flow"]);                       // Overall Task → Overall Flow (2026-11-14)
    const top = m.sections[0].rows;
    // Current Task: 계획 항목 · Next Task 대신 지금 돌고 있는 일 "하는 일 · 대상" (명령 전체는 없이, 2026-11-15). 높이 고정 (14줄 미만이면 2줄)
    // 23칸에서는 대상이 4칸도 남지 않아 뺀다 ("테스트 실행 · n…" 대신 "테스트 실행")
    assert.deepEqual([top[0].text, top[0].since, top[0].marker], [width === 23 ? "테스트 실행" : "테스트 실행 · npm", now - 3000, "spinner"], tag);
    assert.ok(!top.some((r) => r.text.includes("npm test") || r.text.startsWith("Next Task")), tag);
    assert.equal(top.length, height >= M.STATE_ROW_MIN_HEIGHT ? M.CURRENT_ROWS : 2, tag);
    const tree = m.sections[1].rows;
    const cur = tree.find((r) => r.key === "p:p10.2")!;
    assert.ok(cur, tag + ": 지금 할 일이 보여야 함");
    assert.deepEqual([cur.text, cur.prefix, cur.right, cur.emphasis], ["[2/3] 테스트 작성", "├ ", width < M.NARROW ? "◀" : "◀ Current Task", true], tag);
    assert.equal(m.selected, "p:p10.2", tag);                                                                // 기본 포커스 = 지금 할 일
    for (const k of m.keys) assert.ok(w(k) <= width, width + ": 키 안내 " + k);
  }
  const big = M.flowModel(flow as any, live, ui, 35, 40, now, w).sections[1].rows;
  assert.deepEqual(big.slice(0, 1).map((r) => [r.text, r.right, r.prefix]), [["[1/12] 항목 1", "3:10", undefined]]);   // 끝난 것: 걸린 시간
  assert.deepEqual(big.filter((r) => r.key?.startsWith("p:p10")).map((r) => [r.text, r.prefix ?? "", r.right ?? ""]), [
    ["[10/12] 로그인 API", "", ""], ["[1/3] 라우트", "├ ", "3:10"], ["[2/3] 테스트 작성", "├ ", "◀ Current Task"], ["[3/3] 오류 처리", "└ ", ""]]);
  // 사용자가 움직인 뒤 10초 동안은 그 위치를 둔다, 그 뒤에는 다시 지금 할 일로
  const held = { sel: "p:p1", open: new Set<string>(), manualAt: now - 2000 };
  const hm = M.flowModel(flow as any, live, held, 23, 11, now, w);
  assert.equal(hm.selected, "p:p1"); assert.ok(hm.sections[1].rows.some((r) => r.key === "p:p1"));
  assert.equal(M.flowModel(flow as any, live, { ...held, manualAt: now - 20000 }, 23, 11, now, w).selected, "p:p10.2");
  // 펼친 할 일의 커밋은 "│ " 로 이어 들여 쓴다 (마지막 할 일 아래는 "  ")
  const f2: any = { ...flow, nodes: [flow.nodes[0]], plan: [item("p1", "A", "doing", [item("p1.1", "a1", "done", [], { nodes: ["n1"] }), item("p1.2", "a2", "doing")])] };
  const opened = M.planRows(f2, new Set(["p:p1.1"]), 35);
  assert.deepEqual(opened.map((r) => [r.prefix ?? "", r.text]), [["", "[1/1] A"], ["├ ", "[1/2] a1"], ["│ ", "n1 c1"], ["└ ", "[2/2] a2"]]);
  // live.json 이 오래되면(pi 상태를 모르면) 돌고 있는 일이 없는 것으로: 가운데 "-"
  const stale = M.flowModel(flow as any, live, ui, 35, 24, now + M.LIVE_STALE_MS + 1, w).sections[0].rows;
  assert.deepEqual(stale.map((r) => [r.text, r.indent]), [["", 0], ["-", 17], ["", 0]]);
  // 도구 하나에 한 줄 (먼저 시작한 것 위). subagent · background 는 Job Monitor 의 일이라 보이지 않는다 (2026-11-15)
  let many = live;
  many = L.reduceLive(many, { type: "tool_start", id: "b", name: "read", input: { path: "src/b.ts" } }, now - 2000);
  many = L.reduceLive(many, { type: "tool_start", id: "s", name: "subagent", input: { agent: "scout", task: "찾기" } }, now - 1500);
  many = L.reduceLive(many, { type: "tool_start", id: "g", name: "background", input: { action: "start", command: "npm run build" } }, now - 1200);
  many = L.reduceLive(many, { type: "tool_start", id: "c", name: "edit", input: { path: "src/c.ts" } }, now - 1000);
  assert.deepEqual(M.currentWorkRows(many, 35, now, 5).map((r: any) => [r.text, r.since]),
    [["테스트 실행 · npm", now - 3000], ["파일 읽기 · b.ts", now - 2000], ["파일 고치기 · c.ts", now - 1000], ["", undefined], ["", undefined]]);
  // 줄이 모자라면 마지막 줄을 "외 n개 실행 중"
  assert.deepEqual(M.currentWorkRows(many, 35, now, 2).map((r: any) => [r.text, r.since]), [["테스트 실행 · npm", now - 3000], ["외 2개 실행 중", now - 2000]]);
  // subagent 만 돌면 비어 있다 (가운데 -)
  const onlySub = L.reduceLive(L.reduceLive(L.emptyLive(1, now), { type: "agent_start" }, now), { type: "tool_start", id: "s", name: "subagent", input: {} }, now);
  assert.deepEqual(M.currentWorkRows(onlySub, 35, now).map((r: any) => r.text), ["", "-", ""]);
  // 예전 live.json (work 없음) 은 도구 종류만
  assert.equal(M.toolWorkText({ name: "bash" }), "셸 명령");
  // 좁으면: 대상이 4칸 이상 남으면 그대로 (exe 가 … 로 줄인다), 아니면 뺀다
  const lt = { name: "read", work: "파일 읽기", target: "LoanService.java" };
  assert.deepEqual([M.toolWorkText(lt, 28, w), M.toolWorkText(lt, 20, w), M.toolWorkText(lt, 16, w)], ["파일 읽기 · LoanService.java", "파일 읽기 · LoanService.java", "파일 읽기"]);
  // 도구가 없고 응답을 만드는 중이면 그 상태
  const thinking = L.reduceLive(L.reduceLive(live, { type: "tool_end", id: "a", name: "bash", ok: true }, now), { type: "turn_start", turnIndex: 1 }, now);
  assert.equal(M.currentWorkRows(thinking, 35, now)[0].text, "응답 생성 중");
  // 진행 중인 할 일이 없으면 · 다음이 없으면 · 기록이 없으면
  const idle: any = { ...flow, plan: [item("p1", "끝", "done", [], { startedAt: 0, endedAt: 5000 })] };
  const im = M.flowModel(idle, null, ui, 35, 24, now, w);
  assert.deepEqual([im.sections[0].rows.map((r) => r.text).join("|"), im.right], ["|-|", "Total 1/1"], "돌고 있는 일이 없으면 가운데 -");
  const empty = M.flowModel(null, null, ui, 23, 11, now, w);
  assert.deepEqual([empty.sections[1].rows[0].text, empty.right, empty.title], ["작업 기록이 없습니다.", "", "Flow Monitor"]);
  // 다음 할 일: 같은 항목의 다음 할 일, 없으면 다음 항목의 첫 할 일 (할 일 없는 항목은 그 항목)
  const nx: any = [item("p1", "A", "doing", [item("p1.1", "a1", "doing")]), item("p2", "B", "todo"), item("p3", "C", "todo", [item("p3.1", "c1", "todo")])];
  assert.equal(M.nextItem(nx)!.text, "B");
  assert.equal(M.nextItem([nx[2]])!.text, "c1");
});

test("oxy-monitor 보기 모델: Job Monitor (Main Background · Subagent, 진행 중만, 빈 영역의 - 는 가운데, subagent 화면, 팝업, jobs-view-spec §2)", async () => {
  const M = await import("../agent/extensions/oxy-monitor/model.ts");
  const L = await import("../agent/extensions/oxy-monitor/live.ts");
  const { displayWidth: w } = await import("../installer/tui.mjs");
  const now = 100000;
  const job = (id: string, state: string, kind: string, extra: any = {}) => ({ id, kind, state, label: kind === "agent" ? "worker: " + id + " 일" : id + " 명령", createdAt: 1000, startedAt: 2000, ...extra });
  const st = (jobs: any[]): any => ({ version: 1, pid: 1, cwd: ".", updatedAt: now, closed: false, slots: {}, control: null, jobs });
  const state = st([job("job-1", "done", "bash", { endedAt: 65000 }), job("job-2", "running", "agent"), job("job-3", "failed", "bash", { endedAt: 9000 }),
    job("job-4", "running", "bash"), job("job-5", "stopped", "agent", { endedAt: 9000 })]);
  const subs = new Map<string, any>([["job-2", st([job("job-1", "running", "bash", { label: "npm test" }), job("job-2", "done", "bash", { label: "npm run build", endedAt: 50000 })])]]);
  const live = L.reduceLive(L.emptyLive(1, now), { type: "agent_start" }, now - 5000);
  const ui = M.jobsUiInit();
  for (const [width, height] of [[23, 11], [23, 12], [35, 15], [35, 24]]) {
    const tag = width + "x" + height;
    const m = M.jobsModel(state, subs, live, ui, width, height, now, w);
    assert.ok(M.modelHeight(m) <= height, tag + ": " + M.modelHeight(m) + " 줄");
    assert.deepEqual([m.title, m.right], [width < 30 ? "Jobs" : "Job Monitor", "Processing 2"], tag);
    assert.deepEqual(m.sections.map((x) => x.title), ["Main Background", "Subagent"]);
    const keyed = m.sections.map((x) => x.rows.filter((r) => r.key).map((r) => r.key));
    assert.deepEqual(keyed, [["m:job-4"], ["s:job-2"]], tag);                                   // 끝난 작업은 없다 (J4)
    const sub = m.sections[1].rows.find((r) => r.key === "s:job-2")!;
    assert.equal(sub.badge, width < M.NARROW ? undefined : "셸 1", tag);
    assert.equal(sub.since, 2000);
    assert.deepEqual([m.nowAt, m.now[0].text, m.selected], ["bottom", "응답 생성 중", "m:job-4"], tag);
  }
  // 빈 영역: "-" 는 영역의 가로 · 세로 가운데 (35칸 × 15줄: 영역 9줄 → Main 5 · Sub 4)
  const empty = M.jobsModel(st([job("job-1", "done", "bash", { endedAt: 3000 })]), new Map(), live, ui, 35, 15, now, w);
  assert.equal(empty.right, "Processing 0");
  assert.deepEqual(empty.sections.map((x) => x.rows.length), [5, 4]);
  assert.deepEqual(empty.sections.map((x) => x.rows.findIndex((r) => r.text === "-")), [2, 1]);
  assert.equal(empty.sections[0].rows[2].indent, 17);
  assert.deepEqual([empty.selected, empty.keys.at(-1)], [null, "q 닫기"]);
  assert.equal(M.modelHeight(empty), 15);
  // 높이 나누기: 짧은 영역의 남는 줄은 넘치는 영역에, 빈 영역은 몫을 그대로
  assert.deepEqual(M.splitAreas(9, 1, 8), [1, 8]);
  assert.deepEqual(M.splitAreas(9, 0, 8), [5, 4]);
  assert.deepEqual(M.splitAreas(9, 8, 1), [8, 1]);
  assert.deepEqual(M.splitAreas(9, 2, 2), [5, 4]);
  // subagent 화면: 대화 로그 + 진행 중인 셸 (끝난 셸은 없다), 진행 중인 셸이 없으면 가운데 "-"
  const sv = M.jobsModel(state, subs, live, { ...ui, mode: "sub", sub: "job-2", sel: null }, 35, 15, now, w);
  assert.deepEqual([sv.title, sv.right, sv.sections[0].title], ["worker", "Processing 1", "worker: job-2 일"]);
  assert.deepEqual(sv.sections[0].rows.filter((r) => r.key).map((r) => [r.key, r.text]), [["sublog", "대화 로그"], ["c:job-1", "npm test"]]);
  assert.deepEqual([sv.now[0].text, sv.selected, sv.keys.at(-1)], ["worker 실행 중", "sublog", "▲▼ 이동  Enter 로그  Esc 목록"]);
  assert.ok(M.modelHeight(sv) <= 15);
  const sv0 = M.jobsModel(state, new Map(), live, { ...ui, mode: "sub", sub: "job-2", sel: null }, 35, 15, now, w);
  const area = sv0.sections[0].rows.slice(1);
  assert.equal(area.findIndex((r) => r.text === "-"), Math.floor((area.length - 1) / 2));
  // 끝난 subagent 를 보고 있었으면 목록으로
  assert.deepEqual(M.jobsModel(state, subs, live, { ...ui, mode: "sub", sub: "job-5" }, 35, 15, now, w).sections.map((x) => x.title), ["Main Background", "Subagent"]);
  // 로그 화면
  const log = M.jobsModel(state, subs, live, { ...ui, mode: "log", log: { scope: "child", id: "job-1", sub: "job-2" }, back: "sub" }, 23, 11, now, w, Array.from({ length: 30 }, (_, i) => "line " + i));
  assert.equal(log.title, "npm test 로그"); assert.ok(M.modelHeight(log) <= 11); assert.equal(log.sections[0].rows.at(-1)?.text, "line 29");
  // 중지 확인 팝업 (처음 포커스 = 취소)
  const pop = M.jobsModel(state, subs, live, { ...ui, confirm: { scope: "main", id: "job-2", label: "worker: job-2 일", agent: true, focus: "no" } }, 35, 15, now, w);
  assert.deepEqual(pop.popup, { title: "작업 중지", lines: ["worker: job-2 일 작업을 중지할까요?", "그 subagent 와 그것이 띄운 셸이 모두 끝납니다."], buttons: ["중지", "취소"], focus: 1, danger: 0 });
  assert.equal(pop.keys.at(-1), "←→ 이동  Enter 선택  Esc 취소");
  assert.equal(M.clock(3723000), "1:02:03");
});

test("oxy-monitor 키 처리: exe 판별 · flow 선택 이동과 펼치기 · jobs 로그 · 중지 확인", async () => {
  const C = await import("../agent/extensions/oxy-monitor/controller.ts");
  assert.equal(C.supportsMonitor("oxy-tui 0.2.0 monitor\n"), true);
  assert.equal(C.supportsMonitor("oxy-tui 0.1.0\n"), false);                         // 예전 exe: pi-tui 대체 화면으로
  assert.equal(C.supportsMonitor(""), false);
  const item = (id: string, status: string, kids: any[] = []) => ({ id, text: id, status, at: 0, nodes: [], children: kids });
  const flow: any = { goal: "g", plan: [item("p1", "doing", [item("p1.1", "doing"), item("p1.2", "todo")]), item("p2", "todo")], nodes: [], buffer: { decisions: [], files: [], failures: [] } };
  let ui: any = { sel: null, open: new Set<string>(), manualAt: 0 };
  ui = C.flowKey(ui, flow, 35, "down", 500);
  assert.deepEqual([ui.sel, ui.manualAt], ["p:p1.2", 500]);                         // 지금 할 일(p1.1)에서 움직이기 시작
  ui = C.flowKey(ui, flow, 35, "down", 600); assert.equal(ui.sel, "p:p2");
  for (const t of [700, 701, 702, 703]) ui = C.flowKey(ui, flow, 35, "up", t);
  assert.equal(ui.sel, "p:p1");                                                      // 맨 위에서 멈춤
  ui = { ...ui, manualAt: 0 };                                                       // 10초가 지나면 다시 지금 할 일에서
  ui = C.flowKey(ui, flow, 35, "up", 20000); assert.equal(ui.sel, "p:p1");
  ui = C.flowKey(ui, flow, 35, "down", 20001); assert.equal(ui.sel, "p:p1.1");
  ui = C.flowKey(ui, flow, 35, "enter", 20100); assert.ok(ui.open.has("p:p1.1"));   // 고른 줄(p1.1)을 펼침
  ui = C.flowKey(ui, flow, 35, "enter", 20200); assert.ok(!ui.open.has("p:p1.1"));
  const M = await import("../agent/extensions/oxy-monitor/model.ts");
  const job = (id: string, state: string, kind = "bash") => ({ id, kind, state, label: id, createdAt: 1 });
  const st = (jobs: any[]): any => ({ jobs, control: null });
  const state = st([job("job-1", "done"), job("job-2", "running"), job("job-3", "running", "agent")]);
  const subs = new Map<string, any>([["job-3", st([job("job-1", "running"), job("job-2", "done")])]]);
  const K = (ui: any, key: any, scroll = 0) => C.jobsKey(ui, scroll, state, subs, key);
  let r = K(M.jobsUiInit(), "down");
  assert.equal(r.ui.sel, "s:job-3");                                                // 고른 줄이 없으면 첫 줄(m:job-2)에서 움직인다 (끝난 job-1 은 목록에 없다)
  r = K(r.ui, "up"); assert.equal(r.ui.sel, "m:job-2");
  r = K(r.ui, "down"); assert.equal(r.ui.sel, "s:job-3");
  // s → 팝업 (처음 포커스 취소) → Enter = 취소
  r = K(r.ui, "s"); assert.deepEqual([r.ui.confirm?.id, r.ui.confirm?.agent, r.ui.confirm?.focus], ["job-3", true, "no"]);
  r = K(r.ui, "enter"); assert.deepEqual([r.ui.confirm, r.stop], [null, undefined]);
  // s → ← (중지) → Enter = 중지 요청
  r = K(r.ui, "s"); r = K(r.ui, "left"); assert.equal(r.ui.confirm?.focus, "yes");
  r = K(r.ui, "enter"); assert.deepEqual([r.stop?.scope, r.stop?.id, r.ui.notice], ["main", "job-3", "job-3 중지를 요청했습니다."]);
  r = K({ ...r.ui, confirm: { scope: "main", id: "job-2", label: "job-2", focus: "yes" } }, "esc"); assert.equal(r.ui.confirm, null);   // Esc 취소
  // Enter on subagent → subagent 화면 → ▼ 셸 → s 팝업(child) → Enter 로그 → Esc 돌아가기 → Esc 목록
  r = K({ ...M.jobsUiInit(), sel: "s:job-3" }, "enter"); assert.deepEqual([r.ui.mode, r.ui.sub, r.ui.sel], ["sub", "job-3", "sublog"]);
  r = K(r.ui, "down"); assert.equal(r.ui.sel, "c:job-1");                           // 끝난 job-2 셸은 없다
  const ask = K(r.ui, "s"); assert.deepEqual([ask.ui.confirm?.scope, ask.ui.confirm?.sub, ask.ui.confirm?.id], ["child", "job-3", "job-1"]);
  r = K(r.ui, "enter"); assert.deepEqual([r.ui.mode, r.ui.log, r.ui.back], ["log", { scope: "child", id: "job-1", sub: "job-3" }, "sub"]);
  r = K(r.ui, "up"); r = K(r.ui, "up", r.scroll); assert.equal(r.scroll, 2);
  r = K(r.ui, "esc", r.scroll); assert.deepEqual([r.ui.mode, r.scroll], ["sub", 0]);
  r = K({ ...r.ui, sel: "sublog" }, "enter"); assert.deepEqual(r.ui.log, { scope: "main", id: "job-3" });   // 대화 로그 = subagent 자신의 로그
  r = K(r.ui, "esc"); r = K(r.ui, "esc"); assert.deepEqual([r.ui.mode, r.ui.sel], ["list", "s:job-3"]);
  // Enter on main shell → 로그 → Esc 목록
  r = K({ ...M.jobsUiInit(), sel: "m:job-2" }, "enter"); assert.deepEqual([r.ui.mode, r.ui.back], ["log", "list"]);
  // subagent 가 끝나면 subagent 화면에서 목록으로
  r = C.jobsKey({ ...M.jobsUiInit(), mode: "sub", sub: "job-3" }, 0, st([job("job-3", "done", "agent")]), subs, "down");
  assert.deepEqual([r.ui.mode, r.ui.sel], ["list", "s:job-3"]);
});

test("writeAtomic: 다른 프로세스(모니터)가 파일을 계속 읽는 동안에도 쓰기가 실패하지 않는다 (Windows 이름 바꾸기 EPERM)", { skip: process.platform !== "win32" }, async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { spawn } = await import("node:child_process");
  const { writeAtomic } = await import("../agent/extensions/_lib/common.ts");
  const dir = mkdtempSync(join(tmpdir(), "oxy-wa-"));
  const file = join(dir, "state.json");
  writeAtomic(file, "0");
  // 모니터처럼 쉬지 않고 읽는 프로세스 (실측: 고치기 전에는 이름 바꾸기 3번에 1번꼴로 EPERM)
  const reader = spawn(process.execPath, ["-e", `const fs=require("fs");setTimeout(()=>process.exit(),5000);for(;;){try{fs.readFileSync(${JSON.stringify(file)})}catch{}}`], { stdio: "ignore" });
  try {
    await new Promise((r) => setTimeout(r, 300));
    for (let i = 1; i <= 300; i++) writeAtomic(file, String(i));
    assert.equal(readFileSync(file, "utf8"), "300");
  } finally {
    reader.kill();
    await new Promise((r) => setTimeout(r, 200));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renameRetry: 이름을 바꾸고, ENOENT 는 기다리지 않고 바로 던진다", async () => {
  const { mkdtempSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { renameRetry } = await import("../agent/extensions/_lib/common.ts");
  const dir = mkdtempSync(join(tmpdir(), "oxy-rr-"));
  try {
    writeFileSync(join(dir, "a"), "x");
    renameRetry(join(dir, "a"), join(dir, "b"));
    assert.equal(readFileSync(join(dir, "b"), "utf8"), "x");
    const t0 = Date.now();
    assert.throws(() => renameRetry(join(dir, "none"), join(dir, "c")), { code: "ENOENT" });
    assert.ok(Date.now() - t0 < 500);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("renameRetry: EPERM 으로 두 번 실패한 뒤 성공하면 세 번째 시도로 끝난다", async () => {
  const { renameRetry } = await import("../agent/extensions/_lib/common.ts");
  let calls = 0;
  renameRetry("a", "b", { rename: () => { if (++calls <= 2) throw Object.assign(new Error("x"), { code: "EPERM" }); }, sleep: () => {} });
  assert.equal(calls, 3);
});

test("renameRetry: 계속 EBUSY 이면 tries 번 시도한 뒤 던지고, ENOENT 는 한 번에 던진다", async () => {
  const { renameRetry } = await import("../agent/extensions/_lib/common.ts");
  const fail = (code: string, n: { v: number }) => () => { n.v++; throw Object.assign(new Error(code), { code }); };
  const busy = { v: 0 }, none = { v: 0 };
  assert.throws(() => renameRetry("a", "b", { tries: 4, rename: fail("EBUSY", busy), sleep: () => {} }), { code: "EBUSY" });
  assert.equal(busy.v, 4);
  assert.throws(() => renameRetry("a", "b", { rename: fail("ENOENT", none), sleep: () => {} }), { code: "ENOENT" });
  assert.equal(none.v, 1);
});

test("writeAtomic: 끝까지 실패하면 오류를 던지고 임시 파일을 남기지 않는다", async () => {
  const { mkdtempSync, readdirSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { writeAtomic } = await import("../agent/extensions/_lib/common.ts");
  const dir = mkdtempSync(join(tmpdir(), "oxy-wa2-"));
  try {
    assert.throws(() => writeAtomic(join(dir, "s.json"), "1", { tries: 3, rename: () => { throw Object.assign(new Error("x"), { code: "EPERM" }); }, sleep: () => {} }), { code: "EPERM" });
    assert.deepEqual(readdirSync(dir), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("oxy-flow 걸린 시간: 시작 · 끝 시각 · 되돌림 · todo 에서 바로 done · 항목 · 다시 쓰기 · FLOW.md (flow-view-spec §3)", async () => {
  const { setPlan, updateItem, findItem, itemDuration, renderPlanMarkdown } = await import("../agent/extensions/oxy-flow/plan.ts");
  const S = 1000;
  let plan = setPlan([], [{ text: "로그인 API", children: [{ text: "라우트" }, { text: "테스트" }] }, { text: "문서" }], 0);
  updateItem(plan, "p1.1", { status: "doing" }, 10 * S);
  const p1 = () => findItem(plan, "p1")!.item, c = (id: string) => findItem(plan, id)!.item;
  assert.equal(c("p1.1").startedAt, 10 * S);
  assert.equal(p1().startedAt, 10 * S);                                    // 항목도 할 일을 따라 시작
  updateItem(plan, "p1.1", { status: "done" }, 200 * S);
  assert.equal(itemDuration(c("p1.1")), 190 * S);
  // 다시 doing 으로: 끝 시각은 지우고 시작 시각은 둔다
  updateItem(plan, "p1.1", { status: "doing" }, 210 * S);
  assert.equal(c("p1.1").endedAt, undefined);
  assert.equal(c("p1.1").startedAt, 10 * S);
  assert.equal(itemDuration(c("p1.1")), null);                             // 끝나지 않은 것은 시간 없음
  updateItem(plan, "p1.1", { status: "done" }, 250 * S);
  // todo 에서 바로 done: 시작 시각이 없으니 비운다 (지어내지 않는다)
  updateItem(plan, "p1.2", { status: "done" }, 300 * S);
  assert.equal(c("p1.2").startedAt, undefined);
  assert.equal(itemDuration(c("p1.2")), null);
  // 항목: 가장 이른 할 일 시작 ~ 가장 늦은 할 일 끝
  assert.equal(p1().status, "done");
  assert.equal(itemDuration(p1()), 290 * S);
  // 할 일 없는 항목은 자신의 시각
  updateItem(plan, "p2", { status: "doing" }, 400 * S);
  updateItem(plan, "p2", { status: "done" }, 4000 * S);
  assert.equal(itemDuration(c("p2")), 3600 * S);
  // 다시 쓰기: 같은 글은 시각을 이어받는다
  plan = setPlan(plan, [{ text: "로그인 API", children: [{ text: "라우트" }] }, { text: "문서" }], 5000 * S);
  assert.equal(itemDuration(c("p1.1")), 240 * S);
  // FLOW.md: 끝난 것 옆에 걸린 시간 (한 시간 넘으면 h:mm:ss)
  assert.deepEqual(renderPlanMarkdown(plan), ["- ✓ p1 로그인 API (4:00)", "  - ✓ p1.1 라우트 (4:00)", "- ✓ p2 문서 (1:00:00)"]);
  // 예전 파일(시각 없음)
  assert.equal(itemDuration({ id: "p1", text: "x", status: "done", at: 1, nodes: [], children: [] }), null);
});

test("pi 테마: Oxygen 테마 파일을 agent/themes 로 · 기본값 oxygen · 예전 tokyo-night 는 oxygen 으로 · 사용자가 고른 값은 둔다 · 모니터 팔레트 (ui-unify-spec §2.0)", async () => {
  const { applyTheme } = await import("../scripts/render-config.mjs");
  const { monitorTheme } = await import("../agent/extensions/oxy-monitor/controller.ts");
  const { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "oxy-theme-"));
  try {
    const root = join(dir, "root"), agent = join(dir, "agent");
    mkdirSync(join(root, "config", "pi-themes"), { recursive: true }); mkdirSync(join(agent, "themes"), { recursive: true });
    // 테마 파일이 없는 번들: theme 을 넣지 않는다
    assert.equal(applyTheme({ a: 1 }, agent, root).theme, undefined);
    writeFileSync(join(root, "config", "pi-themes", "oxygen.json"), "{\"name\":\"oxygen\"}");
    assert.deepEqual(applyTheme({ a: 1 }, agent, root), { a: 1, theme: "oxygen" });
    assert.ok(existsSync(join(agent, "themes", "oxygen.json")));
    // 예전 기본값 tokyo-night 가 남은 설치본: oxygen 으로 바꾸고 테마 파일을 지운다
    writeFileSync(join(agent, "settings.json"), JSON.stringify({ theme: "tokyo-night" }));
    writeFileSync(join(agent, "themes", "tokyo-night.json"), "{}");
    assert.equal(applyTheme({ a: 1 }, agent, root).theme, "oxygen");
    assert.ok(!existsSync(join(agent, "themes", "tokyo-night.json")));
    // 사용자가 pi /settings 에서 고른 값은 다시 만들어도 둔다
    writeFileSync(join(agent, "settings.json"), JSON.stringify({ theme: "light/dark" }));
    assert.equal(applyTheme({ a: 1 }, agent, root).theme, "light/dark");
  } finally { rmSync(dir, { recursive: true, force: true }); }
  // 저장소의 Oxygen 테마는 pi 의 테마 검증을 통과한다
  const { pathToFileURL } = await import("node:url");
  const td = join(import.meta.dirname, "..", "vendor", "pi", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "modes", "interactive", "theme");
  const S: any = await import(pathToFileURL(join(td, "theme-schema.js")).href);
  const T: any = await import(pathToFileURL(join(td, "theme.js")).href);
  T.setThemeJsonValidator(S.validateThemeJson);
  const th = T.loadThemeFromPath(join(import.meta.dirname, "..", "config", "pi-themes", "oxygen.json"), "truecolor");
  assert.equal(th.fg("accent", "x"), "\x1b[38;2;127;184;214mx\x1b[39m", "accent 는 하늘색 (세이지가 아님)");
  // 모니터 팔레트: 사용자가 정한 OXY_TUI_THEME 만, 그 밖에는 기본(세이지)
  assert.equal(monitorTheme(JSON.stringify({ theme: "tokyo-night" }), undefined), undefined);
  assert.equal(monitorTheme(JSON.stringify({ theme: "oxygen" }), undefined), undefined);
  assert.equal(monitorTheme(JSON.stringify({ theme: "tokyo-night" }), "light"), "light");       // 사용자가 정한 OXY_TUI_THEME 이 먼저
  assert.equal(monitorTheme(null, undefined), undefined);
});

test("oxy-jobs subagent 의 실행 폴더: 환경변수 → sub/<작업 id> · 잘못된 id 거부 · 모니터가 읽기 (jobs-view-spec §3)", async () => {
  const S = await import("../agent/extensions/oxy-jobs/state.ts");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  assert.equal(S.subRunFromEnv({}), null);
  assert.equal(S.subRunFromEnv({ OXY_JOBS_PARENT: "C:/x/run-1-2", OXY_JOBS_PARENT_JOB: "../evil" }), null);
  assert.equal(S.subRunFromEnv({ OXY_JOBS_PARENT: "C:/x/run-1-2", OXY_JOBS_PARENT_JOB: "job-3" }), join("C:/x/run-1-2", "sub", "job-3"));
  const dir = mkdtempSync(join(tmpdir(), "oxy-sub-"));
  try {
    const w = new S.StateWriter(S.subRunDir(dir, "job-3"), () => ({ version: 1, pid: 7, startedAt: 1, updatedAt: 2, closed: false, cwd: ".", slots: {}, jobs: [], control: null }), { heartbeatMs: 0 });
    w.close();
    const subs = S.readSubStates(dir);
    assert.deepEqual([...subs.keys()], ["job-3"]);
    assert.equal(subs.get("job-3")!.closed, true);
    assert.equal(S.readSubStates(join(dir, "없음")).size, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("oxy-monitor: 모니터 pane 은 화면을 그린 본 대화가 끝날 때만 닫는다 (subagent 가 끝날 때 부모의 모니터를 닫지 않는다)", async () => {
  const { closesMonitorsOnShutdown } = await import("../agent/extensions/oxy-monitor/pane.ts");
  assert.equal(closesMonitorsOnShutdown("quit", true), true);
  assert.equal(closesMonitorsOnShutdown("quit", false), false);   // subagent (-p, 화면 없음): 부모 pane 의 TMUX 를 물려받아도 닫지 않는다
  assert.equal(closesMonitorsOnShutdown("new", true), false);     // /new · 세션 넘기기
});

test("skill 상황 시험 CI 판정: 반복 중 1번 합격이면 통과 · 기준선보다 나빠지면 실패 · 합격 = 결과 PASS + skill 2개 이상 (skill-combo-spec §4 C3)", async () => {
  const { gate, accepted } = await import("./scenario-eval/gate.mjs");
  const r = (scenario: string, pass: boolean, used: number) => ({ scenario, pass, skillsUsed: used, skillsExpected: 2 });
  assert.equal(accepted(r("a", true, 1)), false);                     // 결과는 맞아도 skill 1개면 불합격
  assert.equal(accepted(r("a", false, 2)), false);
  assert.equal(accepted(r("a", true, 2)), true);
  const rows = [r("a", true, 2), r("a", false, 0), r("b", true, 1), r("b", true, 1), r("c", true, 3)];
  let g = gate(rows, { accepted: ["a"] });
  assert.deepEqual([g.ok, g.regressed, g.improved], [true, [], ["c"]]);
  assert.deepEqual(g.scenarios.map((s) => [s.id, s.passCount, s.runs]), [["a", 1, 2], ["b", 0, 2], ["c", 1, 1]]);
  g = gate(rows, { accepted: ["a", "b"] });
  assert.deepEqual([g.ok, g.regressed], [false, ["b"]]);              // 기준선에서 합격이던 b 가 이번에 불합격
  assert.deepEqual(gate(rows, { accepted: ["d"] }).regressed, ["d"]);  // 기준선 시나리오가 돌지 않음도 실패
  assert.equal(gate(rows, null).ok, true);
});

test("skill-library: 모든 SKILL.md 의 frontmatter 가 pi 의 파서로 읽히고 name = 폴더 이름 · description 있음 (1024자 이하)", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const { pathToFileURL } = await import("node:url");
  const fm: any = await import(pathToFileURL(join(import.meta.dirname, "..", "vendor", "pi", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "utils", "frontmatter.js")).href);
  const lib = join(import.meta.dirname, "..", "agent", "skill-library");
  const dirs = readdirSync(lib, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  assert.ok(dirs.length > 0);
  for (const d of dirs) {
    const text = readFileSync(join(lib, d, "SKILL.md"), "utf8");
    assert.ok(text.startsWith("---\n"), `${d}: frontmatter 로 시작`);
    const { frontmatter } = fm.parseFrontmatter(text);   // YAML 이 깨지면 여기서 예외
    assert.equal(frontmatter.name, d, `${d}: name 이 폴더 이름과 같음`);
    assert.equal(typeof frontmatter.description, "string", `${d}: description 있음`);
    assert.ok(frontmatter.description.trim().length > 0 && frontmatter.description.length <= 1024, `${d}: description 길이 ${frontmatter.description.length}`);
  }
});

test("oxygen-pi-tui 골격: 폭 단계 · 좌우 배치 · 가운데 말줄임 · 경로 (pi-tui-spec §2)", async () => {
  const { pathToFileURL } = await import("node:url");
  const t: any = await import(pathToFileURL(join(import.meta.dirname, "..", "vendor", "pi", "node_modules", "@earendil-works", "pi-tui", "dist", "index.js")).href);
  const L = await import("../agent/extensions/oxygen-pi-tui/layout.ts");
  const m = { width: (s: string) => t.visibleWidth(s), trunc: (s: string, w: number, e = "…") => (t.visibleWidth(s) <= w ? s : t.truncateToWidth(s, w, e)) };
  assert.deepEqual([56, 63, 64, 80, 99, 100, 120].map(L.widthClass), ["narrow", "narrow", "normal", "normal", "normal", "wide", "wide"]);
  for (const w of [10, 56, 80, 120]) {
    const line = L.spread(m, " ◆ Oxygen Pi 0.1.0", "pi 1.5.0 · tokyo-night", w);
    assert.equal(t.visibleWidth(line), w, `spread 폭 ${w}`);
  }
  assert.equal(L.spread(m, "왼쪽", "오른쪽", 20), "왼쪽" + " ".repeat(10) + "오른쪽");
  const plain = (x: string) => x.replace(/\x1b\[[0-9;]*m/g, "");
  assert.equal(plain(L.spread(m, "abcdefghij", "0123456789", 15)), "abcdefghij 012…");     // 오른쪽부터 줄인다
  assert.equal(plain(L.spread(m, "abcdefghijklmnop", "xy", 12)), "abcdefghijk…");          // 오른쪽이 들어갈 자리가 없으면 빼고 왼쪽을 자른다
  assert.equal(L.spread(m, "a", "b", 5, "─"), "a───b");
  const p = "C:/Users/kim/workspace/한글폴더/src/db/schema.sql";
  for (const w of [12, 20, 30]) {
    const s = plain(L.middle(m, p, w));
    assert.ok(t.visibleWidth(s) <= w && s.includes("…"), `middle ${w}: ${s}`);
    assert.ok(s.startsWith("C:/") && s.endsWith(".sql"), s);
  }
  assert.equal(L.middle(m, "short", 10), "short");
  assert.equal(L.homePath(String.raw`C:\Users\kim\OneDrive\x`, "C:/Users/kim"), "~/OneDrive/x");
  assert.equal(L.homePath("c:/users/kim", String.raw`C:\Users\Kim`), "~");
  assert.equal(L.homePath("D:/w", "C:/Users/kim"), "D:/w");
  assert.equal(L.lastSegment("~/workspace/oxygen-pi-system"), "…/oxygen-pi-system");
  assert.equal(L.lastSegment("~"), "~");
});

test("oxygen-pi-tui 골격: 기호 1칸 · ASCII 대체 · 시그니처 색 · 설정 (pi-tui-spec §2, oxygen-design)", async () => {
  const { pathToFileURL } = await import("node:url");
  const t: any = await import(pathToFileURL(join(import.meta.dirname, "..", "vendor", "pi", "node_modules", "@earendil-works", "pi-tui", "dist", "index.js")).href);
  const G = await import("../agent/extensions/oxygen-pi-tui/glyphs.ts");
  const B = await import("../agent/extensions/oxygen-pi-tui/brand.ts");
  const C = await import("../agent/extensions/oxygen-pi-tui/config.ts");
  for (const mode of ["unicode", "ascii"] as const) {
    const g = G.glyphs(mode) as any;
    for (const [k, v] of Object.entries(g)) {
      if (k === "more") continue;
      for (const ch of Array.isArray(v) ? v : [v]) assert.equal(t.visibleWidth(ch), 1, `${mode}.${k} '${ch}' 는 1칸`);
      if (mode === "ascii") for (const ch of Array.isArray(v) ? v : [v]) assert.match(ch, /^[\x20-\x7e]+$/, `ascii.${k}`);
    }
  }
  const u = G.glyphs("unicode");
  assert.ok(!u.spinner.some((f) => /[\u2800-\u28ff]/.test(f)), "점자 스피너는 D2Coding 에 없어 쓰지 않는다");
  assert.deepEqual([0, 149, 150, 450, 600].map((ms) => G.spinnerFrame(u, ms)), ["◐", "◐", "◓", "◒", "◐"]);
  // 시그니처 색: 규칙 파일의 값 그대로
  assert.equal(B.brandFg("sage", "Oxygen", { mode: "truecolor", appearance: "dark" }), "\x1b[38;2;169;203;164mOxygen\x1b[39m");
  assert.equal(B.brandFg("sage", "Oxygen", { mode: "truecolor", appearance: "light" }), "\x1b[38;2;58;102;82mOxygen\x1b[39m");
  assert.equal(B.brandFg("purple", "Pi", { mode: "256color", appearance: "dark" }), "\x1b[38;5;140mPi\x1b[39m");
  assert.equal(B.brandFg("sage", "x", { mode: "truecolor", appearance: "dark", noColor: true }), "x");
  assert.deepEqual(B.brandEnv({ getColorMode: () => "truecolor", appearance: "light" }, {}), { mode: "truecolor", appearance: "light", noColor: false });
  assert.deepEqual(B.brandEnv(undefined, { NO_COLOR: "1" }), { mode: "256color", appearance: "dark", noColor: true });
  const rule = (await import("node:fs")).readFileSync(join(import.meta.dirname, "..", ".claude", "rules", "oxygen-design.md"), "utf8");
  for (const [name, c] of Object.entries(B.BRAND)) {
    assert.ok(rule.includes(`\`${c.dark}\``) && rule.includes(`\`${c.light}\``) && rule.includes(`${c.ansi256[0]} / ${c.ansi256[1]}`), `규칙 파일과 같은 값: ${name}`);
  }
  // 설정: 기본 켜짐, 깨진 파일은 기본값
  assert.deepEqual(C.parseConfig(null), { enabled: true, glyphs: "unicode" });
  assert.deepEqual(C.parseConfig("{broken"), { enabled: true, glyphs: "unicode" });
  assert.deepEqual(C.parseConfig('{"enabled":false,"glyphs":"ascii"}'), { enabled: false, glyphs: "ascii" });
  assert.deepEqual(C.parseConfig('{"enabled":"no","glyphs":"emoji"}'), { enabled: true, glyphs: "unicode" });
});

test("oxygen-pi-tui 입력창 · 푸터: 테두리 폭 · 글 줄이는 순서 · 컨텍스트 기준 · 상태 순서 (pi-tui-spec §5 §6)", async () => {
  const { pathToFileURL } = await import("node:url");
  const t: any = await import(pathToFileURL(join(import.meta.dirname, "..", "vendor", "pi", "node_modules", "@earendil-works", "pi-tui", "dist", "index.js")).href);
  const E = await import("../agent/extensions/oxygen-pi-tui/editor.ts");
  const F = await import("../agent/extensions/oxygen-pi-tui/footer.ts");
  const { glyphs } = await import("../agent/extensions/oxygen-pi-tui/glyphs.ts");
  const m = { width: (s: string) => t.visibleWidth(s), trunc: (s: string, w: number, e = "…") => (t.visibleWidth(s) <= w ? s : t.truncateToWidth(s, w, e)) };
  const plain = (x: string) => x.replace(/\x1b\[[0-9;]*m/g, "");
  const g = glyphs("unicode");
  const id = (s: string) => s;
  for (const w of [3, 10, 30, 56, 80, 120]) {
    const top = E.borderLine(m, g, w, [g.tl, g.tr], "◓ 작업 중 12초", "vllm · qwen3.6-coder-30b · low", id);
    assert.equal(t.visibleWidth(top), w, `윗줄 폭 ${w}: ${top}`);
    const bot = E.borderLine(m, g, w, [g.bl, g.br], "", "ctx 23% · 29K/131K", id);
    assert.equal(t.visibleWidth(bot), w, `아랫줄 폭 ${w}`);
  }
  assert.equal(E.borderLine(m, g, 30, [g.tl, g.tr], "입력", "a · b", id), "╭─ 입력 " + "─".repeat(13) + " a · b ─╮");
  assert.equal(E.borderLine(m, g, 20, [g.bl, g.br], "", "", id), "╰" + "─".repeat(18) + "╯");
  assert.equal(E.borderLine(m, g, 20, [g.bl, g.br], "\x1b[2m\x1b[22m", "", id), "╰" + "─".repeat(18) + "╯", "색 코드만 있는 글은 빈 글");
  const narrow = plain(E.borderLine(m, g, 24, [g.tl, g.tr], "입력", "qwen3.6-coder-30b · low", id));
  assert.match(narrow, /^╭─ 입력 ─* ?.*…/);                            // 오른쪽 글부터 줄인다, 왼쪽은 그대로
  // 모델 · 사용량 글
  assert.equal(E.modelLabel({ provider: "oxy-vllm", id: "qwen3-30b", thinking: "low" }, "normal"), "vllm · qwen3-30b · low");
  assert.equal(E.modelLabel({ provider: "oxy-vllm", id: "qwen3-30b", thinking: "low" }, "narrow"), "qwen3-30b · low");
  assert.equal(E.modelLabel({ provider: "oxy-anthropic-claude", id: "claude-haiku-5-5", thinking: "high", reasoning: false }, "wide"), "anthropic-claude · claude-haiku-5-5");
  assert.deepEqual([0, 49.9, 50, 84.9, 85, 100, null].map(E.usageLevel), ["normal", "normal", "warning", "warning", "error", "error", "normal"]);
  assert.equal(E.usageLabel({ tokens: 29_400, contextWindow: 131_072, percent: 22.6 }, "normal"), "ctx 23% · 29K/131K");
  assert.equal(E.usageLabel({ tokens: 29_400, contextWindow: 131_072, percent: 22.6, cost: 0.0123 }, "wide"), "ctx 23% · 29K/131K · $0.012");
  assert.equal(E.usageLabel({ tokens: 29_400, contextWindow: 131_072, percent: 22.6, cost: 0.5 }, "narrow"), "ctx 23%");
  assert.equal(E.usageLabel({ tokens: 850, contextWindow: 8000, percent: 10 }, "normal"), "ctx 10% · 850/8K");
  assert.equal(E.usageLabel({ percent: null }, "normal"), "ctx ?");
  assert.equal(E.topLeftLabel(null, 0), "입력");
  assert.equal(E.topLeftLabel({ frame: "◑", seconds: 12 }, 0), "◑ 작업 중 12초");
  assert.equal(E.topLeftLabel(null, 3), "입력 · ▲ 3줄 더");
  assert.equal(E.bottomLeftLabel(0), "");
  assert.equal(E.bottomLeftLabel(2), "▼ 2줄 더");
  assert.equal(E.withPrompt("   다음 할 일   ", "›"), " › 다음 할 일   ");
  assert.equal(E.withPrompt("x", "›"), "x");
  assert.equal(t.visibleWidth("▲") + t.visibleWidth("▼"), 2, "스크롤 표시는 1칸 기호 (↑↓ 는 mintty 에서 2칸)");
  // 푸터 상태: oxy-ctx 는 빼고 flow → jobs → 나머지 이름순, psmux 하단 바가 있으면 flow · jobs 도 뺀다
  const st = new Map([["zeta", "z 상태"], ["oxy-jobs", "작업 1개 실행 중"], ["oxy-ctx", "ctx 23%"], ["oxy-flow", "flow n4 · 할 일 2/5"], ["alpha", "a"], ["empty", " "]]);
  assert.deepEqual(F.footerStatuses(st, false), ["flow n4 · 할 일 2/5", "작업 1개 실행 중", "a", "z 상태"]);
  assert.deepEqual(F.footerStatuses(st, true), ["a", "z 상태"]);
  const p = { muted: id, accent: id, sep: "·" };
  const cwd = "~/workspace/oxygen-pi-system";
  const s2 = ["flow n4 · 할 일 2/5", "작업 1개 실행 중"];
  for (const w of [12, 30, 56, 80, 120]) assert.ok(t.visibleWidth(F.footerLine(m, w, cwd, "main", s2, p)) <= w, `푸터 폭 ${w}`);
  const f80 = F.footerLine(m, 80, cwd, "main", s2, p);
  assert.ok(f80.startsWith(` ${cwd}  main`) && f80.endsWith("작업 1개 실행 중") && t.visibleWidth(f80) === 80, f80);
  const f56 = plain(F.footerLine(m, 56, cwd, "main", s2, p));
  assert.equal(f56, " …/oxygen-pi-system  main  flow n4 · 할 일 2/5  ·  작업…", "56칸: 폴더를 먼저 줄인 뒤 상태를 뒤에서부터 자른다");
  const f40 = plain(F.footerLine(m, 40, cwd, "main", s2, p));
  assert.ok(f40.startsWith(" …/oxygen-pi-system  main") && f40.endsWith("…") && t.visibleWidth(f40) <= 40, `40칸: 그다음 상태를 자른다: ${f40}`);
  const longCwd = "C:/Users/Public/Documents/SomeVendor/CreatorTemp/tmp.BCZef74wW5/work";
  assert.ok(plain(F.footerLine(m, 80, longCwd, "main", ["jobs 1 · agents 0/2"], p)).endsWith("jobs 1 · agents 0/2"), "긴 폴더 때문에 상태가 사라지지 않는다 (2026-11-13 실측)");
  const f30 = plain(F.footerLine(m, 30, cwd, "main", s2, p));
  assert.equal(f30, " …/oxygen-pi-system  main", "좁으면 상태를 빼고 폴더를 마지막 단계로, 브랜치는 남긴다");
  assert.equal(F.footerLine(m, 80, cwd, undefined, [], p), ` ${cwd}`);
});

test("oxygen-pi-tui 도구 줄: 첫 줄 · 요약 · 접힘 · bash 결과 읽기 (pi-tui-spec §4 §7.4)", async () => {
  const { pathToFileURL } = await import("node:url");
  const t: any = await import(pathToFileURL(join(import.meta.dirname, "..", "vendor", "pi", "node_modules", "@earendil-works", "pi-tui", "dist", "index.js")).href);
  const Fr = await import("../agent/extensions/oxygen-pi-tui/tools/frame.ts");
  const B = await import("../agent/extensions/oxygen-pi-tui/tools/basic.ts");
  const { glyphs } = await import("../agent/extensions/oxygen-pi-tui/glyphs.ts");
  const m = { width: (s: string) => t.visibleWidth(s), trunc: (s: string, w: number, e = "…") => (t.visibleWidth(s) <= w ? s : t.truncateToWidth(s, w, e)) };
  const plain = (x: string) => x.replace(/\x1b\[[0-9;]*m/g, "");
  const p = { fg: (_k: string, s: string) => s, bold: (s: string) => s };
  const g = glyphs("unicode");
  assert.deepEqual([undefined, 400, 12_430, 63_000].map(Fr.fmtDuration), ["", "0.4s", "12.4s", "1m 3s"]);
  const c80 = Fr.callLine(m, g, 80, { status: "ok", title: "grep", args: "/registerTool/ in agent/extensions", durationMs: 200 }, p);
  assert.equal(t.visibleWidth(c80), 80);
  assert.match(c80, /^ ✓ grep \/registerTool\/ in agent\/extensions +0\.2s $/);
  assert.match(Fr.callLine(m, g, 80, { status: "running", title: "$", args: "sleep 12", durationMs: 5 }, p), /^ ○ \$ sleep 12 *$/, "실행 중에는 시간을 보이지 않는다");
  assert.match(Fr.callLine(m, g, 80, { status: "fail", title: "$", args: "false", durationMs: 30 }, p), /^ × \$ false/);
  for (const w of [20, 56]) {
    const cl = Fr.callLine(m, g, w, { status: "ok", title: "$", args: "echo 아주 긴 한글 명령 ".repeat(5), durationMs: 1234 }, p);
    assert.ok(t.visibleWidth(cl) <= w && cl.replace(/\x1b\[[0-9;]*m/g, "").endsWith("1.2s "), `넘쳐도 시간은 남긴다: ${cl}`);
  }
  const body = Array.from({ length: 20 }, (_, i) => `줄 ${i + 1}`);
  // 처음엔 3줄, 넘치면 "...N more lines (Ctrl + O for opening, Ctrl + K to fold)" (사용자, 2026-11-13)
  const head = Fr.resultLines(m, g, 80, { summary: "요약", body, keep: "head", max: 15, unit: "line" }, false, { open: "ctrl+o", fold: "ctrl+k" }, p);
  assert.deepEqual(head.map(plain), [" └ 요약", ...body.slice(0, 3).map((l) => `   ${l}`), "   ...17 more lines (Ctrl + O for opening, Ctrl + K to fold)"]);
  const tail = Fr.resultLines(m, g, 80, { summary: "요약", body, keep: "tail", max: 15, unit: "line" }, true, { open: "ctrl+o", fold: "ctrl+k" }, p);
  assert.deepEqual(tail.map(plain), [" └ 요약", "   ...5 more lines", ...body.slice(-15).map((l) => `   ${l}`)], "로그는 뒤를 보이고, 펼쳐도 상한을 넘으면 앞을 줄인다");
  assert.deepEqual(Fr.resultLines(m, g, 80, { summary: "s", body: ["a"], keep: "head", max: 5, unit: "line" }, false, { open: "ctrl+o", fold: "ctrl+k" }, p).map(plain), [" └ s", "   a"]);
  assert.deepEqual(Fr.resultLines(m, g, 80, { summary: "요약", body, keep: "tail", max: 15, unit: "line" }, false, { open: "ctrl+o", fold: "ctrl+k" }, p, true).map(plain), [" └ 요약"], "접음: 요약 줄만");
  assert.equal(plain(Fr.resultLines(m, g, 80, { summary: "s", body: ["a", "b", "c", "d"], keep: "head", max: 9, unit: "file" }, false, { open: "ctrl+o", fold: "ctrl+k" }, p).at(-1)!), "   ...1 more file (Ctrl + O for opening, Ctrl + K to fold)", "1 이면 단수");
  assert.deepEqual([Fr.keyLabel("ctrl+o"), Fr.keyLabel("ctrl+shift+e"), Fr.keyLabel("alt+enter")], ["Ctrl + O", "Ctrl + Shift + E", "Alt + Enter"]);
  // bash 결과 글 (pi 1.5.0 bash.js 형식)
  assert.deepEqual(B.parseBash("hello\nworld\n", false), { exit: 0, reason: undefined, lines: ["hello", "world"], truncated: undefined });
  assert.deepEqual(B.parseBash("(no output)", false).lines, []);
  const e1 = B.parseBash("oops\n\nCommand exited with code 2", true);
  assert.deepEqual([e1.exit, e1.lines], [2, ["oops"]]);
  assert.deepEqual(B.bashSummary(e1, false), { text: "Task failed.., print 1 line", level: "error" });
  assert.equal(B.parseBash("Command aborted", true).reason, "Task aborted..");
  assert.equal(B.parseBash("partial\n\nCommand timed out after 30 seconds", true).reason, "Task timed out after 30s..");
  assert.equal(B.parseBash("BLOCKED by oxy-bash-guard: npm install is not available offline\nmore", true).reason, "BLOCKED by oxy-bash-guard: npm install is not available offline");
  const tr = B.parseBash("29999\n30000\n\n[Showing lines 28001-30000 of 30000. Full output: C:/tmp/pi-bash-1.log]", false);
  assert.deepEqual([tr.lines, tr.truncated], [["29999", "30000"], { shown: "28001-30000", total: 30000, fullPath: "C:/tmp/pi-bash-1.log" }]);
  assert.deepEqual(B.bashSummary(B.parseBash("", false), false), { text: "Task done!, print 0 lines", level: "success" });
  assert.deepEqual(B.bashSummary(B.parseBash(Array.from({ length: 25 }, (_, i) => `l${i}`).join("\n"), false), false), { text: "Task done!, print 25 lines", level: "success" });
  assert.deepEqual(B.bashSummary(B.parseBash("a\nb", false), true), { text: "Task running.., print 2 lines", level: "warning" });
  assert.equal(B.commandHead("echo a\necho b"), "echo a …");
  assert.equal(B.commandHead("  ls -la  "), "ls -la");
  assert.equal(B.commandHead(`cd "C:/Users/kim/workspace/proj/agent/extensions" && fd -e ts`), "cd …/extensions && fd -e ts");
  assert.equal(B.commandHead("cd src && rg -n x"), "cd src && rg -n x", "짧은 경로는 그대로");
  // read · edit · write
  assert.equal(B.readRange(undefined, undefined), "");
  assert.equal(B.readRange(10, 5), ":10-14");
  assert.equal(B.readRange(10, undefined), ":10-");
  assert.equal(B.readRange(undefined, 20), ":1-20");
  assert.equal(B.relPath(String.raw`C:\w\proj\src\a.ts`, "C:/w/proj"), "src/a.ts");
  assert.equal(B.relPath("@src/a.ts", "C:/w/proj"), "src/a.ts");
  assert.equal(B.relPath("D:/other/a.ts", "C:/w/proj", "C:/Users/kim"), "D:/other/a.ts");
  assert.equal(B.relPath("C:/Users/kim/ws/agent", "C:/w/proj", "C:/Users/kim"), "~/ws/agent", "작업 폴더 밖은 홈을 ~ 로");
  assert.deepEqual([B.lineCount(""), B.lineCount("a\nb\n"), B.lineCount("a\r\nb")], [0, 2, 2]);
  assert.deepEqual(B.diffStats("--- a\n+++ b\n@@\n-x\n+y\n+z\n ctx"), { added: 2, removed: 1 });
  assert.deepEqual(B.errorLines("Could not edit file: a.ts. not found.\n\ndetail"), { first: "Could not edit file: a.ts. not found.", rest: ["", "detail"] });
  assert.equal(B.textOf([{ type: "text", text: "a" }, { type: "image" }, { type: "text", text: "b" }]), "a\nb");
});

test("oxygen-pi-tui grep: 결과 글 읽기 · 파일별 묶음 · 강조 · 접힘/펼침 (pi-tui-spec §7.1)", async () => {
  const { pathToFileURL } = await import("node:url");
  const t: any = await import(pathToFileURL(join(import.meta.dirname, "..", "vendor", "pi", "node_modules", "@earendil-works", "pi-tui", "dist", "index.js")).href);
  const G = await import("../agent/extensions/oxygen-pi-tui/tools/grep.ts");
  const Fr = await import("../agent/extensions/oxygen-pi-tui/tools/frame.ts");
  const { glyphs } = await import("../agent/extensions/oxygen-pi-tui/glyphs.ts");
  const m = { width: (s: string) => t.visibleWidth(s), trunc: (s: string, w: number, e = "…") => (t.visibleWidth(s) <= w ? s : t.truncateToWidth(s, w, e)) };
  const p = { fg: (_k: string, s: string) => s, bold: (s: string) => s };
  const g = glyphs("unicode");
  assert.deepEqual(G.parseGrep("No matches found"), { files: [], matches: 0 });
  const out = [
    "oxy-flow/index.ts:195:   pi.registerTool({",
    "oxy-flow/index.ts:218:   pi.registerTool({",
    "oxy-jobs/index.ts:189:   pi.registerTool({ // 한글 주석",
    "oxy-monitor/v2-1/a.ts:7: registerTool",
  ].join("\n") + "\n\n[100 matches limit reached. Use limit=200 for more, or refine pattern]";
  const r = G.parseGrep(out)!;
  assert.deepEqual(r.files.map((f) => [f.path, f.matches]), [["oxy-flow/index.ts", 2], ["oxy-jobs/index.ts", 1], ["oxy-monitor/v2-1/a.ts", 1]]);
  assert.equal(r.matches, 4);
  assert.equal(r.files[2].lines[0].text, "registerTool", "경로 안의 -숫자- 를 줄 번호로 오해하지 않는다");
  assert.deepEqual(G.grepSummary(r, { matchLimitReached: 100 }), { text: "3개 파일에서 4개 결과", warn: "결과 100개에서 멈춤" });
  assert.deepEqual(G.grepSummary({ files: [], matches: 0 }, undefined), { text: "결과 없음", warn: "" });
  assert.equal(G.grepSummary(r, { linesTruncated: true, truncation: { truncated: true } }).warn, "크기 제한으로 잘림 · 일부 줄 잘림");
  // 문맥 줄: 겹친 블록의 같은 줄은 한 번, 일치가 이긴다
  const ctx = G.parseGrep(["a.ts-9- x", "a.ts:10: hit", "a.ts-11- y", "a.ts-10- hit", "a.ts:11: y", "a.ts-12- z"].join("\n"))!;
  assert.deepEqual(ctx.files[0].lines.map((l) => [l.n, l.match]), [[9, false], [10, true], [11, true], [12, false]]);
  assert.equal(ctx.matches, 2);
  assert.equal(G.parseGrep("이상한 모양의 글"), null, "모르는 모양이면 pi 기본 그리기로");
  // 강조
  const mark = (s: string) => `[${s}]`;
  assert.equal(G.highlight("a registerTool b registerTool", G.matcher("registerTool", {}), mark), "a [registerTool] b [registerTool]");
  assert.equal(G.highlight("A.B", G.matcher("a.b", { literal: true, ignoreCase: true }), mark), "[A.B]");
  assert.equal(G.matcher("(unclosed", {}), null);
  assert.equal(G.highlight("x", G.matcher("y*", {}), mark), "x", "빈 일치는 건너뛴다");
  // 첫 줄 인자
  assert.equal(G.grepArgs({ pattern: "registerTool" }, ""), "/registerTool/ in .");
  assert.equal(G.grepArgs({ pattern: "a.b", literal: true, glob: "*.ts", context: 2, limit: 50 }, "src"), '"a.b" in src (*.ts) ±2 limit 50');
  assert.equal(G.grepArgs({ pattern: "x", ignoreCase: true }, "src"), "/x/i in src");
  // 접힘: 파일마다 한 줄, 오른쪽 끝에 결과 수 / 펼침: 줄 번호 │ 내용
  const col = Fr.resultLines(m, g, 60, { summary: "s", body: G.grepCollapsed(m, r, p), keep: "head", max: 200, unit: "file" }, false, { open: "ctrl+o", fold: "ctrl+k" }, p);
  assert.equal(col[1], "   oxy-flow/index.ts" + " ".repeat(60 - 3 - 17 - 1) + "2");
  for (const l of col) assert.ok(t.visibleWidth(l) <= 60);
  const exp = G.grepExpanded(m, r, null, g.vbar, p).map((l) => (typeof l === "function" ? l(77) : l));
  assert.deepEqual(exp.slice(0, 3), ["oxy-flow/index.ts", "  195 │   pi.registerTool({", "  218 │   pi.registerTool({"]);
  const many = { files: Array.from({ length: 11 }, (_, i) => ({ path: `f${i}.ts`, matches: 1, lines: [{ n: 1, text: "x", match: true }] })), matches: 11 };
  const c11 = Fr.resultLines(m, g, 60, { summary: "s", body: G.grepCollapsed(m, many, p), keep: "head", max: 200, unit: "file" }, false, { open: "ctrl+o", fold: "ctrl+k" }, p);
  assert.equal(c11.at(-1), "   ...8 more files (Ctrl + O for opening, Ctrl + K to fold)");
  const narrow = G.grepCollapsed(m, { files: [{ path: "agent/extensions/oxygen-pi-tui/tools/아주긴폴더이름/grep.ts", matches: 12, lines: [] }], matches: 12 }, p);
  const nl = (narrow[0] as (w: number) => string)(30);
  assert.ok(t.visibleWidth(nl) <= 30 && nl.includes("…") && nl.endsWith("12"), `좁으면 경로 가운데를 줄인다: ${nl}`);
});

test("oxygen-pi-tui bash 안의 fd · rg: 명령 알아보기 · 폴더별 묶음 · rg 출력 읽기 (pi-tui-spec §7.2 §7.3)", async () => {
  const { pathToFileURL } = await import("node:url");
  const t: any = await import(pathToFileURL(join(import.meta.dirname, "..", "vendor", "pi", "node_modules", "@earendil-works", "pi-tui", "dist", "index.js")).href);
  const S = await import("../agent/extensions/oxygen-pi-tui/tools/search.ts");
  const B = await import("../agent/extensions/oxygen-pi-tui/tools/basic.ts");
  const m = { width: (s: string) => t.visibleWidth(s), trunc: (s: string, w: number, e = "…") => (t.visibleWidth(s) <= w ? s : t.truncateToWidth(s, w, e)) };
  const p = { fg: (_k: string, s: string) => s, bold: (s: string) => s };
  const kinds: [string, any][] = [
    ["fd -e sql", { tool: "fd" }],
    ["cd src && fd Controller", { tool: "fd" }],
    ['cd "my dir" && cd x && fd -t f . 2>/dev/null', { tool: "fd" }],
    ["rg -n registerTool agent", { tool: "rg", mode: "lines" }],
    ["rg -il todo", { tool: "rg", mode: "paths" }],
    ["rg --files src", { tool: "rg", mode: "paths" }],
    ["rg -c foo", { tool: "rg", mode: "count" }],
    ["rg --count-matches foo", { tool: "rg", mode: "count" }],
    ["rg --json foo", null],
    ["fd -e ts | wc -l", null],
    ["fd x; echo done", null],
    ["fd x > out.txt", null],
    ["ls && fd x", null],
    ["echo $(fd x)", null],
    ["fd a\nfd b", null],
    ["grep -rn x .", null],
    ["fdisk -l", null],
  ];
  for (const [cmd, want] of kinds) assert.deepEqual(S.searchCommand(cmd), want, cmd);
  // fd: 바로 위 폴더별, 처음 나온 순서
  const fd = S.groupPaths(["src/db/001_init.sql", "src/report/r.sql", "src/db/002_users.sql", "top.sql", "./src/db/003.sql", "src/db/sub/", ""]);
  assert.deepEqual(fd.groups.map((g) => [g.dir, g.names.length]), [["src/db/", 4], ["src/report/", 1], ["./", 1]]);
  assert.deepEqual([fd.files, fd.dirs], [5, 1]);
  assert.equal(S.pathsSummary(fd), "폴더 3개에 파일 5개");
  assert.equal(S.pathsSummary(S.groupPaths([])), "찾은 파일 없음");
  assert.equal(S.pathsSummary(S.groupPaths(["a/", "b/"])), "폴더 2개");
  const col = S.pathsCollapsed(m, fd, p).map((f) => (f as (w: number) => string)(40));
  assert.equal(col[0], "src/db/" + " ".repeat(40 - 7 - 1) + "4");
  const exp = S.pathsExpanded(m, fd, p)(40);
  assert.equal(exp[0], "src/db/");
  assert.ok(exp[1].startsWith("  001_init.sql") && exp.every((l) => t.visibleWidth(l) <= 40), JSON.stringify(exp));
  assert.ok(S.pathsExpanded(m, fd, p)(20).length > exp.length, "좁으면 이름 줄이 늘어난다");
  // rg 출력
  const rl = S.parseRgLines(["a/oxy-flow/index.ts:195:  pi.registerTool({", "a/oxy-flow/index.ts-196-  name: x", "--", "b.ts:3:x"])!;
  assert.deepEqual(rl.files.map((f) => [f.path, f.matches, f.lines.map((l) => [l.n, l.match])]), [["a/oxy-flow/index.ts", 1, [[195, true], [196, false]]], ["b.ts", 1, [[3, true]]]]);
  const rn = S.parseRgLines(["a.ts:const x = {a:1}", "C:/w/b.ts:y"])!;
  assert.deepEqual(rn.files.map((f) => [f.path, f.lines[0].n, f.lines[0].text]), [["a.ts", 0, "const x = {a:1}"], ["C:/w/b.ts", 0, "y"]]);
  assert.deepEqual(S.parseRgCount(["a.ts:2", "b/c.ts:10"])!.matches, 12);
  assert.equal(S.parseRgCount(["a.ts"]), null);
  // bash 결과 → 보기. rg 가 결과 없이 1로 끝나면 실패가 아니다
  const none = S.searchView(m, { tool: "rg", mode: "lines" }, B.parseBash("Command exited with code 1", true), false, p)!;
  assert.deepEqual([none.view.summary, none.ok], ["결과 없음", true]);
  assert.equal(S.searchView(m, { tool: "rg", mode: "lines" }, B.parseBash("regex parse error\n\nCommand exited with code 2", true), false, p), null, "rg 오류(2)는 일반 bash 그리기");
  assert.equal(S.searchView(m, { tool: "fd" }, B.parseBash("Command aborted", true), false, p), null);
  const fv = S.searchView(m, { tool: "fd" }, B.parseBash("src/a.ts\nsrc/b.ts\nlib/c.ts\n", false), false, p)!;
  assert.equal(fv.view.summary, "폴더 2개에 파일 3개");
  const cv = S.searchView(m, { tool: "rg", mode: "count" }, B.parseBash("a.ts:2\nb.ts:5", false), false, p)!;
  assert.equal(cv.view.summary, "2개 파일에서 7개 결과");
  assert.equal(S.searchView(m, { tool: "rg", mode: "lines" }, B.parseBash("이상한 줄", false), false, p), null, "읽을 수 없는 출력은 일반 bash 그리기");
});

test("oxygen-pi-tui 헤더 = 웰컴 카드: 폭 · 배너 · 부제 글자 두 줄 · 저장소 주소 · 푸터와 겹치는 것 없음 (pi-tui-spec §3)", async () => {
  const { pathToFileURL } = await import("node:url");
  const t: any = await import(pathToFileURL(join(import.meta.dirname, "..", "vendor", "pi", "node_modules", "@earendil-works", "pi-tui", "dist", "index.js")).href);
  const H = await import("../agent/extensions/oxygen-pi-tui/header.ts");
  const { glyphs } = await import("../agent/extensions/oxygen-pi-tui/glyphs.ts");
  const { widthClass } = await import("../agent/extensions/oxygen-pi-tui/layout.ts");
  const m = { width: (s: string) => t.visibleWidth(s), trunc: (s: string, w: number, e = "…") => (t.visibleWidth(s) <= w ? s : t.truncateToWidth(s, w, e)) };
  const plain = (x: string) => x.replace(/\x1b\[[0-9;]*m/g, "");
  const id = (s: string) => s;
  const env = { mode: "truecolor" as const, appearance: "dark" as const };
  const p = { brand: id, pi: id, frame: id, text: id, muted: id, accent: id, sub: (s: string) => `<${s}>`, env };
  const h = { version: "0.1.0" };
  const g = glyphs("unicode");
  // 배너: banner.rs 의 큰 배너와 같은 글자 (앞 여백 2칸 뺀 57칸, 6줄)
  const banner = H.bannerLines({ ...env, noColor: true });
  assert.equal(banner.length, 6);
  for (const l of banner) assert.equal(t.visibleWidth(l), H.BANNER_WIDTH);
  assert.ok(banner[0].startsWith(" ██████╗ ▀▀▄    ") && banner[0].endsWith("██████╗ ██╗") && banner[5].endsWith("╚═╝     ╚═╝"), `배너 글자: ${banner.join(" / ")}`);
  assert.deepEqual(H.SUBTITLE, ["Lite Weight Coding Agent", "For Closed Network"]);
  assert.equal(H.REPO_URL, "https://github.com/Salvia95/oxygen-pi-system");
  for (const w of [30, 40, 56, 63, 64, 80, 99, 100, 120, 160]) {
    const ls = H.headerLines(m, g, w, widthClass(w), h, p);
    for (const l of ls) assert.equal(t.visibleWidth(l), w, `카드 폭 ${w}: ${plain(l)}`);
    const all = ls.map(plain).join("\n");
    assert.ok(plain(ls[0]).startsWith("╭─ ◆ Oxygen Pi 0.1.0 ") && plain(ls.at(-1)!).startsWith("╰"), `테두리 ${w}`);
    assert.equal(all.includes("██████"), w >= 64, `배너는 64칸부터 ${w}`);
    assert.ok(all.includes("<Lite Weight Coding Agent>") && all.includes("<For Closed Network>"), `부제 두 줄은 같은 색 ${w}`);
    if (w >= 48) assert.ok(all.includes(H.REPO_URL), `저장소 주소 ${w}`);
    assert.ok(!/[┬┴]/.test(all), `오른쪽 열은 두지 않는다 ${w}`);
    assert.ok(!all.includes("무엇을 도와드릴까요") && !all.includes("/jobs"), `안내 · 명령은 넣지 않는다 ${w}`);
  }
  // 80×24: 13줄 (테두리 2 + 배너 6 + 빈 줄 + 부제 2 + 빈 줄 + 저장소)
  assert.equal(H.headerLines(m, g, 80, "normal", h, p).length, 13);
  assert.equal(H.headerLines(m, g, 56, "narrow", h, p).length, 6, "좁으면 배너 없이 부제 · 저장소");
  assert.deepEqual(Object.keys(h), ["version"], "모델 · 폴더 · 브랜치는 받지 않는다 (푸터 · 입력창 테두리와 겹침)");
  assert.deepEqual(H.headerLines(m, g, 29, "narrow", h, p), [], "너무 좁으면 그리지 않는다");
  for (const l of H.headerLines(m, glyphs("ascii"), 120, "wide", h, p)) assert.equal(t.visibleWidth(l), 120);
});

test("oxygen-pi-tui background 도구 줄: 첫 줄 인자 · 결과 요약 (ui-unify-spec §2.5)", async () => {
  const J = await import("../agent/extensions/oxygen-pi-tui/tools/jobs.ts");
  assert.equal(J.backgroundArgs({ action: "start", command: "npm run build\nnpm test" }), "start npm run build …");
  assert.equal(J.backgroundArgs({ action: "status" }), "status");
  assert.equal(J.backgroundArgs({ action: "output", id: "job-2" }), "output job-2");
  assert.equal(J.backgroundArgs({ action: "stop", id: "job-2" }), "stop job-2");
  const v = (a: string, t: string) => { const x = J.backgroundView(a, t); return [x.summary, x.level, x.body, x.keep]; };
  // 문구 (사용자, 2026-11-13): Job-1 done! · failed.. · stopped.. / 좋은 것 초록 · 나쁜 것 빨강 · 그 밖 노랑
  assert.deepEqual(v("start", "Started job-1: sleep 60\nYou will get a message when it finishes. Do not poll; continue with other work or end your turn."),
    ["Job-1 started..", "warning", [], "head"]);
  assert.deepEqual(v("status", "No jobs."), ["No jobs..", "warning", [], "head"]);
  assert.deepEqual(v("status", "job-1 bash running 0:41 npm run build\njob-2 agent done exit=0 2:12 scout: 찾기"),
    ["2 jobs, 1 running", "warning", ["Job-1 bash running 0:41 npm run build", "Job-2 agent done exit=0 2:12 scout: 찾기"], "head"]);
  assert.equal(J.backgroundView("status", "job-3 bash failed exit=1 0:05 x").level, "error");
  assert.deepEqual(v("output", "job-1 failed\nline a\nline b\n"), ["Job-1 failed.., print 2 lines", "error", ["line a", "line b"], "tail"]);
  assert.deepEqual(v("output", "job-1 done\nok"), ["Job-1 done!, print 1 line", "success", ["ok"], "tail"]);
  assert.deepEqual(v("output", "job-1 running\n"), ["Job-1 running.., print 0 lines", "warning", [], "tail"]);
  assert.deepEqual(v("stop", "Stopped job-1."), ["Job-1 stopped..", "error", [], "head"]);
  assert.deepEqual(v("stop", "job-1 is not running (done)."), ["Job-1 is not running (done!)", "warning", [], "head"]);
  // 끝남 알림 (oxy-jobs 가 sendMessage 로 넣는 글)
  const n1 = J.parseJobNotice("[oxy-jobs] job-1 done (exit 0) after 2s: cd C:/Users/kim/OneDrive/Documents/ws/library-rental && mvn -q verify\nlast output:\nBUILD OK\n");
  assert.deepEqual([n1?.summary, n1?.tone, n1?.title, n1?.duration, n1?.body], ["Job-1 done!, print 1 line", "success", "cd …/library-rental && mvn -q verify", "2s", ["BUILD OK"]]);
  const n2 = J.parseJobNotice("[oxy-jobs] job-2 failed (exit 1) after 1m 3s: npm test\nlast output:\na\nb");
  assert.deepEqual([n2?.summary, n2?.tone], ["Job-2 failed.., print 2 lines", "error"]);
  const n3 = J.parseJobNotice("[oxy-jobs] job-4 (scout: 로그 찾기) stopped in 12s, 3 turns:\npartial");
  assert.deepEqual([n3?.summary, n3?.tone, n3?.title], ["Job-4 stopped.., 3 turns", "error", "scout: 로그 찾기"]);
  assert.equal(J.parseJobNotice("다른 모양"), null, "모르는 모양이면 pi 기본 그리기");
  // oxy-jobs 가 덧붙인 `$ <명령>` · `[exit N]` 은 출력 줄이 아니다 (실측: print 3 lines → 1 line)
  const n4 = J.parseJobNotice("[oxy-jobs] job-1 done (exit 0) after 2s: sleep 2; echo ok\nlast output:\n$ sleep 2; echo ok\nok\n[exit 0]");
  assert.deepEqual([n4?.summary, n4?.body], ["Job-1 done!, print 1 line", ["ok"]]);
  assert.deepEqual(J.cleanTail(["$ x", "a", "[exit 3]", ""]), ["a"]);
  assert.equal(J.backgroundView("output", "job-2 failed\n$ npm test\nFAIL\n[exit 1]").summary, "Job-2 failed.., print 1 line");
});

test("psmux 서버 · 세션 못 박기: $TMUX 의 서버 이름 · -t %N 에 세션 붙이기 · 기본 서버로 넘어간 대답은 버림 (_lib/psmux.ts)", async () => {
  const M = await import("../agent/extensions/_lib/psmux.ts");
  assert.equal(M.serverFromTmux("/tmp/psmux-12976/oxy,56571,0"), "oxy");
  assert.equal(M.serverFromTmux("/tmp/psmux-1/default,1,0"), "default");
  assert.equal(M.serverFromTmux(undefined), null);
  assert.equal(M.serverFromTmux("garbage"), null);
  const t = { server: "oxy", session: "oxy-app-1a2b" };
  assert.deepEqual(M.pinArgs(["split-window", "-t", "%1", "-h", "-d", "-P", "-F", "#{pane_id}", "cmd"], t),
    ["-L", "oxy", "split-window", "-t", "oxy-app-1a2b:.%1", "-h", "-d", "-P", "-F", "#{pane_id}", "cmd"]);
  assert.deepEqual(M.pinArgs(["kill-pane", "-t", "%48"], t), ["-L", "oxy", "kill-pane", "-t", "oxy-app-1a2b:.%48"]);
  assert.deepEqual(M.pinArgs(["-L", "x", "list-panes", "-t", "%1"], t), ["-L", "x", "list-panes", "-t", "oxy-app-1a2b:.%1"], "이미 -L 이 있으면 서버는 그대로");
  assert.deepEqual(M.pinArgs(["set-option", "-p", "-t", "%3", "@oxy_monitor", "jobs"], t)[5], "oxy-app-1a2b:.%3");
  // 세션 찾기: 런처가 넘긴 OXY_MUX_SESSION 이 먼저
  const env = { TMUX: "/tmp/psmux-12976/oxy,56571,0", TMUX_PANE: "%1" };
  const never = () => { throw new Error("psmux 를 부르지 않아야 함"); };
  M.resetMuxCache();
  assert.deepEqual(M.resolveMuxTarget("psmux.exe", { ...env, OXY_MUX_SESSION: "oxy-app-1a2b" }, never), t);
  // 없으면 $TMUX 로 묻되, 기본 서버가 대답하면(넘어감) 버리고 다시 묻는다
  M.resetMuxCache();
  const answers = ["C:\\Users\\kim\\.psmux/default\tdecoy", "C:\\Users\\kim\\.psmux/oxy\toxy-app-1a2b"];
  let calls = 0;
  const spawn = (_exe: string, args: string[]) => { assert.ok(!args.includes("-L"), "세션은 $TMUX 로 묻는다"); return { status: 0, stdout: answers[calls++] + "\n" }; };
  assert.deepEqual(M.resolveMuxTarget("psmux.exe", env, spawn), t);
  assert.equal(calls, 2, "기본 서버의 대답(decoy)은 버렸다");
  // 세 번 모두 기본 서버면 null (엉뚱한 세션에 열지 않는다)
  M.resetMuxCache();
  assert.equal(M.resolveMuxTarget("psmux.exe", env, () => ({ status: 0, stdout: "C:/x/.psmux/default\tdecoy" })), null);
  assert.equal(M.resolveMuxTarget("psmux.exe", { TMUX_PANE: "%1" }, never), null, "psmux 밖");
  M.resetMuxCache();
});

test("oxy-flow 작업 저장소: pi 를 다른 폴더(git 아님)에서 시작해도 실제로 고치는 저장소의 커밋을 노드로 (flow-spec 작업 저장소)", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { execFileSync } = await import("node:child_process");
  const S = await import("../agent/extensions/oxy-flow/store.ts");
  const box = mkdtempSync(join(tmpdir(), "oxy-flow-work-"));
  const g = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    const start = join(box, "cozy-example"), app = join(box, "library-rental");
    mkdirSync(start); mkdirSync(app);
    g(app, "init", "-q"); g(app, "config", "user.email", "t@t"); g(app, "config", "user.name", "t");
    writeFileSync(join(app, "pom.xml"), "<a/>\n"); g(app, "add", "."); g(app, "commit", "-qm", "init");
    const e = new S.FileFlowEngine(start);
    try {
      assert.equal(e.load().baseCommit, null, "시작한 폴더는 git 저장소가 아니다");
      assert.equal(S.repoOf(join(start, "x.txt")), null);
      assert.ok(S.repoOf(join(app, "src", "new", "File.java"))?.toLowerCase().endsWith("library-rental"), "아직 없는 파일도 저장소를 찾는다");
      // 다른 저장소의 파일을 고치면 작업 저장소가 그리로 옮겨 가고, 그때의 HEAD 부터 커밋을 찾는다
      assert.equal(e.noteWorkPath(join(app, "pom.xml")), true);
      assert.equal(e.noteWorkPath(join(app, "src", "A.java")), false, "같은 저장소면 그대로");
      assert.ok(e.workRoot().toLowerCase().endsWith("library-rental"));
      assert.equal(e.load().work?.baseCommit, g(app, "rev-parse", "HEAD"));
      assert.deepEqual(e.syncCommits(false), [], "아직 새 커밋 없음");
      writeFileSync(join(app, "pom.xml"), "<b/>\n"); g(app, "commit", "-qam", "feat: events");
      const made = e.syncCommits(false);
      assert.deepEqual(made.map((n) => [n.id, n.title, n.files]), [["n1", "feat: events", ["pom.xml"]]]);
      assert.ok(made[0].repo?.toLowerCase().endsWith("library-rental"), "노드에 저장소를 남긴다");
      assert.match(S.renderContext(e.load()), /Work repository: .*library-rental/);
      // 기록은 pi 를 시작한 폴더에 남는다 (모니터는 그 폴더로 찾는다)
      assert.ok(e.dir.replace(/\\/g, "/").includes("cozy-example/.oxy/flow"));
    } finally { e.release(); }
    // bash 의 cd · git -C 에서 폴더 찾기
    assert.deepEqual(S.commandDirs("cd C:/w/library-rental && mvn -q verify"), ["C:/w/library-rental"]);
    assert.deepEqual(S.commandDirs(`cd "/c/my dir/app" && git status; cd sub && ls`), ["/c/my dir/app", "sub"]);
    assert.deepEqual(S.commandDirs("git -C ../lib commit -m x"), ["../lib"]);
    assert.deepEqual(S.commandDirs("echo cd nope; abcd x; cd $HOME"), []);
  } finally { rmSync(box, { recursive: true, force: true }); }
});

test("flow 모니터 Completed Flow: 끝난 Flow · 펼친 Task 기호 · r 확인 팝업 · 요청 · 충돌이면 막음 · u (flow-rollback-spec §3 §3.1)", async () => {
  const M = await import("../agent/extensions/oxy-monitor/model.ts");
  const C = await import("../agent/extensions/oxy-monitor/controller.ts");
  const w = (s: string) => [...s].reduce((n, c) => n + (/[\u1100-\u115f\uac00-\ud7a3]/.test(c) ? 2 : 1), 0);
  const snap = { snaps: { "C:/w": "x" }, snapAt: 1 };
  const it = (id: string, text: string, status: string, extra: any = {}) => ({ id, text, status, at: 0, nodes: [], children: [], ...extra });
  const flow: any = { id: "cur", goal: "지금 일", plan: [it("p1", "준비", "done", snap), it("p2", "구현", "doing")], nodes: [], buffer: { decisions: [], files: [], failures: [] },
    rollbacks: [] };
  const history: any = {
    completed: [{ id: "fa", goal: "반납 기능", updatedAt: Date.parse("2026-11-14T10:00:00"), plan: [it("p1", "마이그레이션", "done", snap), it("p2", "반납", "done", snap), it("p3", "표시", "dropped")] }],
    marks: { fa: { p1: { mark: "conflict", files: 4 }, p2: { mark: "partial", files: 2 }, p3: { mark: "none", files: 0 } }, cur: { p1: { mark: "partial", files: 1 } } },
  };
  const ui: any = { sel: null, open: new Set(), manualAt: 0 };
  const m = M.flowModel(flow, null, ui, 35, 28, Date.now(), w, history);
  assert.deepEqual(m.sections.map((x: any) => x.title), ["Current Task", "Overall Flow", "Completed Flow"], "Before Commit Task 대신 Completed Flow");
  const comp = m.sections[2].rows;
  assert.deepEqual([comp[0].key, comp[0].marker, comp[0].text, comp[0].right], ["c:fa", "failed", "반납 기능", "11-14"], "Flow 기호는 가장 나쁜 Task 의 것");
  assert.equal(m.sections[1].rows.find((r: any) => r.key === "p:p1").marker, "blocked", "지금 Flow 의 끝난 Task 도 기호 (D8)");
  assert.match(m.keys.join(" "), /r 되돌리기/);
  // 펼치면 Task 와 기호: × 충돌 · ! 불완전 · - 뺀 것
  const open = M.completedRows(history, new Set(["c:fa"]));
  assert.deepEqual(open.slice(1).map((r: any) => [r.key, r.marker, r.prefix + r.text]),
    [["t:fa:p1", "failed", "├ [1/3] 마이그레이션"], ["t:fa:p2", "blocked", "├ [2/3] 반납"], ["t:fa:p3", "dropped", "└ [3/3] 표시"]]);
  // r: 충돌이면 막고 이유를 알린다
  const sel1: any = { ...ui, sel: "t:fa:p1", open: new Set(["c:fa"]), manualAt: Date.now() };
  assert.equal(C.flowKeyEx(sel1, flow, 35, "r", Date.now(), history).ui.notice, "되돌리면 뒤의 작업과 충돌합니다.");
  // r: 불완전(!)이면 확인 팝업에 사용자 문구를 더한다. 처음 포커스는 취소
  const sel2: any = { ...sel1, sel: "t:fa:p2" };
  const ask = C.flowKeyEx(sel2, flow, 35, "r", Date.now(), history).ui;
  assert.deepEqual(ask.confirm, { op: "rollback", flow: "fa", task: "p2", label: "[2/3] 반납", files: 2, partial: true, focus: "no" });
  const pop = M.flowModel(flow, null, ask, 35, 28, Date.now(), w, history).popup!;
  assert.deepEqual([pop.title, pop.buttons, pop.focus], ["되돌리기", ["취소", "되돌리기"], 0]);
  assert.deepEqual(pop.lines, ["\"[2/3] 반납\" 이 끝난 상태로", "되돌립니다.", "파일 2개가 바뀌거나 삭제됩니다.", "원격저장소에 없는 변경은 작업기록을 토대로 에이전트가 되돌리기를 시도합니다.", "계속할까요?"]);
  assert.equal(C.flowKeyEx(ask, flow, 35, "enter", Date.now(), history).request, undefined, "취소에서 Enter 는 닫기만");
  const yes = C.flowKeyEx(C.flowKeyEx(ask, flow, 35, "left", Date.now(), history).ui, flow, 35, "enter", Date.now(), history);
  assert.deepEqual(yes.request, { op: "rollback", flow: "fa", task: "p2" });
  assert.equal(yes.ui.notice, "되돌리기를 요청했습니다.");
  // 되돌릴 지점이 없는 Task · 진행 중인 Task
  assert.equal(C.flowKeyEx({ ...ui, sel: "p:p2", manualAt: Date.now() }, flow, 35, "r", Date.now(), history).ui.notice, "이 Task 에는 되돌릴 지점이 없습니다.");
  // u: 마지막 되돌리기 취소
  assert.equal(C.flowKeyEx(ui, flow, 35, "u", Date.now(), history).ui.notice, "취소할 되돌리기가 없습니다.");
  const rolled: any = { ...flow, rollbacks: [{ at: Date.parse("2026-11-14T10:20:00"), flow: "fa", task: "p2", text: "반납", files: ["a", "b"] }] };
  const u = C.flowKeyEx(ui, rolled, 35, "u", Date.now(), history).ui;
  assert.deepEqual([u.confirm?.op, u.confirm?.label, u.confirm?.files], ["undo", "[2/3] 반납", 2]);
  assert.deepEqual(M.flowModel(rolled, null, u, 35, 28, Date.now(), w, history).popup!.buttons, ["닫기", "되돌리기 취소"]);
  // ↶ 줄: 되돌린 Task 바로 아래 (사용자 2026-11-14), 맨 아래가 아니라
  const cr = M.completedRows(history, new Set(["c:fa"]), rolled.rollbacks).map((r: any) => (r.prefix ?? "") + r.text);
  assert.deepEqual(cr.slice(1), ["├ [1/3] 마이그레이션", "├ [2/3] 반납", "│ ↶ 여기까지 되돌림", "└ [3/3] 표시"]);
  // 되돌리기를 취소한 줄은 그 Task 를 펼쳤을 때만
  const undone = [{ ...rolled.rollbacks[0], undone: Date.now() }];
  assert.ok(!M.completedRows(history, new Set(["c:fa"]), undone).some((r: any) => r.text.startsWith("↶")), "취소한 것은 숨김");
  assert.equal(M.completedRows(history, new Set(["c:fa", "t:fa:p2"]), undone).find((r: any) => r.text.startsWith("↶"))!.text, "↶ 여기까지 되돌림 (취소함)");
  // 지금 Flow 의 Overall Task 도 같은 규칙
  const cur: any = { ...flow, plan: [it("p1", "준비", "done", snap), it("p2", "구현", "done", snap), it("p3", "마무리", "doing")],
    rollbacks: [{ at: Date.parse("2026-11-14T11:00:00"), flow: "cur", task: "p1", text: "준비" }, { at: Date.parse("2026-11-14T11:05:00"), flow: "cur", task: "p2", text: "구현", undone: 1 }] };
  const pr = M.planRows(cur, new Set(), 35).map((r: any) => r.text);
  assert.deepEqual(pr, ["[1/3] 준비", "↶ 여기까지 되돌림", "[2/3] 구현", "[3/3] 마무리"]);
  assert.deepEqual(M.planRows(cur, new Set(["p:p2"]), 35).map((r: any) => r.text).slice(2, 4), ["[2/3] 구현", "↶ 여기까지 되돌림 (취소함)"]);
});

test("oxy-tool-hints: bash 의 파일 grep · cat · curl 을 맞는 도구 · 스킬로 안내 (설치본 Haiku 실측, 2026-11-14)", async () => {
  const H = await import("../agent/extensions/oxy-tool-hints.ts");
  const d = (c: string) => H.detectHints(c).sort();
  assert.deepEqual(d('grep -n "Mapping" src/main/java/TodoController.java'), ["grep"]);
  assert.deepEqual(d('cd app && grep -rn --include=*.java "Clock" src'), ["grep"]);
  assert.deepEqual(d('curl -s http://127.0.0.1:59743/loan | grep -o "name=_csrf"'), ["curl"], "파이프 안 grep 은 파일을 읽지 않는다");
  assert.deepEqual(d("tail -30 /tmp/app.log | grep -ci error"), []);
  assert.deepEqual(d("grep -e foo -e bar"), [], "파일 없이 stdin");
  assert.deepEqual(d("cat pom.xml"), ["cat"]);
  assert.deepEqual(d("cat src/main/resources/cozy/fragments.yml | head -40"), ["cat"]);
  assert.deepEqual(d("cat > notes.md <<'EOF'\nx\nEOF"), [], "파일 쓰기 · heredoc 은 아니다");
  assert.deepEqual(d("cat /tmp/app.log"), [], "로그는 소스 · 설정이 아니다");
  assert.deepEqual(d('B=http://127.0.0.1:1; curl -s "$B/book"'), ["curl"]);
  assert.deepEqual(d("echo hi && ls"), []);
  assert.match(H.HINTS.curl, /http-api-testing skill/);
});

test("작업 수준: 기본 모델과 같은 수준은 지금 대화의 모델을 따른다 · compaction 은 최근 대화를 8K 만 남긴다 (2026-11-14)", async () => {
  const C = await import("../scripts/llm-connections.mjs");
  const conn = (id: string, kind: string, models: string[]) => ({ id, kind, baseUrl: "http://x", models: models.map((m) => ({ id: m, contextWindow: 1, maxOutput: 1 })) });
  const llm: any = { version: 1, connections: [conn("vllm", "vllm", ["qwen"]), conn("anthropic-claude", "anthropic", ["claude-haiku-5-5", "claude-sonnet"])],
    main: { connection: "vllm", model: "qwen" },
    levels: [{ id: "light", connection: "vllm", model: "qwen", thinking: "off" }, { id: "deep", connection: "anthropic-claude", model: "claude-sonnet", thinking: "high" }] };
  const haiku = { provider: "oxy-anthropic-claude", id: "claude-haiku-5-5" };
  // 설치본의 경우: 본 대화는 Haiku, 수준은 설치 때의 기본 모델(vllm/qwen) → Haiku 를 따른다 (thinking 은 수준의 것)
  assert.deepEqual(C.resolveLevelFor(llm, "light", haiku), { level: "light", connection: "anthropic-claude", provider: "oxy-anthropic-claude", id: "claude-haiku-5-5", thinking: "off", followsMain: true });
  assert.equal(C.resolveLevelFor(llm, "deep", haiku).id, "claude-sonnet", "따로 지정한 수준은 그대로");
  assert.equal(C.resolveLevelFor(llm, "light", { provider: "oxy-vllm", id: "qwen" }).followsMain, undefined, "지금 모델이 기본 모델이면 그대로");
  assert.equal(C.resolveLevelFor(llm, "light", { provider: "openai", id: "gpt" }).id, "qwen", "등록 안 된 모델이면 수준 그대로");
  assert.equal(C.resolveLevelFor(llm, "nope", haiku), null);
  // compaction 경계: 끝에서 8K 만, 도구 결과 앞에서는 자르지 않는다
  const K = await import("../agent/extensions/oxy-flow/compact.ts");
  const msg = (id: string, role: string, chars: number) => ({ id, type: "message", message: { role, content: "x".repeat(chars) } });
  const entries = [msg("a", "user", 30000), msg("b", "assistant", 30000), msg("c", "toolResult", 30000), msg("d", "user", 9000), msg("e", "assistant", 9000), msg("f", "toolResult", 15000)];
  assert.equal(K.tighterCut(entries, "a", 8000), "e", "끝(f 5K + e 3K)에서 8K 가 되는 경계");
  assert.equal(K.tighterCut(entries, "a", 9000), "d", "e 까지는 모자라고 f 는 도구 결과라 d");
  assert.equal(K.tighterCut(entries, "e", 8000), "e", "pi 경계보다 앞으로 가지 않는다");
  assert.equal(K.tighterCut(entries, "zz", 8000), "zz");
  assert.equal(K.isCutPoint({ type: "message", message: { role: "toolResult" } }), false);
});

test("oxy-rate 한도 대기: RPM · TPM 슬라이딩 윈도우 대기 시간 · 429 대기 시각 · 프로세스 사이 공유 (rate-limit-spec)", async () => {
  const L = await import("../agent/extensions/oxy-rate/limiter.ts");
  const { RateStore } = await import("../agent/extensions/oxy-rate/store.ts");
  const { mkdtempSync, rmSync, readdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const t0 = 10_000_000;
  const ev = (sec: number, tokens = 0) => ({ at: t0 + sec * 1000, tokens });
  // RPM 3: 세 번째까지 바로, 네 번째는 첫 요청이 윈도우를 벗어날 때까지
  const three = [ev(0), ev(10), ev(20)];
  assert.deepEqual(L.planWait(three.slice(0, 2), t0 + 25_000, { rpm: 3 }, 0), { waitMs: 0, reason: null });
  assert.deepEqual(L.planWait(three, t0 + 25_000, { rpm: 3 }, 0), { waitMs: 35_000, reason: "rpm" });
  assert.deepEqual(L.planWait(three, t0 + 61_000, { rpm: 3 }, 0), { waitMs: 0, reason: null }, "60초 지나면 빠진다");
  // TPM 10K: 6K + 3K 가 있으면 2K 요청은 6K 가 빠질 때까지
  const toks = [ev(0, 6000), ev(30, 3000)];
  assert.deepEqual(L.planWait(toks, t0 + 40_000, { tpm: 10_000 }, 2000), { waitMs: 20_000, reason: "tpm" });
  assert.deepEqual(L.planWait(toks, t0 + 40_000, { tpm: 10_000 }, 1000), { waitMs: 0, reason: null });
  assert.deepEqual(L.planWait([], t0, { tpm: 10_000 }, 50_000), { waitMs: 0, reason: null, overLimit: true }, "요청 하나가 한도보다 크면 기다려도 소용없어 보낸다");
  // 둘 다면 더 긴 쪽 · 429 로 막힌 시각이 먼저
  assert.deepEqual(L.planWait([ev(0), ev(5, 9000), ev(50)], t0 + 55_000, { rpm: 3, tpm: 10_000 }, 2000), { waitMs: 10_000, reason: "tpm" });
  assert.deepEqual(L.planWait([], t0, { rpm: 3 }, 0, t0 + 7000), { waitMs: 7000, reason: "blocked" });
  assert.deepEqual(L.usage([ev(0, 100), ev(30, 200), ev(-70, 999)], t0 + 40_000), { rpm: 2, tpm: 300 });
  // 429 대기 시각: Retry-After 초 · 날짜, x-ratelimit-reset-*, 없으면 기본 10초
  assert.equal(L.retryAt({ "Retry-After": "12" }, t0), t0 + 12_000);
  assert.equal(L.retryAt({ "retry-after": new Date(t0 + 5000).toUTCString() }, t0) >= t0 + 4000, true);
  assert.equal(L.retryAt({ "x-ratelimit-reset-requests": "1.5s", "x-ratelimit-reset-tokens": "6m0s" }, t0), t0 + 360_000);
  assert.equal(L.retryAt({}, t0), t0 + 10_000);
  assert.deepEqual([L.parseDuration("250ms"), L.parseDuration("2m30s"), L.parseDuration("x")], [250, 150_000, null]);
  // 기다리는 동안의 글: 남은 초 (사용자 2026-11-14)
  assert.deepEqual([L.pendingText("rpm", 16_200), L.pendingText("tpm", 400), L.pendingText("blocked", 9000)],
    ["Pending for 17 sec: RPM Limit", "Pending for 1 sec: TPM Limit", "Pending for 9 sec: Server Limit"]);
  // Flow Monitor 의 Current Task 맨 위 (live.json 의 pending)
  const LV = await import("../agent/extensions/oxy-monitor/live.ts");
  const MM = await import("../agent/extensions/oxy-monitor/model.ts");
  let lv = LV.reduceLive(LV.emptyLive(1, t0), { type: "pending", reason: "rpm", until: t0 + 12_000 }, t0);
  assert.equal(MM.currentWorkRows(lv, 35, t0 + 2000)[0].text, "Pending for 10 sec: RPM Limit");
  const thinkingWait = LV.reduceLive(LV.reduceLive(LV.emptyLive(1, t0), { type: "agent_start" }, t0), { type: "pending", reason: "rpm", until: t0 + 12_000 }, t0);
  assert.deepEqual(MM.currentWorkRows(thinkingWait, 35, t0 + 2000).map((r: any) => r.text).filter(Boolean), ["Pending for 10 sec: RPM Limit"], "대기 중에는 응답 생성 중을 보이지 않는다");
  lv = LV.reduceLive(lv, { type: "pending", reason: null, until: 0 }, t0 + 3000);
  assert.equal(MM.currentWorkRows(lv, 35, t0 + 3000)[1].text, "-", "대기가 끝나면 사라진다");
  // 공유: 프로세스 둘(본 대화 · subagent)의 기록을 더하고, 429 멈춤도 함께 본다
  const dir = mkdtempSync(join(tmpdir(), "oxyrate-"));
  try {
    const a = new RateStore(dir, "vllm", process.pid), b = new RateStore(dir, "vllm", process.pid + 100000);
    const now = Date.now();
    const e1 = a.add(now - 5000, 1000); b.add(now - 4000, 500);
    a.settle(e1, 1800, now - 3000);
    b.block(now + 9000, now);
    const all = a.readAll(now);
    assert.deepEqual([all.events.length, L.usage(all.events, now).tpm, all.blockedUntil, all.processes], [2, 2300, now + 9000, 2]);
    assert.deepEqual(readdirSync(join(dir, "rate", "vllm")).length, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  // 연결 설정: request.rpm · tpm 은 0 이상의 정수
  const C = await import("../scripts/llm-connections.mjs");
  const llm: any = { version: 1, connections: [{ id: "vllm", kind: "vllm", baseUrl: "http://x/v1", request: { rpm: 20, tpm: -1 }, models: [{ id: "m", contextWindow: 1, maxOutput: 1 }] }], main: { connection: "vllm", model: "m" } };
  assert.deepEqual(C.validateLlm(llm).filter((e: string) => e.includes("request.")), ["vllm: request.tpm 는 0 이상의 정수여야 함: -1"]);
});

test("oxygen-pi-tui vLLM 요청 속도: 1분 슬라이딩 윈도우 RPM · TPM, 금액 자리에 (pi-tui-spec §6.1)", async () => {
  const R = await import("../agent/extensions/oxygen-pi-tui/rate.ts");
  const E = await import("../agent/extensions/oxygen-pi-tui/editor.ts");
  const r = new R.RateWindow();
  const t0 = 1_000_000;
  r.request(t0); r.tokens(t0 + 2000, 1200);
  r.request(t0 + 30_000); r.tokens(t0 + 31_000, 800);
  assert.deepEqual(r.stats(t0 + 40_000), { rpm: 2, tpm: 2000 });
  assert.deepEqual(r.stats(t0 + 62_500), { rpm: 1, tpm: 800 }, "60초 지난 것은 빠진다 (슬라이딩)");
  assert.equal(r.active(t0 + 92_000), false);
  assert.equal(R.rateLabel({ rpm: 3, tpm: 12_400 }), "3 rpm · 12.4K tpm");
  assert.equal(R.rateLabel({ rpm: 0, tpm: 0 }), "0 rpm · 0 tpm");
  assert.equal(R.rateLabel({ rpm: 40, tpm: 250_000 }), "40 rpm · 250K tpm");
  assert.equal(R.rateLabel({ rpm: 3, tpm: 12_400, limits: { rpm: 20, tpm: 100_000 } }), "3/20 rpm · 12.4K/100K tpm", "한도가 있으면 함께");
  assert.equal(R.rateFull({ rpm: 20, tpm: 0, limits: { rpm: 20 } }), true);
  assert.equal(R.rateFull({ rpm: 3, tpm: 0, limits: {} }), false);
  assert.equal(R.usageTokens({ input: 1000, output: 200, cacheRead: 50 }), 1250);
  const llm = { connections: [{ id: "vllm", kind: "vllm" }, { id: "anthropic-claude", kind: "anthropic" }] };
  assert.equal(R.isVllmProvider("oxy-vllm", llm), true);
  assert.equal(R.isVllmProvider("oxy-anthropic-claude", llm), false);
  assert.equal(R.isVllmProvider("anthropic", llm), false);
  // 푸터: vLLM 이면 금액 대신, 좁으면 ctx 만
  assert.equal(E.usageLabel({ percent: 23, tokens: 29000, contextWindow: 128000, cost: 0.01, rate: "3 rpm · 12.4K tpm" }, "wide"), "ctx 23% · 29K/128K · 3 rpm · 12.4K tpm");
  assert.equal(E.usageLabel({ percent: 23, tokens: 29000, contextWindow: 128000, cost: 0.012 }, "wide"), "ctx 23% · 29K/128K · $0.012");
  assert.equal(E.usageLabel({ percent: 23, rate: "3 rpm · 0 tpm" }, "narrow"), "ctx 23%");
});

test("oxygen-pi-tui 기본 도구 한 줄: read · write · edit · grep 문장 (pi-tui-spec §7.6)", async () => {
  const P = await import("../agent/extensions/oxygen-pi-tui/tools/primitive.ts");
  const flat = (v: any) => v.verb + " " + v.target + (v.parts ? v.parts.map((x: any) => x.text).join("") : v.detail ?? "");
  assert.equal(flat(P.readSentence("sample.txt", 12, undefined, false)), "Read sample.txt, 12 lines");
  assert.equal(flat(P.readSentence("a.ts", 1, undefined, false)), "Read a.ts, 1 line");
  assert.equal(flat(P.readSentence("big.log", 2000, 12400, false)), "Read big.log, 2,000 of 12,400 lines");
  assert.equal(flat(P.readSentence("x.png", 0, undefined, true)), "Read x.png, image");
  assert.equal(flat(P.writeSentence("notes.md", 3)), "Wrote notes.md, 3 lines");
  assert.equal(flat(P.editSentence("sample.txt", 1, 1)), "Edited sample.txt, +1 -1");
  assert.deepEqual(P.editSentence("a", 2, 0).parts!.map((x: any) => x.tone), ["text", "success", "text", "error"]);
  assert.equal(flat(P.grepSentence("/x/ in src", 5, 2)), "Searched /x/ in src, 5 matches in 2 files");
  assert.equal(flat(P.grepSentence("/x/ in src", 0, 0)), "Searched /x/ in src, no matches");
  assert.equal(flat(P.grepSentence("/x/ in .", 1, 1, { limit: 100, lines: true })), "Searched /x/ in ., 1 match in 1 file, stopped at 100 matches, some lines cut");
  assert.equal(P.grepSentence("p", 1, 1, { size: true }).parts!.at(-1)!.tone, "warning");
  assert.equal(flat(P.runningSentence("read", "a.ts")), "Reading a.ts..");
  assert.equal(flat(P.failSentence("read", "nope.txt", "ENOENT: no such file")), "Read nope.txt failed.., ENOENT: no such file");
  assert.deepEqual([...P.ONE_LINE_TOOLS].sort(), ["edit", "grep", "read", "write"]);
});

test("oxygen-pi-tui 시스템 작업 줄: flow_plan · flow_note · flow_show 를 짧은 문장으로 (pi-tui-spec §7.5)", async () => {
  const S = await import("../agent/extensions/oxygen-pi-tui/tools/system.ts");
  const res = "Updated p1 [done].\n- p1 [done] Write a.txt\n- p2 [doing] Write b.txt (commits n2)\n  - p2.1 [todo] sub one\nNext: p2 Write b.txt";
  assert.equal(S.systemSentence("flow_plan", { action: "update", id: "p1", status: "done" }, res, false), "Finished [1/2] Write a.txt!");
  assert.equal(S.systemSentence("flow_plan", { action: "update", id: "p2", status: "doing" }, res, false), "Started [2/2] Write b.txt..");
  assert.equal(S.systemSentence("flow_plan", { action: "update", id: "p2.1", status: "dropped" }, res, false), "Dropped [1/1] sub one..");
  assert.equal(S.systemSentence("flow_plan", { action: "set", items: [{ text: "a", children: [{ text: "x" }, { text: "y" }] }, { text: "b" }] }, "Plan saved.", false), "Plan set, 2 tasks, 2 sub-tasks");
  assert.equal(S.systemSentence("flow_plan", { action: "add", text: "Report" }, "Added p3.\n- p1 [done] A\n- p2 [done] B\n- p3 [todo] Report", false), "Task added, [3/3] Report");
  assert.equal(S.systemSentence("flow_plan", { action: "update", id: "p9", status: "done" }, 'unknown item "p9". Items: p1 p2', true), 'Plan update failed.., unknown item "p9". Items: p1 p2');
  assert.equal(S.systemSentence("flow_note", { kind: "decision", text: "Use JWT", why: "stateless" }, "Recorded decision.", false), "Decision noted, Use JWT");
  assert.equal(S.systemSentence("flow_note", { kind: "next", text: "브라우저 확인" }, "Recorded next.", false), "Next step noted, 브라우저 확인");
  assert.equal(S.systemSentence("flow_note", { kind: "done", text: "" }, "Recorded done.", false), "Flow finished!");
  assert.equal(S.systemSentence("flow_show", {}, "[oxy-flow] Task state …", false), "Flow log read");
  assert.equal(S.systemSentence("flow_show", { query: "JWT" }, "…", false), 'Decisions searched, "JWT"');
  assert.deepEqual(S.systemDetails({ action: "update", id: "p1", status: "done" }, "Updated p1 [done].\n"), ['action="update" id="p1" status="done"', "Updated p1 [done]."]);
  assert.ok(S.SYSTEM_TOOLS.has("flow_plan") && !S.SYSTEM_TOOLS.has("bash"));
  const U = await import("../agent/extensions/oxygen-pi-tui/user.ts");
  assert.equal(U.markUser("hello"), "\x1b]8;;\x07> hello", "인용문이 되지 않게 보이는 것이 없는 코드를 앞에");
  assert.equal(U.markUser(U.markUser("hi")), "\x1b]8;;\x07> hi");
  assert.equal(U.markUser("# 제목\n> 인용"), "\x1b]8;;\x07> # 제목\n> 인용", "본문이 # 나 > 로 시작해도 앞에 한 번만");
  const { pathToFileURL } = await import("node:url");
  const tui: any = await import(pathToFileURL(join(import.meta.dirname, "..", "vendor", "pi", "node_modules", "@earendil-works", "pi-tui", "dist", "index.js")).href);
  const plain = new Proxy({}, { get: (_, k) => (k === "highlightCode" ? undefined : (x: string) => x) });
  for (const body of ["hello", "x](http://a)", "a](b) and [c](d)", "# h", "> q"]) {
    const rows: string[] = new tui.Markdown(U.markUser(body), 1, 0, plain, { color: (x: string) => x, bgColor: (x: string) => x }, { preserveBackslashEscapes: true }).render(40);
    assert.ok(tui.stripTerminalSequences(rows[0]).startsWith(` > ${body.slice(0, 2)}`), JSON.stringify(rows[0]));
    assert.equal(tui.visibleWidth(rows[0]), 40, "표시 코드는 폭이 0 이다");
  }
  assert.ok(!U.markUser("x").includes("\u2060"), "폭 0 글자는 더 쓰지 않는다 (터미널마다 폭을 다르게 센다)");
});

test("비정상 종료 뒤 회수: 신원이 같은 프로세스만 끝내고, 판정하지 못하면 끝내지 않고 폴더를 남긴다 (job-lifecycle-spec §3.2)", async () => {
  const P = await import("../agent/extensions/_lib/proc.ts");
  const { reclaimRuns } = await import("../agent/extensions/oxy-jobs/reclaim.ts");
  const { ReclaimLog, readReclaim, runDirName, pruneRuns } = await import("../agent/extensions/oxy-jobs/state.ts");
  const { msysWinPid } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, readFileSync } = await import("node:fs");
  const { spawn } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const base = mkdtempSync(join(tmpdir(), "oxy-reclaim-")), jobs = join(base, "jobs");
  const kids: ReturnType<typeof spawn>[] = [];
  const child = () => { const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" }); kids.push(c); return c; };
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const t0 = Date.now();
  // 죽은 pi 의 실행 폴더(주인 pid 999999)에 reclaim.json 을 둔다
  let n = 0;
  const mkRun = (entries: Array<{ id: string; kind: "bash" | "agent"; pid: number; spawnedAt: number }>) => {
    const dir = join(jobs, runDirName(999999, t0 - 100_000 + ++n)); mkdirSync(join(dir, "logs"), { recursive: true });
    writeFileSync(join(dir, "reclaim.json"), JSON.stringify({ version: 1, pid: 999999, startedAt: t0 - 100_000, closed: false, jobs: entries }));
    return dir;
  };
  const killed: number[] = [];
  const kill = (e: { pid: number }) => { killed.push(e.pid); try { process.kill(e.pid); } catch { /* 이미 없음 */ } };
  const created = (m: Map<number, number> | null) => P.setCreationTimeQuery(() => m);
  try {
    // 같은 프로세스 → 끝내고 회수 기록 · closed, 폴더는 남는다
    const a = child(), dirA = mkRun([{ id: "job-1", kind: "bash", pid: a.pid!, spawnedAt: t0 }]);
    created(new Map([[a.pid!, t0 - 500]]));
    let r = reclaimRuns(jobs, { shell: "bash", kill, lookup: () => null });
    assert.equal(r.killed, 1); assert.deepEqual(killed, [a.pid]); assert.deepEqual(r.pending, []);
    const recA = readReclaim(dirA)!;
    assert.equal(recA.closed, true); assert.equal(recA.reclaimed?.[0].id, "job-1"); assert.equal(recA.jobs[0].ended, true);
    assert.equal(existsSync(dirA), true);
    r = reclaimRuns(jobs, { shell: "bash", kill, lookup: () => null });
    assert.equal(r.killed, 0, "회수를 마친 폴더는 다시 보지 않는다");

    // pid 가 다시 쓰인 다른 프로세스(기록보다 늦게 만들어짐) → 끝내지 않는다. 그 기록은 끝난 것으로 본다
    killed.length = 0;
    const b = child(), dirB = mkRun([{ id: "job-1", kind: "bash", pid: b.pid!, spawnedAt: t0 }]);
    created(new Map([[b.pid!, t0 + 60_000]]));
    r = reclaimRuns(jobs, { shell: "bash", kill, lookup: () => null });
    assert.deepEqual(killed, []); assert.equal(alive(b.pid!), true);
    assert.equal(readReclaim(dirB)!.closed, true);

    // 조회 실패(unknown) → 끝내지 않고 폴더를 pending 으로 남긴다. pruneRuns 가 except 로 받으면 지우지 않는다
    const c = child(), dirC = mkRun([{ id: "job-1", kind: "bash", pid: c.pid!, spawnedAt: t0 }]);
    created(null);
    r = reclaimRuns(jobs, { shell: "bash", kill, lookup: () => null });
    assert.deepEqual(killed, []); assert.deepEqual(r.pending, [dirC]); assert.equal(alive(c.pid!), true);
    assert.equal(readReclaim(dirC)!.closed, false);
    pruneRuns(jobs, 0, [dirC]); assert.equal(existsSync(dirC), true, "회수하지 못한 폴더는 정리하지 않는다");
    // 다음 세션: 조회가 되면 끝낸다
    created(new Map([[c.pid!, t0 - 500]]));
    r = reclaimRuns(jobs, { shell: "bash", kill, lookup: () => null });
    assert.deepEqual(killed, [c.pid]); assert.deepEqual(r.pending, []); assert.equal(readReclaim(dirC)!.closed, true);

    // 기록한 bash.exe 는 없고 MSYS bash 만 남은 경우: pid 파일의 MSYS pid → Windows pid 로 신원을 본다. 찾지 못하면(조회 실패) 남긴다
    killed.length = 0;
    const d = child(), dirD = mkRun([{ id: "job-1", kind: "bash", pid: 999998, spawnedAt: t0 }]);
    created(new Map([[d.pid!, t0 + 1000]]));
    r = reclaimRuns(jobs, { shell: "bash", kill, lookup: () => undefined });
    assert.deepEqual(r.pending, [dirD]); assert.deepEqual(killed, []);
    const via: string[] = [];
    r = reclaimRuns(jobs, { shell: "bash", kill: (_e, _dir, v) => { via.push(v); d.kill(); }, lookup: () => ({ winPid: d.pid! }) });
    assert.deepEqual(via, ["msys"]); assert.equal(readReclaim(dirD)!.closed, true); assert.equal(readReclaim(dirD)!.reclaimed?.[0].id, "job-1");

    // subagent: 자식 pi 와 sub/<작업 id> 의 셸 작업을 같은 폴더 회수로 끝낸다. 주인 pi 가 살아 있는(박동이 신선한) 폴더는 건드리지 않는다
    killed.length = 0;
    const e = child(), f = child();
    const dirE = mkRun([{ id: "job-1", kind: "agent", pid: e.pid!, spawnedAt: t0 }]);
    mkdirSync(join(dirE, "sub", "job-1", "logs"), { recursive: true });
    writeFileSync(join(dirE, "sub", "job-1", "reclaim.json"), JSON.stringify({ version: 1, pid: e.pid, startedAt: t0, closed: false, jobs: [{ id: "job-1", kind: "bash", pid: f.pid, spawnedAt: t0 }] }));
    const g = child(), liveDir = join(jobs, runDirName(g.pid!, t0 - 1000)); mkdirSync(liveDir, { recursive: true });
    writeFileSync(join(liveDir, "reclaim.json"), JSON.stringify({ version: 1, pid: g.pid, startedAt: t0 - 1000, closed: false, jobs: [{ id: "job-1", kind: "bash", pid: g.pid, spawnedAt: t0 }] }));
    writeFileSync(join(liveDir, "state.json"), JSON.stringify({ version: 1, pid: g.pid, startedAt: t0 - 1000, updatedAt: Date.now(), closed: false }));
    created(new Map([[e.pid!, t0 - 500], [f.pid!, t0 - 500], [g.pid!, t0 - 500]]));
    r = reclaimRuns(jobs, { shell: "bash", kill, lookup: () => null });
    assert.deepEqual(killed, [e.pid, f.pid]);
    assert.equal(readReclaim(join(dirE, "sub", "job-1"))!.closed, true);
    assert.equal(alive(g.pid!), true); assert.equal(readReclaim(liveDir)!.closed, false, "살아 있는 실행은 건드리지 않는다");
    // except(지금 실행)도 건드리지 않는다
    const h = child(); const dirH = mkRun([{ id: "job-1", kind: "bash", pid: h.pid!, spawnedAt: t0 }]);
    created(new Map([[h.pid!, t0 - 500]]));
    reclaimRuns(jobs, { shell: "bash", kill, lookup: () => null, except: [dirH] }); assert.equal(alive(h.pid!), true);
  } finally {
    P.setCreationTimeQuery(null);
    for (const k of kids) try { k.kill(); } catch { /* 이미 끝남 */ }
    rmSync(base, { recursive: true, force: true });
  }

  // 기록 쓰기: 띄우면 신원 기록(pid · spawnedAt)이 남고, 끝나면 ended
  const dir = mkdtempSync(join(tmpdir(), "oxy-reclaimlog-"));
  try {
    const log = new ReclaimLog(join(dir, "run"), 4242, 1000);
    const before = Date.now();
    log.start("job-1", "bash", 77);
    const w = readReclaim(join(dir, "run"))!;
    assert.deepEqual([w.pid, w.startedAt, w.closed, w.jobs[0].id, w.jobs[0].kind, w.jobs[0].pid, w.jobs[0].spawnedAt >= before], [4242, 1000, false, "job-1", "bash", 77, true]);
    assert.equal(existsSync(join(dir, "run", "state.json")), false, "state.json 과 따로: 화면이 없어도 쓴다");
    log.end("job-1"); assert.equal(readReclaim(join(dir, "run"))!.jobs[0].ended, true);
    log.note("이전 세션이 남긴 작업 1개를 정리했습니다"); assert.match(readFileSync(join(dir, "run", "reclaim.json"), "utf8"), /정리했습니다/);
  } finally { rmSync(dir, { recursive: true, force: true }); }

  const ps = "      PID    PPID    PGID     WINPID   TTY         UID    STIME COMMAND\n    20889       1   20889      28124  cons0    197609 10:00:00 /usr/bin/bash\n I   30001   20889   30001       4412  cons0    197609 10:00:01 /usr/bin/sleep\n";
  assert.equal(msysWinPid(ps, "20889"), 28124); assert.equal(msysWinPid(ps, "30001"), 4412); assert.equal(msysWinPid(ps, "5"), null);
});

test("비정상 종료 뒤 회수: 주인은 한 번에 묻고, 끝내기 직전에는 저장한 결과가 아니라 새로 묻는다", async () => {
  const P = await import("../agent/extensions/_lib/proc.ts");
  const { reclaimRuns } = await import("../agent/extensions/oxy-jobs/reclaim.ts");
  const { readReclaim, runDirName } = await import("../agent/extensions/oxy-jobs/state.ts");
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { spawn } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const base = mkdtempSync(join(tmpdir(), "oxy-reclaim2-")), jobs = join(base, "jobs");
  const kids: ReturnType<typeof spawn>[] = [];
  const child = () => { const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" }); kids.push(c); return c; };
  const t0 = Date.now();
  const mkRun = (owner: number, startedAt: number, entries: Array<{ id: string; kind: "bash" | "agent"; pid: number; spawnedAt: number }>) => {
    const dir = join(jobs, runDirName(owner, startedAt)); mkdirSync(join(dir, "logs"), { recursive: true });
    writeFileSync(join(dir, "reclaim.json"), JSON.stringify({ version: 1, pid: owner, startedAt, closed: false, jobs: entries }));
    return dir;
  };
  try {
    // 주인 pid 가 살아 있지만 폴더보다 늦게 만든 프로세스(pid 재사용): 폴더가 셋이어도 조회는 한 번
    const owners = [child(), child(), child()];
    const dirs = owners.map((o, i) => mkRun(o.pid!, t0 - 100_000 + i, [{ id: "job-1", kind: "bash", pid: 999990 + i, spawnedAt: t0 - 100_000 }]));
    let asked: number[][] = [];
    P.setCreationTimeQuery((pids: number[]) => { asked.push(pids); return new Map(pids.map((p) => [p, t0])); });
    reclaimRuns(jobs, { shell: "bash", kill: () => { throw new Error("끝내면 안 된다"); }, lookup: () => null });
    assert.equal(asked.length, 1, "주인 판정은 한 번의 조회");
    assert.deepEqual([...asked[0]].sort(), owners.map((o) => o.pid!).sort());
    for (const d of dirs) assert.equal(readReclaim(d)!.closed, true);

    // 끝내기 직전 확인: 앞 항목을 끝내는 사이 뒤 항목의 pid 를 다른 프로세스가 쓰게 됐다 → 저장한 결과("같다")가 아니라 새 조회를 따른다
    const e = child(), f = child();
    const dir = mkRun(999999, t0 - 100_000 + 10, [{ id: "job-1", kind: "agent", pid: e.pid!, spawnedAt: t0 }, { id: "job-2", kind: "bash", pid: f.pid!, spawnedAt: t0 }]);
    let cur = new Map([[e.pid!, t0 - 500], [f.pid!, t0 - 500]]);
    P.setCreationTimeQuery(() => cur);
    const killed: number[] = [];
    reclaimRuns(jobs, { shell: "bash", lookup: () => null, kill: (en) => {
      killed.push(en.pid);
      if (en.pid === e.pid) { cur = new Map([[f.pid!, t0 + 60_000]]); e.kill(); }
    } });
    assert.deepEqual(killed, [e.pid], "pid 가 다시 쓰인 뒤 항목은 끝내지 않는다");
    assert.equal(kids[kids.indexOf(f)].exitCode, null);
    assert.equal(readReclaim(dir)!.jobs[1].ended, true);
  } finally {
    P.setCreationTimeQuery(null);
    for (const k of kids) if (k.exitCode === null) k.kill();
    rmSync(base, { recursive: true, force: true });
  }
});

test("회수 기록: 깨끗이 끝난 실행은 닫혀 다음 세션이 주인을 묻지 않고, 쓴 적 없는 기록은 폴더를 만들지 않는다", async () => {
  const P = await import("../agent/extensions/_lib/proc.ts");
  const { reclaimRuns } = await import("../agent/extensions/oxy-jobs/reclaim.ts");
  const { ReclaimLog, readReclaim, runDirName } = await import("../agent/extensions/oxy-jobs/state.ts");
  const { mkdtempSync, rmSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const base = mkdtempSync(join(tmpdir(), "oxy-reclaim-close-")), jobs = join(base, "jobs");
  try {
    new ReclaimLog(join(jobs, "never"), 1, 1).close();
    assert.equal(existsSync(join(jobs, "never")), false, "작업을 띄운 적 없는 세션은 폴더를 만들지 않는다");
    const dir = join(jobs, runDirName(process.pid, Date.now() - 100_000));
    const lg = new ReclaimLog(dir, process.pid, Date.now() - 100_000);
    lg.start("job-1", "bash", 5);
    assert.equal(readReclaim(dir)!.closed, false);
    lg.close();
    const w = readReclaim(dir)!; assert.deepEqual([w.closed, w.jobs.length], [true, 1]);
    lg.end("job-1"); assert.equal(readReclaim(dir)!.closed, true, "나중에 프로세스가 끝나 기록을 고쳐 써도 닫힌 채");
    // 닫힌 폴더는 주인(살아 있는 프로세스) 조회도 하지 않는다
    let asked = 0; P.setCreationTimeQuery(() => { asked++; return new Map(); });
    const r = reclaimRuns(jobs, { shell: "bash", kill: () => { throw new Error("끝내면 안 된다"); }, lookup: () => null });
    assert.deepEqual([r.killed, r.pending, asked], [0, [], 0]);
  } finally { P.setCreationTimeQuery(null); rmSync(base, { recursive: true, force: true }); }
});

test("oxy-bash-timeout: foreground bash 에 기본 시간 제한을 넣고, 모델이 준 값은 상한까지만 (docs/job-lifecycle-spec.md §5, D1)", async () => {
  const T = await import("../agent/extensions/oxy-bash-timeout.ts");
  const keys = ["OXY_BASH_TIMEOUT", "OXY_BASH_TIMEOUT_MAX"];
  const saved = keys.map((k) => process.env[k]);
  const load = (env: Record<string, string | undefined>) => {
    for (const k of keys) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
    const h: Record<string, (e: any) => any> = {};
    T.default({ on: (n: string, f: (e: any) => any) => { h[n] = f; } } as any);
    return h;
  };
  const call = (h: Record<string, (e: any) => any>, toolName: string, input: Record<string, unknown>) => { h.tool_call({ toolName, input }); return input.timeout; };
  try {
    const h = load({});
    assert.equal(call(h, "bash", { command: "ls" }), 120, "값이 없으면 기본 120초");
    assert.equal(call(h, "bash", { command: "ls", timeout: 30 }), 30, "상한보다 낮은 값은 그대로");
    assert.equal(call(h, "bash", { command: "ls", timeout: 600 }), 600, "상한과 같으면 그대로");
    assert.equal(call(h, "bash", { command: "ls", timeout: 5000 }), 600, "상한보다 크면 600초로 줄임");
    assert.equal(call(h, "bash", { command: "ls", timeout: 0 }), 0, "잘못된 값은 pi 가 거절하게 둔다");
    assert.equal(call(h, "read", { path: "a" }), undefined, "다른 도구는 건드리지 않는다");
    assert.equal(call(h, "powershell", { command: "dir" }), undefined, "foreground bash 만: powershell 은 건드리지 않는다");
    const o = load({ OXY_BASH_TIMEOUT: "3", OXY_BASH_TIMEOUT_MAX: "10" });
    assert.equal(call(o, "bash", { command: "ls" }), 3, "환경변수가 기본값을 바꾼다");
    assert.equal(call(o, "bash", { command: "ls", timeout: 99 }), 10, "환경변수가 상한을 바꾼다");
    assert.equal(call(load({ OXY_BASH_TIMEOUT: "900" }), "bash", { command: "ls" }), 600, "기본값이 상한보다 크면 상한");
    assert.equal(call(load({ OXY_BASH_TIMEOUT: "abc", OXY_BASH_TIMEOUT_MAX: "-1" }), "bash", { command: "ls" }), 120, "잘못된 환경변수는 기본값");

    // 시간이 지나 끝났을 때만 결과에 background 안내를 덧붙인다
    const text = (c: unknown) => (c as any[]).map((x) => x.text).join("\n");
    const timedOut = { toolName: "bash", isError: true, input: {}, content: [{ type: "text", text: "partial\n\nCommand timed out after 3 seconds" }] };
    const r = await h.tool_result(timedOut);
    assert.match(text(r.content), /Command timed out after 3 seconds/);
    assert.match(text(r.content), /background tool/);
    assert.ok(text(r.content).split("\n").pop()!.length < 200, "안내는 짧은 한 문장");
    assert.equal(await h.tool_result({ toolName: "bash", isError: true, input: {}, content: [{ type: "text", text: "exit 1" }] }), undefined);
    assert.equal(await h.tool_result({ toolName: "powershell", isError: true, input: {}, content: [{ type: "text", text: "Command timed out after 3 seconds" }] }), undefined, "powershell 결과에는 안내를 붙이지 않는다");
    assert.equal(await h.tool_result({ toolName: "bash", isError: false, input: {}, content: [{ type: "text", text: "Command timed out after 3 seconds" }] }), undefined, "출력에 그 글이 있어도 오류가 아니면");
  } finally {
    keys.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; });
  }
});

test("oxy-bash-override: 실행 층에서만 MSYS pid 를 적고, 시간 초과 · 중단이면 그 그룹을 끝낸다 (docs/job-lifecycle-spec.md Q2)", async () => {
  const { mkdtempSync, existsSync, readdirSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { groupKillOps } = await import("../agent/extensions/_lib/fgbash.ts");
  const dir = mkdtempSync(join(tmpdir(), "oxy-fgbash-"));
  try {
    const run = async (inner: (cmd: string) => Promise<{ exitCode: number | null }>, o: { msys?: boolean } = {}) => {
      const seen: string[] = []; const killed: string[] = [];
      const ops = groupKillOps({ exec: async (cmd: string) => { seen.push(cmd); writeFileSync(/> '([^']+)';/.exec(cmd)![1], "4242"); return inner(cmd); } } as any,
        { dir, shell: () => "SH", kill: (sh: string, file: string) => killed.push(`${sh}|${existsSync(file)}`), msys: o.msys ?? true });
      let err: unknown = null; let res: any = null;
      try { res = await ops.exec("echo 'a'\nls", "/", { onData() {} }); } catch (e) { err = e; }
      return { seen, killed, err, res };
    };
    // 정상 종료: 명령 앞에 같은 줄 접두만 붙고(줄 번호 그대로), 끝내지 않고, pid 파일은 지운다
    let r = await run(async () => ({ exitCode: 0 }));
    assert.equal(r.res.exitCode, 0); assert.deepEqual(r.killed, []);
    assert.match(r.seen[0], /^printf %s "\$\$" > '[^'\n]+\.pid'; echo 'a'\nls$/);
    assert.deepEqual(readdirSync(dir), [], "pid 파일을 지운다");
    // 시간 초과 · 중단: 같은 오류를 그대로 던지고, pid 파일이 아직 있을 때 그룹을 끝낸다
    for (const msg of ["timeout:3", "aborted"]) {
      r = await run(async () => { throw new Error(msg); });
      assert.equal((r.err as Error).message, msg); assert.deepEqual(r.killed, ["SH|true"], msg);
      assert.deepEqual(readdirSync(dir), []);
    }
    // 다른 오류 (셸을 띄우지 못함 등)는 끝내지 않는다
    r = await run(async () => { throw new Error("spawn ENOENT"); });
    assert.deepEqual(r.killed, []);
    // MSYS 가 아니면 (비 Windows) 명령 그대로
    r = await run(async () => { throw new Error("timeout:3"); }, { msys: false });
    assert.equal(r.seen[0], "echo 'a'\nls"); assert.deepEqual(r.killed, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("oxy-bash-override: 동시에 도는 두 호출은 pid 파일이 다르고, 시간 초과는 그 호출의 그룹만 끝낸다", async () => {
  const { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { groupKillOps } = await import("../agent/extensions/_lib/fgbash.ts");
  const dir = mkdtempSync(join(tmpdir(), "oxy-fgbash-par-"));
  try {
    const killedPids: string[] = [];
    // 호출마다 따로 만든 ops (oxy-bash-override 가 호출마다 만드는 방식)
    const mk = (msysPid: string, inner: () => Promise<{ exitCode: number | null }>) => groupKillOps(
      { exec: async (cmd: string) => { writeFileSync(/> '([^']+)';/.exec(cmd)![1], msysPid); return inner(); } } as any,
      { dir, shell: () => "SH", kill: (_sh: string, file: string) => killedPids.push(readFileSync(file, "utf8")), msys: true });
    let releaseA!: () => void;
    const aGate = new Promise<void>((ok) => { releaseA = ok; });
    const a = mk("1111", async () => { await aGate; throw new Error("timeout:3"); });
    const b = mk("2222", async () => { await aGate; return { exitCode: 0 }; });
    const pa = a.exec("sleep 9", "/", { onData() {} }).catch((e: Error) => e.message);
    const pb = b.exec("sleep 9", "/", { onData() {} });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(readdirSync(dir).filter((f) => f.endsWith(".pid")).length, 2, "호출마다 다른 pid 파일");
    releaseA();
    assert.equal(await pa, "timeout:3");
    assert.deepEqual(killedPids, ["1111"], "시간 초과한 호출의 pid 만 끝낸다 (다른 호출의 것이 아님)");
    assert.equal((await pb).exitCode, 0);
    assert.deepEqual(readdirSync(dir), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("oxy-bash-override: pid 폴더를 만들 수 없으면 접두 없이 그대로 실행하고, 오래된 pid 파일은 한 번만 치운다", async () => {
  const { mkdtempSync, writeFileSync, existsSync, rmSync, utimesSync, mkdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { groupKillOps } = await import("../agent/extensions/_lib/fgbash.ts");
  const base = mkdtempSync(join(tmpdir(), "oxy-fgbash-mk-"));
  try {
    // 폴더가 있어야 할 자리에 파일이 있다: mkdir 이 실패한다
    const blocker = join(base, "blocker"); writeFileSync(blocker, "x");
    const seen: string[] = []; let killed = 0;
    const inner = { exec: async (cmd: string) => { seen.push(cmd); return { exitCode: 0 }; } } as any;
    const bad = groupKillOps(inner, { dir: join(blocker, "pids"), shell: () => "SH", kill: () => { killed++; }, msys: true });
    assert.equal((await bad.exec("echo hi", "/", { onData() {} })).exitCode, 0);
    assert.deepEqual(seen, ["echo hi"], "접두 없이 명령 그대로");
    assert.equal(killed, 0);

    // 오래된 .pid 파일(하루 넘음)만 지우고, 새 파일 · 다른 이름은 둔다. 같은 폴더는 프로세스당 한 번
    const dir = join(base, "pids"); mkdirSync(dir);
    const old = join(dir, "1-old.pid"), fresh = join(dir, "2-fresh.pid"), other = join(dir, "keep.txt");
    for (const f of [old, fresh, other]) writeFileSync(f, "1");
    const past = new Date(Date.now() - 2 * 86_400_000); utimesSync(old, past, past); utimesSync(other, past, past);
    const ops = groupKillOps(inner, { dir, shell: () => "SH", kill: () => {}, msys: true });
    await ops.exec("true", "/", { onData() {} });
    assert.deepEqual([existsSync(old), existsSync(fresh), existsSync(other)], [false, true, true]);
    writeFileSync(old, "1"); utimesSync(old, past, past);
    await ops.exec("true", "/", { onData() {} });
    assert.equal(existsSync(old), true, "두 번째 호출은 다시 치우지 않는다");
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("oxy-bash-override: 셸 경로는 pi 가 내장 bash 를 만들 때와 같이 정리한다 (/c/... → C:\\..., ~ → 홈)", async () => {
  const { normalizeShellPath: n } = await import("../agent/extensions/oxy-bash-override.ts");
  const { homedir } = await import("node:os");
  assert.equal(n(undefined, "win32"), undefined);
  assert.equal(n("/c/Program Files/Git/bin/bash.exe", "win32"), "C:\\Program Files\\Git\\bin\\bash.exe");
  assert.equal(n("/mnt/d/tools/bash.exe", "win32"), "D:\\tools\\bash.exe");
  assert.equal(n("/c", "win32"), "C:\\");
  assert.equal(n("C:/Program Files/Git/bin/bash.exe", "win32"), "C:/Program Files/Git/bin/bash.exe", "이미 Windows 경로면 그대로");
  assert.equal(n("//server/share/bash.exe", "win32"), "//server/share/bash.exe");
  assert.equal(n("~/bin/bash.exe", "linux"), join(homedir(), "bin/bash.exe"));
  assert.equal(n("/c/x/bash", "linux"), "/c/x/bash", "Windows 가 아니면 드라이브 경로로 바꾸지 않는다");
});

test("oxy-bash-override: pi 의 bash 도구와 설명 · 프롬프트 · 스키마가 같고, 다른 extension 은 원래 명령을 본다", async () => {
  const { pathToFileURL } = await import("node:url");
  const pi: any = await import(pathToFileURL(join(import.meta.dirname, "..", "vendor", "pi", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "index.js")).href);
  const O = await import("../agent/extensions/oxy-bash-override.ts");
  const registered: any[] = [];
  O.registerBashOverride({ registerTool: (t: any) => registered.push(t), getSettings: () => ({}) } as any, pi);
  assert.equal(registered.length, 1);
  const mine = registered[0]; const builtin = pi.createBashToolDefinition(process.cwd());
  for (const k of ["name", "label", "description", "promptSnippet"]) assert.equal(mine[k], builtin[k], k);
  assert.deepEqual(mine.promptGuidelines, builtin.promptGuidelines);
  assert.deepEqual(JSON.parse(JSON.stringify(mine.parameters)), JSON.parse(JSON.stringify(builtin.parameters)));
  assert.deepEqual(JSON.parse(JSON.stringify(mine.outputSchema)), JSON.parse(JSON.stringify(builtin.outputSchema)));
  assert.equal(typeof mine.execute, "function");

  // 다른 extension 이 보는 event.input: 시간 제한만 들어가고 command 는 원문 그대로
  const handlers: Record<string, ((e: any, c?: any) => any)[]> = {};
  const fake: any = { on: (n: string, f: any) => { (handlers[n] ??= []).push(f); } };
  for (const f of ["oxy-bash-guard", "oxy-bash-timeout", "oxy-loop-guard", "oxy-tool-hints"]) (await import(`../agent/extensions/${f}.ts`)).default(fake);
  const command = "cat pom.xml";
  const input: Record<string, unknown> = { command };
  for (const h of handlers.tool_call) await h({ toolName: "bash", input }, { cwd: process.cwd(), hasUI: false });
  assert.equal(input.command, command); assert.equal(input.timeout, 120);
  let hint = "";
  for (const h of handlers.tool_result) { const r = await h({ toolName: "bash", isError: false, input, content: [{ type: "text", text: "x" }] }); if (r) hint += JSON.stringify(r); }
  assert.match(hint, /read tool/, "oxy-tool-hints 가 원문 명령으로 판단");
});

// ---------------------------------------------------------------- 주기 점검 · 로그 상한 (job-lifecycle-spec §4 §5, 단계 6a · 7a)
const SWEEP_MIN = 60_000;
async function sweepRig() {
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const S = await import("../agent/extensions/oxy-jobs/sweep.ts");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "oxy-sweep-"));
  const mgr = new JobManager(dir, { maxBash: 4, maxAgents: 2 });
  const notes: string[] = [];
  const t0 = 1_700_000_000_000;
  const io = (over: Record<string, unknown> = {}) => ({
    notify: (_j: unknown, t: string) => { notes.push(t); }, stop: (j: any, r: string) => S.stopWithReason(mgr, j, r),
    heartbeat: () => null, waitingUntil: () => null, ...over,
  });
  const cfg = { intervalMs: 30_000, bashIdleMs: 10 * SWEEP_MIN, agentIdleMs: 15 * SWEEP_MIN, agentMaxMs: 60 * SWEEP_MIN, hungMs: 30_000 };
  const start = (kind: "bash" | "agent", at = t0) => { const j = mgr.create(kind, kind === "bash" ? "mvn verify" : "scout: dig", true); j.state = "running"; j.startedAt = at; return j; };
  return { mgr, S, notes, t0, io, cfg, start };
}

test("주기 점검: 설정 기본값(30초 · 10분 · 15분 · 60분)과 시험용 밀리초 값", async () => {
  const { sweepConfig } = await import("../agent/extensions/oxy-jobs/sweep.ts");
  const keys = ["OXY_JOBS_SWEEP_SEC", "OXY_JOBS_SWEEP_MS", "OXY_JOBS_IDLE_NOTICE", "OXY_JOBS_IDLE_NOTICE_MS", "OXY_SUBAGENT_IDLE_NOTICE", "OXY_SUBAGENT_IDLE_NOTICE_MS", "OXY_SUBAGENT_MAX_MINUTES", "OXY_SUBAGENT_MAX_MS"];
  const saved = keys.map((k) => process.env[k]);
  try {
    for (const k of keys) delete process.env[k];
    assert.deepEqual(sweepConfig(), { intervalMs: 30_000, bashIdleMs: 600_000, agentIdleMs: 900_000, agentMaxMs: 3_600_000, hungMs: 30_000 });
    process.env.OXY_JOBS_SWEEP_SEC = "5"; process.env.OXY_SUBAGENT_MAX_MINUTES = "2"; process.env.OXY_JOBS_IDLE_NOTICE_MS = "1500";
    const c = sweepConfig();
    assert.equal(c.intervalMs, 5000); assert.equal(c.agentMaxMs, 120_000); assert.equal(c.bashIdleMs, 1500);
  } finally { keys.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; }); }
});

test("비대화형 대기: 기본은 subagent 총 시간 한도 + 5분(65분)이고 한도를 따라가며, OXY_JOBS_WAIT_MS 가 먼저다", async () => {
  const { jobsWaitMs } = await import("../agent/extensions/oxy-jobs/sweep.ts");
  const keys = ["OXY_JOBS_WAIT_MS", "OXY_SUBAGENT_MAX_MINUTES", "OXY_SUBAGENT_MAX_MS"];
  const saved = keys.map((k) => process.env[k]);
  try {
    for (const k of keys) delete process.env[k];
    assert.equal(jobsWaitMs(), 65 * 60_000);
    process.env.OXY_SUBAGENT_MAX_MINUTES = "120";
    assert.equal(jobsWaitMs(), 125 * 60_000);
    process.env.OXY_JOBS_WAIT_MS = "90000";
    assert.equal(jobsWaitMs(), 90_000);
  } finally { keys.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; }); }
});

test("주기 점검: background 무출력 알림은 기준 시간에 작업마다 한 번, 출력이 있으면 그때부터 다시 센다, 끝내지 않는다", async () => {
  const { S, mgr, notes, t0, io, cfg, start } = await sweepRig();
  const a = start("bash"), b = start("bash");
  b.lastActivityAt = t0 + 8 * SWEEP_MIN;
  S.sweepJobs(mgr.list(), io(), cfg, t0 + 9 * SWEEP_MIN);
  assert.deepEqual(notes, [], "기준(10분) 전에는 알리지 않는다");
  S.sweepJobs(mgr.list(), io(), cfg, t0 + 10 * SWEEP_MIN);
  assert.equal(notes.length, 1); assert.match(notes[0], /^\[oxy-jobs\] job-1 is still running but has printed no output for 10 minutes: mvn verify$/);
  S.sweepJobs(mgr.list(), io(), cfg, t0 + 20 * SWEEP_MIN);
  assert.equal(notes.filter((n) => n.includes("job-1")).length, 1, "같은 작업은 한 번만");
  assert.equal(notes.filter((n) => n.includes("job-2")).length, 1, "출력이 있던 작업은 마지막 출력부터 센다");
  assert.equal(a.state, "running"); assert.equal(b.state, "running");
});

test("주기 점검: 시작 전 대기(queued)는 시간에 세지 않는다 — 시작 시각부터 센다", async () => {
  const { S, mgr, notes, t0, io, cfg } = await sweepRig();
  const q = mgr.create("agent", "scout: wait", true);   // queued: startedAt 없음, 만든 지 오래됨
  q.createdAt = t0 - 5 * 60 * SWEEP_MIN;
  S.sweepJobs(mgr.list(), io(), cfg, t0);
  assert.deepEqual(notes, []); assert.equal(q.state, "queued");
  q.state = "running"; q.startedAt = t0;   // 슬롯 · vLLM 대기를 마치고 시작
  S.sweepJobs(mgr.list(), io(), cfg, t0 + 59 * SWEEP_MIN);
  assert.equal(q.state, "running", "대기 시간을 빼고 시작부터 60분 전이라 끝내지 않는다");
});

test("주기 점검: subagent 총 시간 한도는 끝내고 stopped · 이유를 기록 · 작업 로그에 한 줄, 모델에는 완료 알림이 이유를 싣는다 (따로 알리지 않는다)", async () => {
  const { S, mgr, notes, t0, io, cfg, start } = await sweepRig();
  const { readFileSync } = await import("node:fs");
  const j = start("agent");
  let killed = 0; j.kill = () => { killed++; };
  const quiet = { ...cfg, agentIdleMs: 10 ** 12 };   // 진행 없음 알림은 따로 본다
  S.sweepJobs(mgr.list(), io(), quiet, t0 + 59 * SWEEP_MIN + 59_000);
  assert.equal(j.state, "running"); assert.equal(killed, 0); assert.equal(j.stopNote, undefined);
  S.sweepJobs(mgr.list(), io(), quiet, t0 + 60 * SWEEP_MIN);
  assert.equal(j.state, "stopped"); assert.equal(killed, 1); assert.equal(j.stopReason, "time limit 60m");
  assert.equal(j.stopNote, "It was stopped because it reached its time limit of 60 minutes.", "완료 알림에 실리는 이유 문장");
  assert.equal(mgr.snapshot("/x").jobs[0].reason, "time limit 60m", "상태 파일에도 이유");
  assert.match(readFileSync(j.logFile, "utf8"), /\[oxy-jobs\] stopped job-1 and its processes: time limit 60m\n/);
  assert.deepEqual(notes, [], "시간 한도로 끝낸 것은 따로 알리지 않는다 (모델 턴이 한 번 더 열리지 않게)");
  S.sweepJobs(mgr.list(), io(), quiet, t0 + 90 * SWEEP_MIN);
  assert.equal(killed, 1, "끝낸 작업은 다시 보지 않는다");
});

test("주기 점검: 프로세스가 방금 끝난 subagent 는 시간 한도로 끝내지 않고, 끝내기가 예외를 던져도 나머지 작업의 점검은 이어진다", async () => {
  const { S, mgr, notes, t0, io, cfg, start } = await sweepRig();
  const quiet = { ...cfg, agentIdleMs: 10 ** 12 };
  const gone = start("agent"); gone.proc = { exitCode: 0 } as any;
  let stops = 0;
  S.sweepJobs(mgr.list(), io({ stop: () => { stops++; } }), quiet, t0 + 61 * SWEEP_MIN);
  assert.equal(stops, 0, "이미 끝난 프로세스는 끝내지 않는다"); assert.equal(gone.stopNote, undefined);
  // 첫 작업을 끝내다 예외가 나도 둘째 작업(무출력 background)은 점검한다
  const bad = start("agent"); bad.proc = { exitCode: null } as any;
  const idle = start("bash");
  S.sweepJobs([bad, idle], io({ stop: () => { throw new Error("boom"); } }), quiet, t0 + 61 * SWEEP_MIN);
  assert.equal(bad.stopNote, undefined, "끝내지 못했으면 이유 문장도 남기지 않는다");
  assert.equal(notes.length, 1); assert.match(notes[0], /is still running but has printed no output/);
});

test("주기 점검: subagent 진행 없음 알림은 한 번, vLLM · 한도 대기 시간은 진행 없음에 세지 않는다", async () => {
  const { S, mgr, notes, t0, io, cfg, start } = await sweepRig();
  const j = start("agent");
  j.lastActivityAt = t0 + 5 * SWEEP_MIN;
  // oxy-rate 한도 대기 중: 15분이 지나도 알리지 않고, 기다림이 끝난 시점부터 다시 센다
  let waitUntil: number | null = t0 + 25 * SWEEP_MIN;
  const waiting = io({ waitingUntil: () => waitUntil });
  S.sweepJobs(mgr.list(), waiting, cfg, t0 + 21 * SWEEP_MIN);
  assert.deepEqual(notes, [], "대기 중");
  waitUntil = null;
  S.sweepJobs(mgr.list(), waiting, cfg, t0 + 30 * SWEEP_MIN);
  assert.deepEqual(notes, [], "대기가 끝난 지 9분: 아직");
  S.sweepJobs(mgr.list(), waiting, cfg, t0 + 36 * SWEEP_MIN);
  assert.equal(notes.length, 1); assert.match(notes[0], /^\[oxy-jobs\] job-1 \(scout: dig\) is still running but has made no progress for 15 minutes\.$/);
  S.sweepJobs(mgr.list(), waiting, cfg, t0 + 50 * SWEEP_MIN);
  assert.equal(notes.length, 1, "한 번만");
  assert.equal(j.state, "running", "알림만");
});

test("주기 점검: subagent 심장 박동이 30초 넘게 끊기고 프로세스가 살아 있으면 멈춤 의심 알림 한 번", async () => {
  const { S, mgr, notes, t0, io, cfg, start } = await sweepRig();
  const j = start("agent");
  j.proc = { exitCode: null } as any;
  let beat: number | null = t0 + 100_000;
  const withBeat = io({ heartbeat: () => beat });
  S.sweepJobs(mgr.list(), withBeat, cfg, t0 + 120_000);   // 20초
  assert.deepEqual(notes, []);
  S.sweepJobs(mgr.list(), withBeat, cfg, t0 + 131_000);   // 31초
  assert.equal(notes.length, 1); assert.match(notes[0], /^\[oxy-jobs\] job-1 \(scout: dig\) may be hung: its heartbeat has been silent for 30 seconds\.$/);
  S.sweepJobs(mgr.list(), withBeat, cfg, t0 + 200_000);
  assert.equal(notes.length, 1, "한 번만");
  // 프로세스가 이미 끝났으면(끝났는데 기록만 남음) 멈춤 의심이 아니다
  const k = start("agent"); k.proc = { exitCode: 0 } as any; beat = null;
  S.sweepJobs([k], withBeat, cfg, t0 + 300_000);
  assert.equal(notes.length, 1);
});

test("끝난 작업의 남은 MSYS 프로세스: pid 파일의 그룹만 세고 (이름 · 패턴 조회 없음) 보고만 한다", async () => {
  const { msysGroupMembers, leftoverProcesses, leftoverNote } = await import("../agent/extensions/oxy-jobs/sweep.ts");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const ps = ["      PID    PPID    PGID     WINPID   TTY         UID    STIME COMMAND",
    "     1001       1    1001       5000  cons0       197609 10:00:00 /usr/bin/bash",
    "I    1002    1001    1001       5001  cons0       197609 10:00:01 /usr/bin/sleep",
    "     1003       1    2002       5002  cons0       197609 10:00:02 /usr/bin/node",
    "     1004    1002    1001       5003  cons0       197609 10:00:03 /usr/bin/python"].join("\n");
  assert.equal(msysGroupMembers(ps, "1001"), 3);
  assert.equal(msysGroupMembers(ps, "2002"), 1);
  assert.equal(msysGroupMembers(ps, "9999"), 0);
  const dir = mkdtempSync(join(tmpdir(), "oxy-left-")), pidFile = join(dir, "job-1.pid");
  assert.equal(await leftoverProcesses("bash", pidFile, async () => ps), 0, "pid 파일이 없으면 세지 않는다");
  writeFileSync(pidFile, "1001");
  assert.equal(await leftoverProcesses("bash", pidFile, async () => ps), 3);
  assert.equal(await leftoverProcesses("bash", pidFile, async () => null), 0, "ps 를 못 읽으면 단정하지 않는다");
  writeFileSync(pidFile, "not-a-pid");
  assert.equal(await leftoverProcesses("bash", pidFile, async () => ps), 0);
  assert.equal(leftoverNote(1), "[oxy-jobs] 1 process from this job is still running in the background and was left running.");
  assert.equal(leftoverNote(3), "[oxy-jobs] 3 processes from this job are still running in the background and were left running.");
});

test("의심 알림의 길: 대화형은 대답을 시키지 않고 다음 요청에 실려 가고, -p 는 모았다가 내보낼 때 아직 실행 중인 작업의 것만 나간다", async () => {
  const { createNotifier } = await import("../agent/extensions/oxy-jobs/sweep.ts");
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const mgr = new JobManager(mkdtempSync(join(tmpdir(), "oxy-notifier-")), { maxBash: 2, maxAgents: 1 });
  const a = mgr.create("bash", "a", true), b = mgr.create("bash", "b", true);
  a.state = "running"; b.state = "running";
  const sent: any[] = [];
  let interactive = true, boom = false;
  const n = createNotifier((m, how) => { if (boom) throw new Error("stale ctx"); sent.push({ m, how }); }, () => interactive);
  n.notify(a, "idle a");
  assert.deepEqual(sent, [{ m: { customType: "oxy-jobs", content: "idle a", display: true }, how: { deliverAs: "nextTurn" } }]);
  assert.ok(!("triggerTurn" in sent[0].how), "의심 알림은 새 턴을 시작하지 않는다");
  assert.deepEqual(n.drain((id) => mgr.get(id)), [], "대화형은 모아 두지 않는다");
  boom = true; n.notify(a, "after session change");   // 바뀐 세션의 pi: 예외를 삼킨다
  boom = false; interactive = false;
  n.notify(a, "idle a2"); n.notify(b, "idle b");
  assert.equal(sent.length, 1, "-p 는 바로 보내지 않는다");
  a.state = "done";   // 모아 두는 사이에 끝났다
  assert.deepEqual(n.drain((id) => mgr.get(id)), ["idle b"], "끝난 작업의 알림은 버리고 실행 중인 작업의 것만 낸다 (양성 대조)");
  assert.deepEqual(n.drain((id) => mgr.get(id)), [], "한 번 내보낸 것은 다시 나가지 않는다");
});

test("점검 타이머: subagent 에는 두지 않고, 다시 시작해도 하나이고, 끝내면 지운다", async () => {
  const { createSweeper } = await import("../agent/extensions/oxy-jobs/sweep.ts");
  const made: any[] = [], cleared: any[] = [];
  const timers = { set: (fn: () => void, ms: number) => { const h: any = { fn, ms, unref() { h.unrefd = true; } }; made.push(h); return h; }, clear: (h: any) => { cleared.push(h); } };
  let ticks = 0;
  const sub = createSweeper(true, 500, () => { ticks++; }, timers);
  sub.start();
  assert.equal(made.length, 0); assert.equal(sub.running, false, "subagent 는 점검 타이머를 두지 않는다");
  const main = createSweeper(false, 700, () => { ticks++; throw new Error("점검 실패"); }, timers);
  main.start(); main.start();
  assert.equal(made.length, 1, "다시 시작해도 타이머는 하나"); assert.equal(made[0].ms, 700); assert.equal(made[0].unrefd, true);
  assert.doesNotThrow(() => made[0].fn()); assert.equal(ticks, 1, "점검 실패가 타이머 밖으로 새지 않는다");
  main.stop();
  assert.deepEqual(cleared, [made[0]]); assert.equal(main.running, false);
  main.stop(); assert.equal(cleared.length, 1, "두 번 끝내도 한 번만 지운다");
  main.start(); assert.equal(made.length, 2, "끝낸 뒤에는 다시 시작할 수 있다");
});

test("회수 알림: 모델에만 (화면에 줄을 더하지 않고) 다음 요청에 실려 간다", async () => {
  const { reclaimMessage } = await import("../agent/extensions/oxy-jobs/sweep.ts");
  const one = reclaimMessage(1), many = reclaimMessage(3);
  assert.deepEqual(one.how, { deliverAs: "nextTurn" }); assert.equal(one.message.display, false); assert.equal(one.message.customType, "oxy-jobs");
  assert.equal(one.message.content, "[oxy-jobs] 1 job left running by a previous session was stopped when this session started.");
  assert.equal(many.message.content, "[oxy-jobs] 3 jobs left running by a previous session were stopped when this session started.");
});

test("끝난 작업의 남은 프로세스는 로그에 알리기만 한다: 끝내지 않고, 시스템이 끝낸 작업은 보지 않는다 (D8)", async () => {
  const { noteLeftover, leftoverNote } = await import("../agent/extensions/oxy-jobs/sweep.ts");
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const mgr = new JobManager(mkdtempSync(join(tmpdir(), "oxy-leftover-")), { maxBash: 1, maxAgents: 1 });
  const job = mgr.create("bash", "node server.js &", true); job.state = "done";
  let killed = 0; job.kill = () => { killed++; };
  const lines: string[] = []; const w = { line: (s: string) => { lines.push(s); } };
  let asked = 0;
  assert.equal(await noteLeftover(job, w, "bash", "x.pid", async () => { asked++; return 2; }), 2);
  assert.deepEqual(lines, [leftoverNote(2)]); assert.equal(killed, 0, "끝내지 않는다"); assert.equal(job.state, "done");
  lines.length = 0;
  assert.equal(await noteLeftover(job, w, "bash", "x.pid", async () => 0), 0); assert.deepEqual(lines, [], "남은 것이 없으면 적지 않는다");
  job.state = "stopped";
  assert.equal(await noteLeftover(job, w, "bash", "x.pid", async () => { asked++; return 5; }), 0);
  assert.equal(asked, 1, "끝낸 작업은 조회하지 않는다"); assert.deepEqual(lines, []);
});

test("작업 로그 상한: 넘으면 뒤 절반만 남기고 첫 줄에 잘랐다고 적는다 · 메모리 tail 과 이어 쓰기는 그대로", async () => {
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const { mkdtempSync, readFileSync, statSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "oxy-logcap-"));
  const cap = 4000;
  const mgr = new JobManager(dir, { maxBash: 1, maxAgents: 1, logMaxBytes: cap });
  const j = mgr.create("bash", "big", false);
  const w = mgr.writer(j);
  for (let i = 1; i <= 400; i++) w.chunk(`line-${String(i).padStart(4, "0")} xxxxxxxxxx\n`);
  const text = readFileSync(j.logFile, "utf8"), size = statSync(j.logFile).size;
  assert.ok(size <= cap, `상한 안: ${size}`);
  assert.match(text.split("\n")[0], /^\[oxy-jobs\] log cut: /, "첫 줄에 잘랐다고");
  assert.ok(text.includes("line-0400 xxxxxxxxxx\n"), "끝은 그대로");
  assert.ok(!text.includes("line-0001 "), "앞은 잘림");
  const lines = text.split("\n").slice(1, -1);
  assert.ok(lines.every((l) => /^line-\d{4} x{10}$/.test(l)), "잘린 줄 조각 없이 줄 단위로 남는다");
  assert.ok(lines.length >= cap / 2 / 20 - 2, `뒤 절반쯤은 남는다: ${lines.length}`);
  assert.equal(j.tail.at(-1), "line-0400 xxxxxxxxxx"); assert.equal(j.tail.length, 200, "메모리 tail 은 그대로");
  w.line("after-cut"); w.close();
  assert.ok(readFileSync(j.logFile, "utf8").endsWith("line-0400 xxxxxxxxxx\nafter-cut\n"), "자른 뒤에도 이어 쓴다");
  // 상한을 정하지 않으면 자르지 않는다
  const free = new JobManager(dir, { maxBash: 1, maxAgents: 1 }), k = free.create("bash", "free", false), wf = free.writer(k);
  for (let i = 0; i < 400; i++) wf.chunk(`line-${i} xxxxxxxxxx\n`);
  wf.close();
  assert.ok(!readFileSync(k.logFile, "utf8").includes("log cut"));
});

test("작업 로그 상한: 줄바꿈 없는 한글 출력도 글자 중간에서 잘리지 않는다 (U+FFFD 없음)", async () => {
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const { mkdtempSync, readFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const mgr = new JobManager(mkdtempSync(join(tmpdir(), "oxy-logko-")), { maxBash: 1, maxAgents: 1, logMaxBytes: 4000 });
  const j = mgr.create("bash", "ko", false), w = mgr.writer(j);
  w.chunk("가".repeat(1400));   // 4200바이트, 줄바꿈 없음: 뒤 2000바이트의 시작이 글자 중간
  w.close();
  const text = readFileSync(j.logFile, "utf8");
  assert.match(text.split("\n")[0], /^\[oxy-jobs\] log cut: /);
  assert.ok(!text.includes("\uFFFD"), "깨진 글자 없음");
  assert.ok(text.split("\n")[1].length >= 600 && /^가+$/.test(text.split("\n")[1]), "한글은 온전히 남는다");
});

test("작업 로그 상한: 자르다 실패하면 원래 로그를 그대로 두고 이어 쓰며, 다음 시도는 상한만큼 더 쌓인 뒤로 미룬다", async () => {
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const { mkdtempSync, readFileSync, mkdirSync, rmSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const cap = 4000;
  const mgr = new JobManager(mkdtempSync(join(tmpdir(), "oxy-logfail-")), { maxBash: 1, maxAgents: 1, logMaxBytes: cap });
  const j = mgr.create("bash", "big", false), w = mgr.writer(j);
  const tmp = `${j.logFile}.cut`;
  mkdirSync(tmp);   // 임시 파일 자리를 폴더로 막아 쓰기를 실패시킨다
  const row = (i: number) => `line-${String(i).padStart(4, "0")} xxxxxxxxxx\n`;
  let all = "";
  for (let i = 1; i <= 260; i++) { w.chunk(row(i)); all += row(i); }   // 약 5.6KB: 상한을 넘어 자르기를 한 번 시도했다
  assert.equal(readFileSync(j.logFile, "utf8"), all, "실패하면 원래 로그가 그대로 (잘린 흔적 없음)");
  rmSync(tmp, { recursive: true });
  const before = readFileSync(j.logFile, "utf8").length;
  for (let i = 261; i <= 300; i++) { w.chunk(row(i)); all += row(i); }   // 상한을 한 번 더 채우기 전: 다시 시도하지 않는다
  assert.equal(readFileSync(j.logFile, "utf8"), all, "이어 쓰고 있다"); assert.ok(all.length > before);
  assert.ok(!readFileSync(j.logFile, "utf8").includes("log cut"), "조각마다 다시 자르지 않는다");
  for (let i = 301; i <= 700; i++) w.chunk(row(i));   // 상한만큼 더 쌓이면 다시 시도하고, 이번에는 된다
  w.close();
  const text = readFileSync(j.logFile, "utf8");
  assert.match(text.split("\n")[0], /^\[oxy-jobs\] log cut: /); assert.ok(text.endsWith(row(700)));
  assert.ok(!existsSync(tmp), "임시 파일은 남지 않는다");
});

test("회수로 끝낸 작업은 그 작업의 로그에 무엇을 왜 끝냈는지 한 줄 (job-lifecycle-spec 원칙 7)", async () => {
  const P = await import("../agent/extensions/_lib/proc.ts");
  const { reclaimRuns } = await import("../agent/extensions/oxy-jobs/reclaim.ts");
  const { runDirName } = await import("../agent/extensions/oxy-jobs/state.ts");
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync } = await import("node:fs");
  const { spawn } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const jobs = join(mkdtempSync(join(tmpdir(), "oxy-reclaimlog-")), "jobs"), t0 = Date.now();
  const kid = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  try {
    const dir = join(jobs, runDirName(999999, t0 - 100_000)); mkdirSync(join(dir, "logs"), { recursive: true });
    writeFileSync(join(dir, "logs", "job-1.log"), "$ sleep 900\n");
    writeFileSync(join(dir, "reclaim.json"), JSON.stringify({ version: 1, pid: 999999, startedAt: t0 - 100_000, closed: false, jobs: [{ id: "job-1", kind: "bash", pid: kid.pid, spawnedAt: t0 }] }));
    P.setCreationTimeQuery(() => new Map([[kid.pid!, t0 - 500]]));
    const r = reclaimRuns(jobs, { shell: "bash", kill: () => { kid.kill(); }, lookup: () => null });
    assert.equal(r.killed, 1);
    assert.equal(readFileSync(join(dir, "logs", "job-1.log"), "utf8"), "$ sleep 900\n[oxy-jobs] stopped job-1 and its processes: the pi that started it had exited\n");
  } finally { P.setCreationTimeQuery(null); kid.kill(); }
});

// ---------------------------------------------------------------- 멈춤 의심 배지 (job-lifecycle-spec §4)
test("멈춤 의심(배지): background 는 무출력이 기준에 닿으면 idle, 출력이 오면 풀리고, 바뀔 때만 changed 를 부르며 모델 알림은 한 번", async () => {
  const { S, mgr, notes, t0, io, cfg, start } = await sweepRig();
  let changes = 0;
  const watch = io({ changed: () => { changes++; } });
  const j = start("bash");
  S.sweepJobs(mgr.list(), watch, cfg, t0 + 9 * SWEEP_MIN);
  assert.equal(j.suspect, undefined); assert.equal(changes, 0);
  S.sweepJobs(mgr.list(), watch, cfg, t0 + 10 * SWEEP_MIN);
  assert.equal(j.suspect, "idle"); assert.equal(changes, 1, "의심이 생길 때 한 번");
  assert.equal(mgr.snapshot("/x").jobs[0].suspect, "idle", "상태 파일에 실린다");
  S.sweepJobs(mgr.list(), watch, cfg, t0 + 11 * SWEEP_MIN);
  assert.equal(changes, 1, "같은 값이면 부르지 않는다");
  j.lastActivityAt = t0 + 11 * SWEEP_MIN + 5000;   // 출력이 다시 나옴
  S.sweepJobs(mgr.list(), watch, cfg, t0 + 12 * SWEEP_MIN);
  assert.equal(j.suspect, undefined); assert.equal(changes, 2, "풀릴 때 한 번");
  assert.ok(!("suspect" in mgr.snapshot("/x").jobs[0]));
  S.sweepJobs(mgr.list(), watch, cfg, t0 + 22 * SWEEP_MIN);
  assert.equal(j.suspect, "idle"); assert.equal(changes, 3, "다시 조용해지면 다시 생긴다");
  assert.equal(notes.length, 1, "모델 알림은 작업마다 한 번 (배지와 따로)");
  j.state = "done";
  assert.ok(!("suspect" in mgr.snapshot("/x").jobs[0]), "끝난 작업에는 싣지 않는다");
});

test("멈춤 의심(배지): subagent 는 심장 박동이 30초 끊기면 hung, 진행이 15분 없으면 idle, 박동 · 진행이 돌아오면 풀린다", async () => {
  const { S, mgr, t0, io, cfg, start } = await sweepRig();
  let changes = 0, beat: number | null = null;
  const watch = io({ changed: () => { changes++; }, heartbeat: () => beat });
  const j = start("agent"); j.proc = { exitCode: null } as any;
  S.sweepJobs(mgr.list(), watch, cfg, t0 + 29_000);
  assert.equal(j.suspect, undefined);
  S.sweepJobs(mgr.list(), watch, cfg, t0 + 31_000);
  assert.equal(j.suspect, "hung"); assert.equal(changes, 1);
  beat = t0 + 40_000;   // 박동이 돌아옴
  S.sweepJobs(mgr.list(), watch, cfg, t0 + 45_000);
  assert.equal(j.suspect, undefined); assert.equal(changes, 2);
  // 박동은 살아 있고 진행만 없음: idle
  const k = start("agent", t0); k.proc = { exitCode: null } as any;
  let at = 0;
  const fresh = io({ changed: () => { changes++; }, heartbeat: () => at - 1000 });   // 박동은 늘 1초 전
  at = t0 + 15 * SWEEP_MIN; S.sweepJobs([k], fresh, cfg, at);
  assert.equal(k.suspect, "idle");
  k.lastActivityAt = at;
  at = t0 + 16 * SWEEP_MIN; S.sweepJobs([k], fresh, cfg, at);
  assert.equal(k.suspect, undefined, "진행이 있으면 풀린다");
  // 프로세스가 이미 끝났으면 의심이 아니다
  const e = start("agent"); e.proc = { exitCode: 0 } as any; e.suspect = "hung";
  at = t0 + 20 * SWEEP_MIN; S.sweepJobs([e], fresh, cfg, at);
  assert.equal(e.suspect, undefined);
});

test("멈춤 의심(배지): 출력이 오는 순간 바로 풀리고 화면에 알린다 (다음 점검을 기다리지 않는다)", async () => {
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const mgr = new JobManager(mkdtempSync(join(tmpdir(), "oxy-suspect-")), { maxBash: 1, maxAgents: 1 });
  const j = mgr.create("bash", "mvn verify", true); j.state = "running"; j.startedAt = Date.now(); j.suspect = "idle";
  let changes = 0; mgr.onChange(() => { changes++; });
  const w = mgr.writer(j);
  w.chunk("[INFO] Building");
  w.close();
  assert.equal(j.suspect, undefined); assert.ok(changes >= 1, "모니터가 다시 읽는다");
});

test("멈춤 의심(배지): 출력은 idle 만 바로 풀고 hung 은 심장 박동이 돌아올 때(점검)까지 둔다 — 낡은 박동으로 점검마다 깜박이지 않게", async () => {
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const mgr = new JobManager(mkdtempSync(join(tmpdir(), "oxy-suspect-")), { maxBash: 1, maxAgents: 1 });
  const j = mgr.create("agent", "worker", true); j.state = "running"; j.startedAt = Date.now(); j.suspect = "hung";
  let changes = 0; mgr.onChange(() => { changes++; });
  mgr.touch(j);
  assert.equal(j.suspect, "hung"); assert.equal(changes, 0, "알릴 것이 없다");
  j.suspect = "idle"; mgr.touch(j);
  assert.equal(j.suspect, undefined); assert.equal(changes, 1);
});

test("멈춤 의심(표시): 모니터 줄의 warn 에 stuck? — badge 의 셸 수와 따로, 좁아서(30칸 미만) 셸 수가 빠져도 남는다", async () => {
  const { jobsModel, jobsUiInit } = await import("../agent/extensions/oxy-monitor/model.ts");
  const now = 1_000_000;
  const w = (s: string) => [...s].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e80 ? 2 : 1), 0);
  const job = (id: string, kind: string, label: string, extra: any = {}) => ({ id, kind, state: "running", label, createdAt: now - 90_000, startedAt: now - 72_000,
    endedAt: null, exitCode: null, usage: null, log: `logs/${id}.log`, last: "", result: null, ...extra });
  const st = (jobs: any[]): any => ({ version: 1, pid: 1, startedAt: 0, updatedAt: now, closed: false, cwd: "C:/w", slots: {}, control: null, jobs });
  const state = st([job("job-1", "bash", "npm run build", { suspect: "idle" }), job("job-2", "agent", "worker: 결제", { suspect: "hung" }),
    job("job-3", "bash", "npm test"), job("job-4", "agent", "scout: 로그")]);
  const subs = new Map([["job-2", st([job("job-1", "bash", "sleep 9")])]]);
  const rows = (width: number) => jobsModel(state, subs, null, jobsUiInit(), width, 24, now, w).sections.flatMap((s) => s.rows).filter((r) => r.key);
  const wide = rows(35);
  assert.deepEqual(wide.map((r) => [r.key, r.badge, r.warn]), [["m:job-1", undefined, "stuck?"], ["m:job-3", undefined, undefined], ["s:job-2", "셸 1", "stuck?"], ["s:job-4", undefined, undefined]]);
  const narrow = rows(23);
  assert.deepEqual(narrow.map((r) => [r.key, r.badge, r.warn]), [["m:job-1", undefined, "stuck?"], ["m:job-3", undefined, undefined], ["s:job-2", undefined, "stuck?"], ["s:job-4", undefined, undefined]]);
  assert.ok(!("warn" in wide[1]) && !("warn" in wide[3]), "의심 없는 줄에는 warn 키가 없다");
  assert.ok(wide.every((r) => !String(r.badge ?? "").includes("stuck")), "badge 에는 더 이상 stuck? 이 섞이지 않는다");
});

// ---------------------------------------------------------------- 옆 pane · 옆 창을 작업과 함께 닫기 (job-lifecycle-spec §4)
const GIT_BASH = "C:/Program Files/Git/bin/bash.exe";

test("옆 창 스크립트: 끝남 표식이 생기면 tail 이 끝나고 끝남 안내 한 줄을 보인 뒤 기다렸다가 끝난다 (한글 · 공백 · 작은따옴표가 든 경로)", { skip: process.platform !== "win32" || !existsSyncTop(GIT_BASH) }, async () => {
  const { paneScriptText, toPosix, doneMarker } = await import("../agent/extensions/oxy-jobs/sidepane.ts");
  const { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { spawn } = await import("node:child_process");
  const dir = join(mkdtempSync(join(tmpdir(), "oxy-pane-")), "한글 폴더 it's", "logs");
  mkdirSync(dir, { recursive: true });
  const log = join(dir, "job-1.log"), done = doneMarker(log), script = join(dir, "job-1.pane.sh");
  assert.equal(done, join(dir, "job-1.done"));
  writeFileSync(log, "첫 줄\n");
  writeFileSync(script, paneScriptText(toPosix(log), toPosix(done), 2));
  const proc = spawn(GIT_BASH, [script.replace(/\\/g, "/")], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", exited = false;
  proc.stdout.on("data", (d) => { out += d.toString(); });
  proc.on("close", () => { exited = true; });
  try {
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(exited, false, "표식이 없으면 tail -f 처럼 계속 돈다");
    assert.match(out, /첫 줄/);
    appendFileSync(log, "마지막 줄\n");
    writeFileSync(done, "");
    const t0 = Date.now();
    while (!/작업 끝남/.test(out) && Date.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 50));
    assert.match(out, /작업 끝남 · 2초 뒤 닫힘/, "끝남 안내 한 줄");
    assert.equal(exited, false, "안내를 보인 뒤 기다리는 동안은 아직 열려 있다");
    while (!exited && Date.now() - t0 < 12000) await new Promise((r) => setTimeout(r, 100));
    assert.equal(exited, true, "기다린 뒤 스스로 끝난다");
    assert.match(out, /마지막 줄/, "끝나기 전에 마지막 출력까지 보인다");
    assert.ok(out.indexOf("마지막 줄") < out.indexOf("작업 끝남"), "안내는 마지막 출력 뒤에 나온다");
    assert.ok(existsSync(done));
  } finally { if (!exited) proc.kill(); }
});

test("옆 pane 닫기: 작업이 끝나면 (끝남 · 실패 · 중지) 그 작업의 pane 만 닫고 끝남 표식을 쓴다, 실행 중이면 그대로, 한 번만", async () => {
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const { doneMarker } = await import("../agent/extensions/oxy-jobs/sidepane.ts");
  const { mkdtempSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const mgr = new JobManager(mkdtempSync(join(tmpdir(), "oxy-sp-")), { maxBash: 4, maxAgents: 1 });
  const closed: string[] = [];
  const mk = (cmd: string) => { const j = mgr.create("bash", cmd, true); j.state = "running"; mgr.writer(j).close(); return j; };
  const a = mk("a"), b = mk("b"), c = mk("c");
  mgr.sidePanes.add(a, { close: () => { closed.push("a1"); } });
  mgr.sidePanes.add(a, { close: () => { throw new Error("이미 닫힌 pane"); } });   // 닫다 실패해도 나머지는 이어진다
  mgr.sidePanes.add(a, { close: () => { closed.push("a3"); } });
  mgr.sidePanes.add(b, { close: () => { closed.push("b"); } });
  mgr.changed();
  assert.deepEqual(closed, [], "실행 중인 작업의 pane 은 그대로");
  assert.ok(!existsSync(doneMarker(a.logFile)));
  a.state = "failed"; mgr.changed();
  assert.deepEqual(closed, ["a1", "a3"]); assert.ok(existsSync(doneMarker(a.logFile)), "끝남 표식");
  assert.ok(!existsSync(doneMarker(b.logFile)) && !existsSync(doneMarker(c.logFile)), "다른 작업의 표식은 없다");
  mgr.changed(); mgr.changed();
  assert.deepEqual(closed, ["a1", "a3"], "한 번만");
  mgr.stop(b.id);   // 중지도 끝이다 (stop 이 changed 를 부른다)
  assert.deepEqual(closed, ["a1", "a3", "b"]);
});

test("옆 pane 닫기: 작업이 끝나면 settle 이 있는 pane 은 그것으로 (잠시 둔 뒤 닫기), 세션을 떠날 때(closeAll)는 close 로 바로 닫는다", async () => {
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const { doneMarker } = await import("../agent/extensions/oxy-jobs/sidepane.ts");
  const { mkdtempSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const mgr = new JobManager(mkdtempSync(join(tmpdir(), "oxy-sp-")), { maxBash: 4, maxAgents: 1 });
  const ev: string[] = [];
  const mk = (cmd: string) => { const j = mgr.create("bash", cmd, true); j.state = "running"; mgr.writer(j).close(); return j; };
  const a = mk("a"), b = mk("b");
  mgr.sidePanes.add(a, { settle: () => { ev.push("a.settle"); }, close: () => { ev.push("a.close"); } });
  mgr.sidePanes.add(b, { settle: () => { ev.push("b.settle"); }, close: () => { ev.push("b.close"); } });
  a.state = "done"; mgr.changed();
  assert.deepEqual(ev, ["a.settle"], "끝난 작업은 settle 만 (바로 닫지 않는다)");
  assert.ok(existsSync(doneMarker(a.logFile)), "끝남 표식은 그대로 쓴다");
  mgr.changed();
  assert.deepEqual(ev, ["a.settle"], "한 번만");
  mgr.sidePanes.closeAll();
  assert.deepEqual(ev, ["a.settle", "b.close", "a.close"], "세션을 떠날 때는 settle 이 아니라 close (끝남으로 늦춰 둔 pane 도 바로 닫는다)");
  assert.ok(existsSync(doneMarker(b.logFile)));
});

test("psmux pane 참조: 끝나면 바로 닫지 않고 늦춰 둔 kill-pane 을 걸고, close 는 바로 닫으며 걸어 둔 것을 거둔다 (타이머는 unref)", async () => {
  const { psmuxPaneRef } = await import("../agent/extensions/oxy-jobs/sidepane.ts");
  const calls: string[][] = [];
  const run = ((a: string[]) => { calls.push(a); return { status: 0, stdout: "", stderr: "" }; }) as any;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const a = psmuxPaneRef(run, "%5", 40);
  a.settle!();
  assert.deepEqual(calls, [], "끝난 직후에는 pane 을 건드리지 않는다");
  await sleep(150);
  assert.deepEqual(calls, [["kill-pane", "-t", "%5"]], "스크립트가 끝나지 않으면 늦춘 시각에 그 pane 을 닫는다");
  calls.length = 0;
  const b = psmuxPaneRef(run, "%6", 40);
  b.settle!(); b.close!();
  assert.deepEqual(calls, [["kill-pane", "-t", "%6"]], "close 는 바로");
  await sleep(150);
  assert.deepEqual(calls, [["kill-pane", "-t", "%6"]], "걸어 둔 타이머는 거둔다 (두 번 닫지 않는다)");
});

test("옆 pane 닫기: 세션을 떠날 때 (closeAll) 아직 열린 pane 을 닫고 표식을 쓴다 — 닫을 핸들이 없는 옆 창도 표식으로 끝난다", async () => {
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const { doneMarker } = await import("../agent/extensions/oxy-jobs/sidepane.ts");
  const { mkdtempSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const mgr = new JobManager(mkdtempSync(join(tmpdir(), "oxy-sp-")), { maxBash: 4, maxAgents: 1 });
  const j = mgr.create("bash", "server", true); j.state = "running"; mgr.writer(j).close();
  let closed = 0;
  mgr.sidePanes.add(j, { close: () => { closed++; } });
  mgr.sidePanes.add(j, {});   // wt split-pane: 핸들이 없다
  mgr.sidePanes.closeAll();
  assert.equal(closed, 1); assert.ok(existsSync(doneMarker(j.logFile)));
  mgr.sidePanes.closeAll();
  assert.equal(closed, 1, "두 번 불러도 한 번만");
});

test("옆 pane 닫기: 세션을 떠날 때 stopAll 이 먼저 불려도 (끝남으로 늦춰 둔 pane 까지) 기록한 pane 이 바로 닫히고 늦춘 타이머는 거둔다", async () => {
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const { psmuxPaneRef } = await import("../agent/extensions/oxy-jobs/sidepane.ts");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const mgr = new JobManager(mkdtempSync(join(tmpdir(), "oxy-sp-")), { maxBash: 4, maxAgents: 1 });
  const calls: string[][] = [];
  const run = ((a: string[]) => { calls.push(a); return { status: 0, stdout: "", stderr: "" }; }) as any;
  const mk = (cmd: string) => { const j = mgr.create("bash", cmd, true); j.state = "running"; j.kill = () => {}; mgr.writer(j).close(); return j; };
  const a = mk("a"), b = mk("b");
  mgr.sidePanes.add(a, psmuxPaneRef(run, "%5", 40));
  mgr.sidePanes.add(b, psmuxPaneRef(run, "%6", 40));
  mgr.stopAll(); mgr.sidePanes.closeAll();
  assert.deepEqual(calls.map((c) => c[2]).sort(), ["%5", "%6"], "pane 마다 바로 한 번씩 닫는다");
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(calls.length, 2, "늦춘 타이머는 거두었다 (두 번 닫지 않는다)");
  mgr.sidePanes.closeAll();
  assert.equal(calls.length, 2, "다시 불러도 그대로");
});

test("옆 pane 닫기: 운영 순서 (closeAll 뒤 stopAll) 로 부르면 pane 마다 kill-pane 이 한 번이고 늦춘 시각이 지나도 더 오지 않는다", async () => {
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const { psmuxPaneRef } = await import("../agent/extensions/oxy-jobs/sidepane.ts");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const mgr = new JobManager(mkdtempSync(join(tmpdir(), "oxy-sp-")), { maxBash: 4, maxAgents: 1 });
  const calls: string[][] = [];
  const run = ((a: string[]) => { calls.push(a); return { status: 0, stdout: "", stderr: "" }; }) as any;
  const mk = (cmd: string) => { const j = mgr.create("bash", cmd, true); j.state = "running"; j.kill = () => {}; mgr.writer(j).close(); return j; };
  const a = mk("a"), b = mk("b");
  mgr.sidePanes.add(a, psmuxPaneRef(run, "%5", 40));
  mgr.sidePanes.add(b, psmuxPaneRef(run, "%6", 40));
  mgr.sidePanes.closeAll(); mgr.stopAll();
  assert.deepEqual(calls.map((c) => c[2]).sort(), ["%5", "%6"], "pane 마다 한 번씩");
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(calls.length, 2, "늦춘 시각 뒤에도 더 오지 않는다");
});

test("옆 pane 닫기: 늦춘 kill-pane 이 이미 나간 pane 은 세션을 떠날 때 다시 닫지 않는다", async () => {
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const { psmuxPaneRef } = await import("../agent/extensions/oxy-jobs/sidepane.ts");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const mgr = new JobManager(mkdtempSync(join(tmpdir(), "oxy-sp-")), { maxBash: 4, maxAgents: 1 });
  const calls: string[][] = [];
  const run = ((a: string[]) => { calls.push(a); return { status: 0, stdout: "", stderr: "" }; }) as any;
  const j = mgr.create("bash", "a", true); j.state = "running"; mgr.writer(j).close();
  mgr.sidePanes.add(j, psmuxPaneRef(run, "%5", 40));
  j.state = "done"; mgr.changed();
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(calls, [["kill-pane", "-t", "%5"]], "늦춘 시각에 한 번");
  mgr.sidePanes.closeAll();
  assert.equal(calls.length, 1, "이미 닫은 pane 은 다시 닫지 않는다");
});

test("옆 pane 닫기: 이미 끝난 작업에 pane 을 더하면 바로 끝남 표식을 쓰고 settle 한다 (끝없이 tail 하지 않게)", async () => {
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const { doneMarker } = await import("../agent/extensions/oxy-jobs/sidepane.ts");
  const { mkdtempSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const mgr = new JobManager(mkdtempSync(join(tmpdir(), "oxy-sp-")), { maxBash: 4, maxAgents: 1 });
  const j = mgr.create("bash", "x", true); j.state = "done"; mgr.writer(j).close();
  const ev: string[] = [];
  mgr.sidePanes.add(j, { settle: () => { ev.push("settle"); }, close: () => { ev.push("close"); } });
  assert.deepEqual(ev, ["settle"]); assert.ok(existsSync(doneMarker(j.logFile)));
});

test("옆 창 스크립트: 로그가 아직 없어도 (대기 중인 작업) 끝나지 않고 따라가다가 로그가 생기면 보인다", { skip: process.platform !== "win32" || !existsSyncTop(GIT_BASH) }, async () => {
  const { paneScriptText, toPosix, doneMarker } = await import("../agent/extensions/oxy-jobs/sidepane.ts");
  const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { spawn } = await import("node:child_process");
  const dir = join(mkdtempSync(join(tmpdir(), "oxy-pane-")), "logs");
  mkdirSync(dir, { recursive: true });
  const log = join(dir, "job-2.log"), done = doneMarker(log), script = join(dir, "job-2.pane.sh");
  writeFileSync(script, paneScriptText(toPosix(log), toPosix(done), 1));
  const proc = spawn(GIT_BASH, [script.replace(/\\/g, "/")], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", exited = false;
  proc.stdout.on("data", (d) => { out += d.toString(); });
  proc.on("close", () => { exited = true; });
  try {
    await new Promise((r) => setTimeout(r, 1500));
    writeFileSync(log, "늦게 생긴 줄\n");
    const t0 = Date.now();
    while (!/늦게 생긴 줄/.test(out) && Date.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 100));
    assert.match(out, /늦게 생긴 줄/, "로그가 생긴 뒤에 보인다");
    assert.equal(exited, false);
    writeFileSync(done, "");
    while (!exited && Date.now() - t0 < 14000) await new Promise((r) => setTimeout(r, 100));
    assert.equal(exited, true);
  } finally { if (!exited) proc.kill(); }
});

test("옆 창 인수: wt split-pane 은 스크립트 파일 하나만 넘긴다 (wt 가 ; 로 명령을 나누므로 인수에 ; 가 없다)", async () => {
  const { wtPaneArgs, paneCommand } = await import("../agent/extensions/oxy-jobs/sidepane.ts");
  const args = wtPaneArgs("job-3", "C:/Program Files/Git/bin/bash.exe", "/c/run/한글 폴더/logs/job-3.pane.sh");
  assert.deepEqual(args, ["-w", "0", "split-pane", "--title", "job-3", "C:/Program Files/Git/bin/bash.exe", "/c/run/한글 폴더/logs/job-3.pane.sh"]);
  assert.ok(args.every((a) => !a.includes(";")));
  assert.equal(paneCommand("/c/run/it's/job-3.pane.sh"), `bash '/c/run/it'\\''s/job-3.pane.sh'`);
});

test("옆 pane (psmux 실제): 작업이 끝나도 잠시는 남아 끝남 안내를 보이고, 스크립트가 끝나면 기록한 pane id 만 닫히며 다른 pane 은 그대로, pane id 가 아닌 대답은 열지 못한 것으로 본다",
  { skip: !existsSyncTop(join(import.meta.dirname, "..", "bin", "psmux.exe")) || !existsSyncTop(GIT_BASH) }, async () => {
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const { psmuxRunner } = await import("../agent/extensions/oxy-monitor/pane.ts");
  const { openLogPane, psmuxPaneRef, paneCommand, paneScriptText, toPosix, doneMarker } = await import("../agent/extensions/oxy-jobs/sidepane.ts");
  const { mkdtempSync, writeFileSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const run = psmuxRunner(join(import.meta.dirname, "..", "bin", "psmux.exe"), ["-L", `oxytest-${process.pid}`]);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const panes = () => run(["list-panes", "-t", "t", "-F", "#{pane_id}"]).stdout.trim().split(/\r?\n/).filter(Boolean);
  assert.equal(openLogPane((() => ({ status: 0, stdout: "not a pane id\n", stderr: "" })) as any, "%0", "x"), null);
  assert.equal(openLogPane((() => ({ status: 1, stdout: "%7\n", stderr: "fail" })) as any, "%0", "x"), null);
  try {
    run(["new-session", "-d", "-s", "t", "-x", "120", "-y", "30", "sleep 120"]);
    await sleep(1500);
    const pi = panes()[0];
    const mgr = new JobManager(mkdtempSync(join(tmpdir(), "oxy-sp-")), { maxBash: 4, maxAgents: 1 });
    const job = mgr.create("bash", "sleep 30", true); job.state = "running";
    mgr.writer(job).line("$ sleep 30");
    const other = run(["split-window", "-t", pi, "-h", "-d", "-P", "-F", "#{pane_id}", "sleep 120"]).stdout.trim();
    const script = join(mgr.runDir, "logs", "job-1.pane.sh");
    writeFileSync(script, paneScriptText(toPosix(job.logFile), toPosix(doneMarker(job.logFile)), 2));
    const id = openLogPane(run, pi, paneCommand(toPosix(script)));
    assert.match(id ?? "", /^%\d+$/);
    mgr.sidePanes.add(job, psmuxPaneRef(run, id!, 30_000));   // 늦춘 kill-pane 은 이 테스트가 끝난 뒤라 스크립트가 스스로 끝나는 것을 본다
    await sleep(500);
    assert.ok(panes().includes(id!) && panes().includes(other), `열렸다: ${panes()}`);
    job.state = "done"; mgr.changed();
    await sleep(500);
    assert.ok(panes().includes(id!), `작업이 끝난 직후에도 pane 은 남는다: ${panes()}`);
    let shown = "";
    for (let i = 0; i < 16 && !/작업 끝남/.test(shown); i++) { await sleep(250); shown = run(["capture-pane", "-p", "-t", id!]).stdout; }
    assert.match(shown, /작업 끝남/, "끝남 안내가 pane 에 보인다");
    for (let i = 0; i < 40 && panes().includes(id!); i++) await sleep(250);
    assert.ok(!panes().includes(id!), `기다린 뒤 스크립트가 끝나 그 pane 이 닫힌다: ${panes()}`);
    assert.ok(panes().includes(other) && panes().includes(pi), "다른 pane 은 그대로");
    assert.ok(existsSync(doneMarker(job.logFile)));
  } finally { run(["kill-server"]); }
});

// ---------------------------------------------------------------------------------------------------------------------
// SYSTEM.md 방식 (docs/system-prompt-spec.md §3 · §5 M0 · §7 단계 2): 역할 프롬프트 조립 · 실행할 때의 사실 · 조립된 프롬프트
// ---------------------------------------------------------------------------------------------------------------------

const REPO = join(import.meta.dirname, "..");
const TEMPLATE = join(REPO, "agent", "templates", "system-prompt");
const SYSTEM_MD = nfs.readFileSync(join(TEMPLATE, "SYSTEM.md"), "utf8");
const PI_DIST = join(REPO, "vendor", "pi", "node_modules", "@earendil-works", "pi-coding-agent", "dist");
const SIZE_NOW = 12927;                      // 지금 (SYSTEM.md 없이) 본 대화 시스템 프롬프트 (docs/system-prompt-spec.md §5 M0)
const SIZE_LIMIT = Math.floor(SIZE_NOW * 1.05);
const LAST_SECTIONS = ["work_model", "tasks", "jobs", "approval", "precedence", "communication"];

/** 템플릿 폴더를 agent 폴더처럼 읽은 역할 정의 */
function templateRoles(): Record<string, AgentDef> {
  return Object.fromEntries(loadAgents(TEMPLATE).map((a) => [a.name, a]));
}
const none = { has: () => false, hasDll: () => false };

test("SYSTEM.md 조립: 역할의 도구에 따라 절을 고르고, 본 대화의 절은 가져오지 않는다 (§3 표)", () => {
  const sys = "<tool_use>T</tool_use>\n<shell>S</shell>\n<editing>E</editing>\n<working_rules>W</working_rules>\n<tasks>X</tasks>\n<approval>A</approval>";
  const pick = (tools: string[]) => composeRolePrompt("BODY", tools, sys).text;
  assert.equal(pick(["read", "grep", "bash"]), "BODY\n\n<tool_use>T</tool_use>\n\n<shell>S</shell>\n\n<working_rules>W</working_rules>\n");
  assert.equal(pick(["read", "bash", "edit", "write", "background"]), "BODY\n\n<tool_use>T</tool_use>\n\n<shell>S</shell>\n\n<editing>E</editing>\n\n<working_rules>W</working_rules>\n");
  assert.equal(pick(["write"]), "BODY\n\n<editing>E</editing>\n\n<working_rules>W</working_rules>\n");   // write 하나만 있어도 editing
  for (const name of LAST_SECTIONS) assert.ok(!ROLE_SECTIONS.some(([n]) => n === name), name);
});

test("SYSTEM.md 조립: 사용자가 고친 SYSTEM.md 에 절이 없으면 건너뛰고 이름을 알린다 (띄우기는 실패하지 않는다)", () => {
  const r = composeRolePrompt("BODY", ["read", "bash"], "<tool_use>T</tool_use>\n<working_rules>W</working_rules>");
  assert.deepEqual(r.skipped, ["shell"]);
  assert.equal(r.text, "BODY\n\n<tool_use>T</tool_use>\n\n<working_rules>W</working_rules>\n");
  assert.deepEqual(composeRolePrompt("", ["read"], "").skipped, ["tool_use", "working_rules"]);
  assert.equal(sectionOf("a <x>1\n2</x> b <x>3</x>", "x"), "<x>1\n2</x>");
});

test("subagent: 역할 머리의 skills 를 읽고, 없으면 skills 필드가 없다", () => {
  const dir = nfs.mkdtempSync(join(osTmpdir(), "oxy-roles-"));
  try {
    nfs.mkdirSync(join(dir, "agents"));
    nfs.writeFileSync(join(dir, "agents", "a.md"), "---\nname: a\ntools: read, bash\nskills: find-code,  json-querying\n---\nBODY\n");
    nfs.writeFileSync(join(dir, "agents", "b.md"), "---\nname: b\ntools: read\nskills:\n---\nBODY\n");
    nfs.writeFileSync(join(dir, "agents", "c.md"), "---\nname: c\ntools: read\n---\nBODY\n");
    const by = Object.fromEntries(loadAgents(dir).map((x) => [x.name, x]));
    assert.deepEqual(by.a.skills, ["find-code", "json-querying"]);
    assert.equal("skills" in by.b, false);
    assert.equal("skills" in by.c, false);
  } finally { nfs.rmSync(dir, { recursive: true, force: true }); }
});

test("subagent: SYSTEM.md 가 없으면 자식 인자는 예전과 같고, 조립하면 같은 자리에 --system-prompt 가 간다", () => {
  const agent: AgentDef = { name: "scout", description: "", tools: ["read", "grep"], prompt: "P", skills: ["find-code"] };
  const parent = { provider: "p", id: "m", thinking: "low" };
  const before = ["cli.js", "--mode", "json", "-p", "--no-session", "--provider", "p", "--model", "m", "--thinking", "low", "--tools", "read,grep", "--append-system-prompt", "f.md", "Task: t"];
  assert.deepEqual(childArgs("cli.js", agent, "t", parent, "f.md"), before);
  assert.deepEqual(childArgs("cli.js", agent, "t", parent, "f.md", "--system-prompt"), before.map((a) => (a === "--append-system-prompt" ? "--system-prompt" : a)));
});

test("사실 섹션 tools: 켜져 있고 숨기지 않은 도구만, MCP 는 pi 의 안내문, graphin 안내는 그 도구가 있을 때만", () => {
  const base = { selectedTools: ["read", "bash", "grep", "flow_plan", "mcp__db__query", "mcp__noinfo__x", "edit"], hiddenTools: ["grep", "edit"], toolSnippets: { read: "Read file contents", mcp__db__query: "Run SQL", edit: "E" } };
  const t = toolsSection(base);
  const names = t.split("\n").map((l) => l.match(/^- ([\w]+):?/)?.[1]);
  assert.deepEqual(names, ["read", "bash", "flow_plan", "mcp__db__query", "mcp__noinfo__x"]);
  assert.match(t, /^- read: Read file contents$/m);
  assert.match(t, /^- mcp__db__query: Run SQL$/m);
  assert.match(t, /^- mcp__noinfo__x$/m);                     // 안내문이 없으면 이름만 (지어내지 않는다)
  assert.ok(!t.includes("graphin"));
  assert.ok(toolsSection({ selectedTools: ["mcp__graphin__search"] }).includes("Use the mcp__graphin__ tools to navigate code."));
  assert.ok(!t.includes("find") && !t.includes("subagent"));
});

test("사실 섹션 cli_programs: 있는 프로그램만, skill 이름은 켜진 skill 일 때만, ast-grep 은 DLL 이 없으면 뺀다", () => {
  const files = new Set(["bin/rg.exe", "bin/fd.exe", "bin/jq.exe", "bin/ast-grep.exe", "bin/hurl.exe"]);
  const env = (dlls: string[]) => ({ has: (r: string) => files.has(r), hasDll: (d: string) => dlls.includes(d) });
  const withDll = cliSection(env(["VCRUNTIME140.dll"]), ["find-code", "structural-code-search"]);
  assert.deepEqual(withDll.split("\n").map((l) => l.split(":")[0]), ["- rg", "- fd", "- jq", "- ast-grep", "- hurl"]);
  assert.match(withDll, /^- ast-grep: .* \(skill: structural-code-search\)$/m);
  assert.match(withDll, /^- rg: .* \(skill: find-code\)$/m);
  assert.match(withDll, /^- hurl: [^()]*$/m);                  // http-api-testing 이 꺼져 있으면 skill 이름 없이
  assert.ok(!/just|usql|psmux|obscura|gh|glab|sql:/.test(withDll.replace(/rg|ast-grep|hurl/g, "")));
  assert.ok(!cliSection(env([]), ["structural-code-search"]).includes("ast-grep"));
  assert.ok(!cliSection(env([]), []).includes("ast-grep") && !cliSection(env([]), []).includes("hurl") && cliSection(env([]), []).includes("- rg"));   // DLL 이 없으면 ast-grep · hurl 모두 뺀다
  assert.equal(cliSection(none, ["find-code"]), "");
  // 역할의 skills 목록이 있으면 rg · fd · jq 와 목록에 있는 skill 의 프로그램만
  const role = cliSection(env(["VCRUNTIME140.dll"]), ["find-code", "structural-code-search"], new Set(["find-code", "structural-code-search"]));
  assert.deepEqual(role.split("\n").map((l) => l.split(":")[0]), ["- rg", "- fd", "- jq", "- ast-grep"]);
});

test("사실 섹션: 본 대화는 skills 환경변수를 무시하고 docs 를 넣고, subagent 는 목록으로 거르고 docs 가 없다", () => {
  const skills = () => ["find-code", "json-querying", "sql-querying"].map((name) => ({ name, description: "d", filePath: `/s/${name}/SKILL.md` }));
  const mk = () => ({ selectedTools: ["read", "bash"], toolSnippets: { read: "R" }, skills: skills(), sections: undefined as any });
  const cli = { has: (r: string) => r === "bin/rg.exe" || r === "bin/usql.exe", hasDll: () => true };
  const main = mk();
  applyFacts(main, { subagent: false, skillsEnv: "json-querying", cli, docs: "DOCS" });
  assert.equal(main.skills.length, 3);                           // 본 대화에는 새지 않는다
  assert.equal(main.sections.docs, "DOCS");
  assert.match(main.sections.cli_programs, /usql: .*\(skill: sql-querying\)/);
  const sub = mk();
  applyFacts(sub, { subagent: true, skillsEnv: "find-code, json-querying", cli, docs: "DOCS" });
  assert.deepEqual(sub.skills.map((s: any) => s.name), ["find-code", "json-querying"]);
  assert.equal(sub.sections.docs, undefined);
  assert.ok(!sub.sections.cli_programs.includes("usql"));        // 목록에 없는 skill 의 프로그램은 안내하지 않는다
  // <tools> 는 이벤트의 selectedTools(오래된 목록)가 아니라 지금 켜진 도구로 만든다 (MCP 도구가 나중에 켜진다)
  const late = mk();
  let live = ["read", "bash"];
  applyFacts(late, { subagent: false, activeTools: () => live, cli });
  live = ["read", "bash", "mcp__db__query"];                      // 처리 함수가 끝난 뒤에 도구가 더 켜졌다
  const built = { ...late.sections };                              // pi 는 섹션을 이렇게 복사해 글로 만든다 (getter 가 그때 불린다)
  assert.deepEqual(built.tools.split("\n").map((l: string) => l.split(":")[0]), ["- read", "- bash", "- mcp__db__query"]);
  const stale = mk();
  applyFacts(stale, { subagent: false, activeTools: () => { throw new Error("stale"); }, cli });   // 낡은 pi 객체면 처음 만든 글
  assert.match({ ...stale.sections }.tools, /^- read: R\n- bash:/);
  const all = mk();
  applyFacts(all, { subagent: true, skillsEnv: "", cli });       // 목록이 없는 역할은 켜진 skill 모두
  assert.equal(all.skills.length, 3);
  assert.deepEqual(filterSkills(skills(), undefined).length, 3);
  assert.equal(SKILLS_ENV, "OXY_SUBAGENT_SKILLS");
});

test("사실 섹션: SYSTEM.md 가 있을 때만 켜진다 (사용자 지정 프롬프트 + <agentDir>/SYSTEM.md 파일 확인 하나)", () => {
  const dir = nfs.mkdtempSync(join(osTmpdir(), "oxy-active-"));
  try {
    assert.equal(systemMdActive("custom", dir), false);          // SYSTEM.md 가 없으면 아무것도 하지 않는다
    nfs.writeFileSync(join(dir, "SYSTEM.md"), "x");
    assert.equal(systemMdActive("custom", dir), true);
    assert.equal(systemMdActive(undefined, dir), false);         // pi 의 기본 프롬프트(사용자 지정 없음)는 건드리지 않는다
    assert.equal(systemMdActive("", dir), false);
  } finally { nfs.rmSync(dir, { recursive: true, force: true }); }
});

test("SYSTEM.md 조립: tools 줄이 없는 역할은 pi 기본 도구를 받으므로 네 절을 모두 붙인다", () => {
  const sys = "<tool_use>T</tool_use>\n<shell>S</shell>\n<editing>E</editing>\n<working_rules>W</working_rules>";
  const r = composeRolePrompt("BODY", [], sys);
  assert.equal(r.text, "BODY\n\n<tool_use>T</tool_use>\n\n<shell>S</shell>\n\n<editing>E</editing>\n\n<working_rules>W</working_rules>\n");
  assert.deepEqual([r.skipped, r.mismatched], [[], []]);
});

test("SYSTEM.md 조립: 역할에 없는 도구를 말하는 절은 쪼개지 않고 로그 한 줄로 알린다 (제공 역할 셋은 아무 줄도 남기지 않는다)", () => {
  const compose = (tools: string[]) => composeRolePrompt("B", tools, SYSTEM_MD);
  const lines = (tools: string[]) => composeLogLines("x", tools, compose(tools));
  for (const r of Object.values(templateRoles())) assert.deepEqual(lines(r.tools), [], r.name);
  const noBash = lines(["read", "grep"]);
  assert.equal(noBash.length, 1);
  assert.match(noBash[0], /<tool_use> 절이 bash 도구를 말하지만 이 역할에는 없음 \(agent=x, tools=read,grep\)/);
  const noGrep = lines(["read", "bash"]);
  assert.equal(noGrep.length, 1);
  assert.match(noGrep[0], /<tool_use> 절이 grep 도구를/);
  const noEdit = lines(["write"]);
  assert.ok(noEdit.some((l) => /<editing> 절이 edit 도구를/.test(l)), noEdit.join("\n"));
  // 글은 그대로 붙는다 (승인된 글을 쪼개지 않는다)
  assert.ok(compose(["read", "grep"]).text.includes(sectionOf(SYSTEM_MD, "tool_use")!));
  assert.deepEqual(lines([]), []);                                 // 도구를 알 수 없으면 따지지 않는다
});

test("SYSTEM.md 조립: SYSTEM.md 가 있는데 읽지 못하면 알 수 있다 (없으면 조용히 예전 방식)", () => {
  const dir = nfs.mkdtempSync(join(osTmpdir(), "oxy-sysmd-"));
  try {
    assert.deepEqual(readSystemMd(dir), {});
    assert.deepEqual(readSystemMd(undefined), {});
    nfs.mkdirSync(join(dir, "SYSTEM.md"));                         // 파일이 아니라 폴더: 읽을 수 없다
    assert.deepEqual(readSystemMd(dir), { unreadable: true });
    nfs.rmdirSync(join(dir, "SYSTEM.md"));
    nfs.writeFileSync(join(dir, "SYSTEM.md"), "X");
    assert.deepEqual(readSystemMd(dir), { text: "X" });
  } finally { nfs.rmSync(dir, { recursive: true, force: true }); }
});

test("cli_programs: VC++ 런타임 DLL 표가 scripts/vcrt.sh 와 같고, DLL 이 없으면 ast-grep · hurl · obscura 를 뺀다", () => {
  const sh = nfs.readFileSync(join(REPO, "scripts", "vcrt.sh"), "utf8");
  const body = sh.match(/vcrt_needs\(\) \{ case "\$1" in (.*) esac; \}/)![1];
  const fromSh: Record<string, string[]> = {};
  for (const m of body.matchAll(/([\w|-]+)\) echo (.+?) ;;/g)) for (const n of m[1].split("|")) fromSh[n] = m[2].trim().split(/\s+/);
  assert.deepEqual(Object.fromEntries(CLI.filter((c) => c.vcrt?.length).map((c) => [c.name, c.vcrt])), fromSh);
  const files = new Set(["bin/ast-grep.exe", "bin/hurl.exe", "bin/obscura.exe", "bin/rg.exe"]);
  const names = (dlls: string[]) => cliSection({ has: (r) => files.has(r), hasDll: (d) => dlls.includes(d) }, []).split("\n").map((l) => l.split(":")[0].slice(2));
  assert.deepEqual(names([]), ["rg"]);
  assert.deepEqual(names(["VCRUNTIME140.dll"]), ["rg", "ast-grep", "hurl"]);                         // obscura 는 두 번째 DLL 도 필요
  assert.deepEqual(names(["VCRUNTIME140.dll", "VCRUNTIME140_1.dll"]), ["rg", "ast-grep", "hurl", "obscura"]);
  assert.equal(typeof cliEnvFor(undefined).hasDll, "function");
});

test("SYSTEM.md 에 환경 낱말이 없고(폐쇄망 · 한국어 · 사내 주소), 조립에 쓰는 절이 모두 있다", () => {
  assert.doesNotMatch(SYSTEM_MD, /closed|offline|network|internet|intranet|Korean|[가-힣]|https?:\/\/|\.co\.kr|\.local\b|corp/i);
  for (const [name] of ROLE_SECTIONS) assert.ok(sectionOf(SYSTEM_MD, name), `<${name}> 절이 없음`);
  for (const name of LAST_SECTIONS) assert.ok(sectionOf(SYSTEM_MD, name), `<${name}> 절이 없음`);
  // 가져다 쓰는 절에는 "사용자" 가 없다: subagent 의 답을 읽는 것은 본 대화다
  for (const [name] of ROLE_SECTIONS) assert.doesNotMatch(sectionOf(SYSTEM_MD, name)!, /\buser/i, name);
  // pi 가 쓰는 섹션 이름과 겹치지 않는다
  for (const pi of ["tools", "rules", "docs", "addendum", "project_context", "skills", "cwd"]) assert.ok(!sectionOf(SYSTEM_MD, pi), pi);
});

test("역할 파일: 도구에서 find · ls 를 뺐고, skills 는 skill-library 에 있는 것이다", () => {
  const roles = templateRoles();
  assert.deepEqual(Object.keys(roles).sort(), ["reviewer", "scout", "worker"]);
  const library = new Set(nfs.readdirSync(join(REPO, "agent", "skill-library")));
  for (const r of Object.values(roles)) {
    assert.ok(!r.tools.includes("find") && !r.tools.includes("ls"), `${r.name}: ${r.tools}`);
    for (const s of r.skills ?? []) assert.ok(library.has(s), `${r.name}: skill ${s}`);
  }
  assert.deepEqual(roles.scout.tools, ["read", "grep", "bash"]);
  assert.deepEqual(roles.worker.tools, ["read", "bash", "edit", "write", "grep", "background"]);
});

// ---- 조립된 프롬프트 (pi 의 실제 buildSystemPrompt) ----
const piPrompt = nfs.existsSync(join(PI_DIST, "core", "system-prompt.js")) ? await import(toFileUrl(join(PI_DIST, "core", "system-prompt.js")).href) : null;
const piTools = nfs.existsSync(join(PI_DIST, "core", "tools", "index.js")) ? await import(toFileUrl(join(PI_DIST, "core", "tools", "index.js")).href) : null;
/** 번들 pi 의 도구 안내문 (read · edit · write · grep · bash) */
const snippets = (): Record<string, string> => Object.fromEntries(["read", "edit", "write", "grep", "bash"].map((n) => {
  const make = piTools[`create${n[0].toUpperCase()}${n.slice(1)}ToolDefinition`];
  return [n, make(REPO).promptSnippet as string];
}));
/** 설치본처럼 켜진 skill: skill-library 의 SKILL.md 머리말 (SYSTEM.md 방식에서는 템플릿의 덮어쓴 것이 우선) */
function libSkills(): Array<{ name: string; description: string; filePath: string; baseDir: string; disableModelInvocation: boolean }> {
  const out = [];
  for (const name of nfs.readdirSync(join(REPO, "agent", "skill-library")).sort()) {
    if (name === "code-graph-search") continue;            // graphin 은 번들에 없다
    const over = join(TEMPLATE, "skill-library", name, "SKILL.md");
    const text = nfs.readFileSync(nfs.existsSync(over) ? over : join(REPO, "agent", "skill-library", name, "SKILL.md"), "utf8");
    const description = text.match(/^description:\s*(.+)$/m)![1].trim();
    out.push({ name, description, filePath: `C:/Users/someone/AppData/Local/Programs/oxygen-pi/agent/skills/${name}/SKILL.md`, baseDir: `x/${name}`, disableModelInvocation: false });
  }
  return out;
}
const FORBIDDEN_PI = ["You are a coding assistant running inside pi", "Additional tools may be available", "Pi documentation (read only", "Be concise in your responses", "Show file paths clearly"];
const files = { has: (r: string) => nfs.existsSync(join(REPO, r)), hasDll: () => true };

/** 본 대화 또는 역할 하나의 프롬프트를 pi 가 만드는 대로 조립한다 (oxy-system-prompt 의 applyFacts 포함) */
function assemble(role?: string) {
  const def = role ? templateRoles()[role] : undefined;
  const tools = def ? def.tools : ["read", "bash", "edit", "write", "grep", "flow_plan", "flow_note", "flow_show", "background", "subagent"];
  const customPrompt = def ? composeRolePrompt(def.prompt, def.tools, SYSTEM_MD).text : SYSTEM_MD;
  const o: any = {
    cwd: REPO, customPrompt, selectedTools: tools, hiddenTools: [], toolSnippets: snippets(),
    contextFiles: [{ path: "C:/Users/someone/AppData/Local/Programs/oxygen-pi/agent/AGENTS.md", content: nfs.readFileSync(join(TEMPLATE, "AGENTS.md"), "utf8").trim() }],
    skills: libSkills(),
  };
  const opts = piPrompt.normalizeBuildSystemPromptOptions(o);
  applyFacts(opts, {
    subagent: Boolean(def), skillsEnv: def?.skills?.join(","), cli: files,
    docs: def ? undefined : docsLine("C:/Users/someone/AppData/Local/Programs/oxygen-pi/vendor/pi/node_modules/@earendil-works/pi-coding-agent/docs", "C:/Users/someone/AppData/Local/Programs/oxygen-pi/vendor/pi/node_modules/@earendil-works/pi-coding-agent/examples"),
  });
  const prompt: string = piPrompt.buildSystemPrompt(opts);
  const declared = tools.slice();
  return { prompt, declared, def };
}
const NEEDS_PI = { skip: piPrompt && piTools ? false : "번들 pi(vendor/pi)가 없음 → just fetch" };

test("tools 섹션 한계: 둘째 걸음을 시작할 때 굳는다 — 첫 걸음 사이에 켜진 도구는 둘째 걸음에 보이고, 둘째 걸음 사이에 켜진 것은 다음 사용자 메시지부터 (pi 의 normalize 로)", NEEDS_PI, () => {
  const cli = { has: () => false, hasDll: () => false };
  const base = { cwd: REPO, customPrompt: "custom", selectedTools: ["read"], toolSnippets: { read: "R" }, skills: [] };
  const names = (o: any) => o.sections.tools.split("\n").map((l: string) => l.split(":")[0].replace("- ", ""));
  let live = ["read"];
  const run: any = piPrompt.normalizeBuildSystemPromptOptions(base);
  applyFacts(run, { subagent: false, activeTools: () => live, cli });   // before_agent_start: 옵션에 getter 를 단다
  const step1: any = piPrompt.normalizeBuildSystemPromptOptions(run);      // 첫 걸음의 프롬프트
  assert.deepEqual(names(step1), ["read"]);
  live = ["read", "mcp__db__query"];                                     // 첫 걸음 사이에 켜졌다 (늦게 연결된 MCP 서버)
  const step2: any = piPrompt.normalizeBuildSystemPromptOptions({ ...run, selectedTools: live });   // pi 의 둘째 걸음 시작: 아직 getter 가 있다
  assert.deepEqual(names(step2), ["read", "mcp__db__query"], "첫 걸음 사이에 켜진 도구는 둘째 걸음에 보인다");
  assert.ok(piPrompt.buildSystemPrompt(step2).includes("mcp__db__query"));
  live = ["read", "mcp__db__query", "late_tool"];                        // 둘째 걸음 사이에 켜졌다
  const step3: any = piPrompt.normalizeBuildSystemPromptOptions({ ...step2, selectedTools: live });  // 셋째 걸음: 이미 글이다
  assert.ok(!step3.sections.tools.includes("late_tool"), "둘째 걸음 뒤에 켜진 도구는 굳은 글에 없다");
  const next: any = piPrompt.normalizeBuildSystemPromptOptions(base);    // 다음 사용자 메시지: before_agent_start 가 다시 불린다
  applyFacts(next, { subagent: false, activeTools: () => live, cli });
  assert.ok(piPrompt.normalizeBuildSystemPromptOptions(next).sections.tools.includes("late_tool"));
});

for (const role of [undefined, "scout", "reviewer", "worker"]) {
  const label = role ?? "본 대화";
  test(`M0 (${label}): <tools> 는 실제 선언된 도구와 같고, pi 기본 문구가 남지 않고, 없는 도구의 이름이 나오지 않는다`, NEEDS_PI, () => {
    const { prompt, declared } = assemble(role);
    const toolsBlock = prompt.match(/<tools>\n([\s\S]*?)\n<\/tools>/)?.[1] ?? "";
    const listed = toolsBlock.split("\n").map((l) => l.match(/^- ([\w]+)/)?.[1]).filter(Boolean);
    assert.deepEqual([...listed].sort(), [...declared].sort());
    for (const text of FORBIDDEN_PI) assert.ok(!prompt.includes(text), `pi 기본 문구가 남음: ${text}`);
    assert.ok(prompt.indexOf(role ? `You are the ${role} of Oxygen Pi` : "You are Oxygen Pi") === 0, "프롬프트의 맨 앞은 역할의 정체");
    const lacking = (names: string[]) => names.filter((n) => !declared.includes(n));
    // 역할이 갖지 않은 도구는 어디에도 이름이 나오지 않는다 (SYSTEM.md 의 절 · 역할 글 · skill 목록 · AGENTS.md 모두)
    if (role) {
      for (const bad of ["flow_", "subagent", ...lacking(["background"])]) assert.ok(!prompt.includes(bad), `${label}: '${bad}' 이(가) 프롬프트에 있음`);
      assert.ok(!/<(work_model|tasks|jobs|approval|precedence|communication)>/.test(prompt), "본 대화의 절이 따라옴");
      assert.ok(!prompt.includes("<docs>"));
      assert.ok(prompt.includes("<project_context>") && prompt.includes("<skills>") && prompt.includes("<cwd>"));
    } else {
      for (const tag of ["work_model", "tasks", "jobs", "tool_use", "shell", "editing", "working_rules", "approval", "precedence", "communication", "tools", "cli_programs", "docs", "project_context", "skills", "cwd"]) {
        assert.ok(prompt.includes(`<${tag}>`) && prompt.includes(`</${tag}>`), `<${tag}>`);
      }
    }
  });
}

test("M0: 역할이 받는 skill 은 역할 머리의 skills 뿐이고, 목록이 없는 worker 는 켜진 skill 모두", NEEDS_PI, () => {
  const names = (p: string) => [...p.matchAll(/<skill>\n\s+<name>([^<]+)<\/name>/g)].map((m) => m[1]).sort();
  assert.deepEqual(names(assemble("scout").prompt), ["find-code", "json-querying", "structural-code-search"]);
  assert.deepEqual(names(assemble("reviewer").prompt), ["find-code", "project-task-running", "structural-code-search"]);
  assert.deepEqual(names(assemble("worker").prompt), libSkills().map((s) => s.name).sort());
  assert.deepEqual(names(assemble().prompt), libSkills().map((s) => s.name).sort());
});

test("M0: 본 대화 프롬프트는 지금(12,927바이트)의 105% 이하 (<docs> 포함)", NEEDS_PI, () => {
  const sizes: Record<string, number> = {};
  for (const role of [undefined, "scout", "reviewer", "worker"]) sizes[role ?? "main"] = Buffer.byteLength(assemble(role).prompt);
  console.log(`  prompt bytes ${JSON.stringify(sizes)} (limit ${SIZE_LIMIT})`);
  assert.ok(sizes.main <= SIZE_LIMIT, `본 대화 ${sizes.main}바이트 > ${SIZE_LIMIT}`);
  assert.ok(assemble().prompt.includes("<docs>"));
});

test("M0: cli_programs 와 tool_use 가 짝이다: ast-grep outline 안내는 ast-grep 이 있을 때만 쓰라고 하고, 없으면 목록에서 빠진다", NEEDS_PI, () => {
  assert.match(sectionOf(SYSTEM_MD, "tool_use")!, /when <cli_programs> lists ast-grep/);
  const o: any = piPrompt.normalizeBuildSystemPromptOptions({ cwd: REPO, customPrompt: SYSTEM_MD, selectedTools: ["read", "bash"], skills: libSkills() });
  applyFacts(o, { subagent: false, cli: { has: files.has, hasDll: () => false } });
  assert.ok(!piPrompt.buildSystemPrompt(o).match(/<cli_programs>[\s\S]*ast-grep:[\s\S]*<\/cli_programs>/));
});

test("pi 계약: 사용자 지정 프롬프트가 바꾸는 것 · 남기는 것을 알린다 (번들 pi 는 통과, 바뀐 pi 는 실패)", NEEDS_PI, () => {
  const read = (...p: string[]) => nfs.readFileSync(join(PI_DIST, ...p), "utf8");
  const src = { resourceLoader: read("core", "resource-loader.js"), args: read("cli", "args.js") };
  assert.deepEqual(customPromptLines(piPrompt, src).filter((l) => l.startsWith("FAIL")), []);
  assert.ok(customPromptLines(piPrompt, src).length >= 5);
  // 음성: pi 가 바뀐 모양 (기본 tools 가 사용자 지정 프롬프트에도 남음 · skills 섹션이 사라짐 · --system-prompt 가 경로를 읽지 않음)
  const changed = {
    ...piPrompt,
    buildSystemPromptSections: (i: any) => {
      const s = piPrompt.buildSystemPromptSections(i);
      delete s.skills;
      return { ...s, tools: "<tools>\npi default\n</tools>" };
    },
  };
  const bad = customPromptLines(changed, { resourceLoader: src.resourceLoader.replace("existsSync(input)", "false"), args: src.args.replace("--system-prompt", "--sys") }).filter((l) => l.startsWith("FAIL"));
  assert.ok(bad.some((l) => l.includes("skills 섹션이 사라짐")), bad.join("\n"));
  assert.ok(bad.some((l) => l.includes("tools 가 pi 의 기본 tools 를 대신하지 않음")), bad.join("\n"));
  assert.ok(bad.some((l) => l.includes("resolvePromptInput")), bad.join("\n"));
  assert.ok(bad.some((l) => l.includes("--system-prompt 인자가 없음")), bad.join("\n"));
});

test("pi 계약: getter 섹션을 처음 한 번만 읽는 pi · 필요한 선언이 없는 pi 는 실패한다 (음성 대조)", NEEDS_PI, () => {
  const read = (...p: string[]) => nfs.readFileSync(join(PI_DIST, ...p), "utf8");
  const dts = ["core/extensions/types.d.ts"].map((f) => read(...f.split("/"))).join("\n");
  const src = { resourceLoader: read("core", "resource-loader.js"), args: read("cli", "args.js"), dts };
  assert.deepEqual(customPromptLines(piPrompt, src).filter((l) => l.startsWith("FAIL")), []);   // 양성 대조: 번들 pi 는 통과
  let cached: any;
  const frozen = { ...piPrompt, buildSystemPromptSections: (i: any) => (cached ??= piPrompt.buildSystemPromptSections(i)) };
  assert.ok(customPromptLines(frozen, src).some((l) => l.startsWith("FAIL") && l.includes("getter")));
  assert.ok(customPromptLines(piPrompt, { ...src, dts: "interface X {}" }).some((l) => l.startsWith("FAIL") && l.includes("getActiveTools")));
});

test("회귀: SYSTEM.md 가 없으면 기본 프롬프트에 손대지 않고, oxy-prompt-trim 의 docs 문단은 예전과 같다", NEEDS_PI, () => {
  const o: any = piPrompt.normalizeBuildSystemPromptOptions({ cwd: REPO, selectedTools: ["read", "bash"], skills: libSkills() });
  const before = piPrompt.buildSystemPrompt(o);
  assert.equal(systemMdActive(o.customPrompt, nfs.mkdtempSync(join(osTmpdir(), "oxy-none-"))), false);   // 사용자 지정 프롬프트가 없으면 확장이 켜지지 않는다
  assert.equal(piPrompt.buildSystemPrompt(o), before);
  assert.ok(before.includes("You are a coding assistant running inside pi"));
  const pointer = docsPointer(before)!;
  assert.ok(pointer.startsWith("Pi harness docs — read only when the user asks about pi itself: ") && pointer.endsWith("Read only the topic you need; large files in parts."));
});

// ---------------------------------------------------------------- subagent 이어서 시키기 (docs/system-prompt-spec.md §3, OXY_SUBAGENT_RESUME)

/** 이어서 시키기 시험 도구: 작업 관리자 · 역할 · 첫 작업(세션 파일이 있는 것) */
async function resumeKit(first: { state?: string; cwd?: string; session?: boolean } = {}) {
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const R = await import("../agent/extensions/oxy-jobs/resume.ts");
  const dir = nfs.mkdtempSync(join(osTmpdir(), "oxy-resume-"));
  const cwd = join(dir, "work"); nfs.mkdirSync(cwd);
  const mgr = new JobManager(join(dir, "jobs"), { maxBash: 1, maxAgents: 1 });
  const role: AgentDef = { name: "scout", description: "", tools: ["read"], prompt: "P" };
  const target = { provider: "oxy-vllm", model: "m1", thinking: "low", level: "deep", connection: "vllm" };
  const env = { cwd, role: (n: string) => (n === "scout" ? role : undefined), connectionGone: (_p?: string) => false };
  const agentJob = (state: string, extra: Record<string, unknown> = {}) => {
    const j = mgr.create("agent", "scout: x", false, { agent: "scout", task: "x", target: { ...target }, ...extra });
    j.state = state as any;
    return j;
  };
  const f = agentJob(first.state ?? "done");
  f.session = { id: f.id, dir: R.sessionDirFor(mgr.runDir, f.id), cwd: first.cwd ?? cwd };
  if (first.session !== false) { nfs.mkdirSync(f.session.dir, { recursive: true }); nfs.writeFileSync(join(f.session.dir, `2026-01-01T00-00-00-000Z_${f.id}.jsonl`), `${JSON.stringify({ type: "session", id: f.id })}\n`); }
  /** 앞 작업에 이어 한 번 더 한 작업 (같은 세션) */
  const next = (state: string) => { const j = agentJob(state, { resumes: [...mgr.jobs.values()].at(-1)?.id }); j.session = { ...f.session! }; return j; };
  return { R, mgr, env, f, role, target, agentJob, next, cwd, done: () => nfs.rmSync(dir, { recursive: true, force: true }) };
}

test("이어서 시키기: 켜는 값은 on · 1 · true 만이고, 기본은 꺼짐", async () => {
  const { resumeEnabled } = await import("../agent/extensions/oxy-jobs/resume.ts");
  assert.equal(resumeEnabled({}), false);
  for (const v of ["on", "ON", "1", "true"]) assert.equal(resumeEnabled({ OXY_SUBAGENT_RESUME: v }), true, v);
  for (const v of ["", "off", "0", "false", "yes"]) assert.equal(resumeEnabled({ OXY_SUBAGENT_RESUME: v }), false, v);
});

test("이어서 시키기: 도구 글은 영어 한두 문장이고 resume 과 새 helper 를 말한다", async () => {
  const { RESUME_DESCRIPTION, RESUME_PARAM } = await import("../agent/extensions/oxy-jobs/resume.ts");
  assert.match(RESUME_DESCRIPTION, /resume=<[^>]*job id>/);
  assert.match(RESUME_DESCRIPTION, /Unrelated work needs a new helper\.$/);
  assert.ok(RESUME_DESCRIPTION.split(/(?<=\.)\s/).length <= 2, RESUME_DESCRIPTION);
  assert.ok(RESUME_PARAM.length < 160 && /job id/i.test(RESUME_PARAM));
});

test("이어서 시키기: 자식 인자 — 세션이 없으면 예전과 같고, 있으면 --no-session 자리에 --session-id · --session-dir", () => {
  const agent: AgentDef = { name: "scout", description: "", tools: ["read"], prompt: "P" };
  const parent = { provider: "p", id: "m", thinking: "low" };
  const off = childArgs("cli.js", agent, "t", parent, "f.md");
  assert.deepEqual(off.slice(0, 5), ["cli.js", "--mode", "json", "-p", "--no-session"]);
  const on = childArgs("cli.js", agent, "t", parent, "f.md", "--append-system-prompt", { id: "job-3", dir: "D/sessions/job-3" });
  assert.deepEqual(on.slice(0, 8), ["cli.js", "--mode", "json", "-p", "--session-id", "job-3", "--session-dir", "D/sessions/job-3"]);
  assert.ok(!on.includes("--no-session"));
  assert.deepEqual(on.slice(8), off.slice(5), "나머지 인자는 같다");
});

test("이어서 시키기: 이어서 하는 실행은 앞의 모델 · thinking 을 그대로 쓰고 역할 정의의 값은 쓰지 않는다", async () => {
  const { argsFor } = await import("../agent/extensions/oxy-jobs/subagent.ts");
  const agent: AgentDef = { name: "scout", description: "", tools: ["read"], prompt: "P", provider: "other", model: "other-m", thinking: "high" };
  const fixed = { level: "deep", provider: "oxy-vllm", model: "m1", thinking: "low" };
  const a = argsFor("cli.js", agent, "t", { parent: { provider: "x", id: "y", thinking: "off" }, target: null, fixedTarget: fixed }, undefined, undefined, { id: "job-1", dir: "D" });
  assert.deepEqual(a.slice(4, 12), ["--session-id", "job-1", "--session-dir", "D", "--provider", "oxy-vllm", "--model", "m1"]);
  assert.equal(a[a.indexOf("--thinking") + 1], "low");
});

test("이어서 시키기: 거절 — 모르는 번호 · 셸 Job · 세션이 없는 Job", async () => {
  const k = await resumeKit();
  try {
    const bash = k.mgr.create("bash", "ls", false);
    bash.state = "done";
    const plain = k.agentJob("done");   // 이어서 시키기를 켜기 전에 띄운 helper: 세션이 없다
    for (const [id, re] of [["job-99", /unknown job id "job-99".*[Ss]tart a new helper/s], [bash.id, /shell job.*[Ss]tart a new helper/s], [plain.id, /no saved session.*[Ss]tart a new helper/s]] as const) {
      const p = k.R.planResume(k.mgr, id, k.env);
      assert.equal(p.ok, false, id);
      assert.match((p as any).answer, re, id);
    }
  } finally { k.done(); }
});

test("이어서 시키기: 끝난 Job 은 처음 번호로도 나중 번호로도 가장 최근 Job 에서 이어진다", async () => {
  const k = await resumeKit();
  try {
    const j2 = k.next("done");
    const j3 = k.next("done");
    for (const id of [k.f.id, j2.id, j3.id]) {
      const p = k.R.planResume(k.mgr, id, k.env);
      assert.equal(p.ok, true, id);
      assert.equal((p as any).from.id, j3.id, `${id} 로 불러도 가장 최근 ${j3.id} 에서 이어진다`);
      assert.deepEqual((p as any).session, k.f.session, "세션은 처음 번호의 것이다");
      assert.equal((p as any).session.id, k.f.id);
      assert.equal((p as any).agent.name, "scout");
      assert.deepEqual((p as any).target, k.target, "앞의 모델 · 수준 · 연결 그대로");
    }
  } finally { k.done(); }
});

test("이어서 시키기: 같은 줄기의 Job 이 실행 중이거나 슬롯을 기다리면 거절하고, 두 번째 이어서 시키기는 첫 번째가 끝나기 전에는 안 된다", async () => {
  const k = await resumeKit();
  try {
    assert.equal(k.R.planResume(k.mgr, k.f.id, k.env).ok, true);
    // 첫 번째 이어서 시키기가 Job 을 만들면(대기 중) 같은 줄기의 두 번째는 거절된다
    const waiting = k.next("queued");
    for (const id of [k.f.id, waiting.id]) {
      const p = k.R.planResume(k.mgr, id, k.env);
      assert.equal(p.ok, false, id);
      assert.match((p as any).answer, new RegExp(`${waiting.id}.*still running.*after it has finished`, "s"), "슬롯을 기다리는 것도 실행 중으로 센다");
    }
    waiting.state = "running";
    assert.match((k.R.planResume(k.mgr, k.f.id, k.env) as any).answer, /still running/);
    waiting.state = "done";
    assert.equal(k.R.planResume(k.mgr, k.f.id, k.env).ok, true, "끝나면 다시 된다");
    // 다른 줄기는 영향이 없다
    const other = k.agentJob("running");
    assert.equal(k.R.planResume(k.mgr, k.f.id, k.env).ok, true);
    assert.equal(other.state, "running");
  } finally { k.done(); }
});

test("이어서 시키기: 중지된 Job 은 이어서 하지 않는다 (시간 제한으로 끝난 것 · 줄기의 가운데에서 중지된 것도)", async () => {
  const k = await resumeKit({ state: "stopped" });
  try {
    const p = k.R.planResume(k.mgr, k.f.id, k.env);
    assert.equal(p.ok, false);
    assert.match((p as any).answer, /was stopped.*possibly by the user.*Start a new helper/s);
    assert.doesNotMatch((p as any).answer, /time limit/);
    k.f.stopReason = "time limit 60m";
    const tl = (k.R.planResume(k.mgr, k.f.id, k.env) as any).answer;
    assert.match(tl, /reached its time limit \(time limit 60m\).*background action=output id=job-1.*[Ss]tart a new helper/s, "시간 제한: 이유 · 부분 결과가 있는 곳 · 새로 띄우라");
    assert.doesNotMatch(tl, /possibly by the user/, "이유를 아는데 사용자가 멈췄을 수 있다고 말하지 않는다");
    // 줄기의 가장 최근 Job 이 중지됐으면 앞 번호로 불러도 거절
    const k2 = await resumeKit();
    try {
      const j2 = k2.next("stopped");
      for (const id of [k2.f.id, j2.id]) assert.equal(k2.R.planResume(k2.mgr, id, k2.env).ok, false, id);
    } finally { k2.done(); }
  } finally { k.done(); }
});

test("이어서 시키기: 실패한 Job 은 세션이 있으면 이어서 할 수 있다 (사용자가 멈춘 것이 아니다)", async () => {
  const k = await resumeKit({ state: "failed" });
  try {
    assert.equal(k.R.planResume(k.mgr, k.f.id, k.env).ok, true);
    nfs.rmSync(k.f.session!.dir, { recursive: true, force: true });
    assert.match((k.R.planResume(k.mgr, k.f.id, k.env) as any).answer, /saved session is missing or unreadable.*[Ss]tart a new helper/s, "세션 파일이 없으면 이어서 하지 않고 알린다 (pi 는 조용히 새 세션을 만든다)");
  } finally { k.done(); }
});

test("이어서 시키기: 역할 파일이 지워졌거나 연결이 지워졌거나 폴더가 바뀌었으면 거절하고, 역할 파일을 고쳤으면 지금 글로 이어진다", async () => {
  const k = await resumeKit();
  try {
    assert.match((k.R.planResume(k.mgr, k.f.id, { ...k.env, role: () => undefined }) as any).answer, /role "scout" no longer exists.*[Ss]tart a new helper/s);
    assert.match((k.R.planResume(k.mgr, k.f.id, { ...k.env, connectionGone: (p?: string) => p === "oxy-vllm" }) as any).answer, /connection.*removed.*[Ss]tart a new helper/s);
    assert.match((k.R.planResume(k.mgr, k.f.id, { ...k.env, cwd: join(k.cwd, "..") }) as any).answer, /worked in .*work.*[Ss]tart a new helper/s, "다른 폴더에서는 pi 가 그 세션을 찾지 못하고 새로 만든다");
    const edited: AgentDef = { ...k.role, prompt: "EDITED", tools: ["read", "bash"] };
    const p = k.R.planResume(k.mgr, k.f.id, { ...k.env, role: () => edited });
    assert.equal(p.ok, true);
    assert.equal((p as any).agent.prompt, "EDITED", "역할 글은 매번 지금 파일에서 조립한다");
    nfs.rmSync(k.cwd, { recursive: true, force: true });
    assert.match((k.R.planResume(k.mgr, k.f.id, k.env) as any).answer, /no longer exists.*[Ss]tart a new helper/s, "작업 폴더가 없어졌다");
  } finally { k.done(); }
});

test("이어서 시키기: 줄기마다 세션 폴더가 따로이고 실행 폴더 안에 있다", async () => {
  const { sessionDirFor } = await import("../agent/extensions/oxy-jobs/resume.ts");
  const run = join("A", "jobs", "run-1-2");
  assert.equal(sessionDirFor(run, "job-3"), join(run, "sessions", "job-3"));
  assert.notEqual(sessionDirFor(run, "job-3"), sessionDirFor(run, "job-4"));
  assert.notEqual(sessionDirFor(join(run, "sub", "job-1"), "job-1"), sessionDirFor(run, "job-1"), "자식 안의 helper 는 본 대화의 세션과 폴더를 나누지 않는다 — 실행 폴더가 다르다");
});

test("이어서 시키기: 실행 폴더를 지우면 세션도 함께 지워진다 (pruneRuns)", async () => {
  const { pruneRuns, runDirName } = await import("../agent/extensions/oxy-jobs/state.ts");
  const { sessionDirFor } = await import("../agent/extensions/oxy-jobs/resume.ts");
  const jobsDir = nfs.mkdtempSync(join(osTmpdir(), "oxy-resume-prune-"));
  try {
    const run = join(jobsDir, runDirName(999999, 5000));   // 끝난 실행
    const keep = join(jobsDir, runDirName(999999, 6000));
    for (const r of [run, keep]) { nfs.mkdirSync(sessionDirFor(r, "job-1"), { recursive: true }); nfs.writeFileSync(join(sessionDirFor(r, "job-1"), "x_job-1.jsonl"), "{}\n"); }
    pruneRuns(jobsDir, 1);
    assert.equal(nfs.existsSync(run), false);
    assert.equal(nfs.existsSync(join(sessionDirFor(run, "job-1"), "x_job-1.jsonl")), false, "세션 파일이 실행 폴더와 함께 사라진다");
    assert.equal(nfs.existsSync(join(sessionDirFor(keep, "job-1"), "x_job-1.jsonl")), true);
  } finally { nfs.rmSync(jobsDir, { recursive: true, force: true }); }
});

test("이어서 시키기: 컨텍스트가 절반을 넘게 찼을 때만 새로 띄우라는 한 줄", async () => {
  const { contextNote } = await import("../agent/extensions/oxy-jobs/resume.ts");
  assert.equal(contextNote(50000, 100000), undefined, "정확히 절반은 아니다");
  assert.equal(contextNote(10000, 100000), undefined);
  assert.equal(contextNote(undefined, 100000), undefined);
  assert.equal(contextNote(60000, undefined), undefined, "창 크기를 모르면 말하지 않는다");
  const n = contextNote(60000, 100000)!;
  assert.match(n, /more than half full \(60%\).*new helper is better than resuming/);
  assert.ok(!n.includes("\n"));
});

test("이어서 시키기: 상태 파일에 resumes 가 실린다 (없는 Job 에는 필드가 없다)", async () => {
  const k = await resumeKit();
  try {
    const j2 = k.next("done");
    const snap = k.mgr.snapshot(k.cwd).jobs;
    assert.equal(snap.find((j) => j.id === j2.id)?.resumes, k.f.id);
    assert.equal("resumes" in snap.find((j) => j.id === k.f.id)!, false);
  } finally { k.done(); }
});

// 자식 pi 대신 도는 가짜: 받은 인자를 기록하고, pi 처럼 세션 파일을 남기고, 사용량이 든 이벤트를 낸다. 작업에 HANG 이 있으면 끝나지 않는다
const FAKE_CHILD = `
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const a = process.argv.slice(2);
appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args: a, env: process.env.OXY_JOBS_PARENT_JOB }) + "\\n");
const val = (f) => a[a.indexOf(f) + 1];
if (a.includes("--session-dir")) { mkdirSync(val("--session-dir"), { recursive: true }); writeFileSync(join(val("--session-dir"), "2026-01-01T00-00-00-000Z_" + val("--session-id") + ".jsonl"), JSON.stringify({ type: "session", id: val("--session-id") }) + "\\n"); }
const task = a.at(-1);
if (task.includes("HANG")) setInterval(() => {}, 1000);
else for (let i = 0; i < Number(process.env.FAKE_TURNS ?? 1); i++) console.log(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "done " + task }], usage: { input: Number(process.env.FAKE_INPUT ?? 1000), output: 5, cacheRead: 0, cacheWrite: 0, cost: { total: 0.5 } } } }));
`;

async function fakeChild() {
  const { runSubagent } = await import("../agent/extensions/oxy-jobs/subagent.ts");
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  const dir = nfs.mkdtempSync(join(osTmpdir(), "oxy-resume-run-"));
  const cli = join(dir, "fake-pi.mjs");
  nfs.writeFileSync(cli, FAKE_CHILD);
  const log = join(dir, "args.jsonl");
  const mgr = new JobManager(join(dir, "jobs"), { maxBash: 1, maxAgents: 2 });
  const agent: AgentDef = { name: "scout", description: "", tools: ["read"], prompt: "P" };
  const calls = () => (nfs.existsSync(log) ? nfs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  const run = (job: any, task: string, opts: Record<string, unknown> = {}, env: Record<string, string> = {}) =>
    runSubagent(mgr, job, agent, task, dir, { cli, parent: { provider: "oxy-vllm", id: "m1", thinking: "low" }, childEnv: { FAKE_LOG: log, ...env }, ...opts } as any);
  return { mgr, run, calls, dir, done: () => nfs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) };   // 막 끝난 자식이 작업 폴더를 잠시 쥐고 있을 수 있다
}

test("이어서 시키기: 켜져 있지 않으면 자식은 예전처럼 --no-session 으로 뜨고 세션 폴더가 생기지 않는다", async () => {
  const f = await fakeChild();
  try {
    const j = f.mgr.create("agent", "scout: a", false, { agent: "scout", task: "a" });
    await f.run(j, "a");
    assert.equal(j.state, "done");
    const args: string[] = f.calls()[0].args;
    assert.ok(args.includes("--no-session") && !args.includes("--session-id") && !args.includes("--session-dir"), args.join(" "));
    assert.equal(nfs.existsSync(join(f.mgr.runDir, "sessions")), false);
  } finally { f.done(); }
});

test("이어서 시키기: 첫 실행은 세션을 남기고, 이어서 한 실행은 같은 세션 · 같은 모델로 새 Job 번호에서 뜬다", async () => {
  const f = await fakeChild();
  try {
    const { sessionDirFor } = await import("../agent/extensions/oxy-jobs/resume.ts");
    const j1 = f.mgr.create("agent", "scout: a", false, { agent: "scout", task: "a", target: { provider: "oxy-vllm", model: "m1", thinking: "low" } });
    j1.session = { id: j1.id, dir: sessionDirFor(f.mgr.runDir, j1.id), cwd: f.dir };
    await f.run(j1, "first", { session: { id: j1.id, dir: j1.session.dir } }, { FAKE_TURNS: "3" });
    assert.equal(j1.usage?.turns, 3);
    const j2 = f.mgr.create("agent", "scout: b", false, { agent: "scout", task: "b", target: { ...j1.target }, resumes: j1.id });
    j2.session = { ...j1.session };
    await f.run(j2, "second", { session: { id: j2.session.id, dir: j2.session.dir }, fixedTarget: j2.target, parent: { provider: "x", id: "other", thinking: "off" } }, { FAKE_TURNS: "1" });
    const [c1, c2] = f.calls();
    assert.deepEqual(c1.args.slice(3, 7), ["--session-id", j1.id, "--session-dir", j1.session.dir]);
    assert.deepEqual(c2.args.slice(3, 7), ["--session-id", j1.id, "--session-dir", j1.session.dir], "같은 세션");
    for (const c of [c1, c2]) assert.equal(c.args[c.args.indexOf("--model") + 1], "m1");
    assert.notEqual(j1.id, j2.id);
    // 사용량 · 비용은 그 Job 자신의 실행만 센다
    assert.deepEqual([j2.usage?.turns, j2.usage?.cost], [1, 0.5]);
    assert.deepEqual([j1.usage?.turns, j1.usage?.cost], [3, 1.5]);
    assert.equal(j2.state, "done");
    assert.ok(nfs.readdirSync(j1.session.dir).some((n) => n.endsWith(`_${j1.id}.jsonl`)));
  } finally { f.done(); }
});

test("이어서 시키기: 결과 글에 실을 한 줄 — 자식의 컨텍스트가 절반을 넘으면 job.contextNote", async () => {
  const f = await fakeChild();
  try {
    const mk = () => f.mgr.create("agent", "scout: a", false, { agent: "scout", task: "a" });
    const big = mk(), small = mk(), none = mk();
    await f.run(big, "a", { session: { id: "job-1", dir: join(f.dir, "s") }, contextWindow: 100000 }, { FAKE_INPUT: "60000" });
    await f.run(small, "a", { session: { id: "job-1", dir: join(f.dir, "s") }, contextWindow: 100000 }, { FAKE_INPUT: "40000" });
    await f.run(none, "a", { contextWindow: 100000 }, { FAKE_INPUT: "90000" });   // 이어서 시킬 수 없는 Job 에는 붙이지 않는다
    assert.match(big.contextNote ?? "", /more than half full/);
    assert.equal(small.contextNote, undefined);
    assert.equal(none.contextNote, undefined);
  } finally { f.done(); }
});

test("이어서 시키기: 이어서 한 Job 도 중지되고 자식이 끝난다 · 중지된 뒤에는 이어서 할 수 없다", async () => {
  const f = await fakeChild();
  try {
    const { planResume, sessionDirFor } = await import("../agent/extensions/oxy-jobs/resume.ts");
    const j1 = f.mgr.create("agent", "scout: a", false, { agent: "scout", task: "a" });
    j1.session = { id: j1.id, dir: sessionDirFor(f.mgr.runDir, j1.id), cwd: f.dir };
    await f.run(j1, "first", { session: { id: j1.id, dir: j1.session.dir } });
    const env = { cwd: f.dir, role: () => ({ name: "scout", description: "", tools: ["read"], prompt: "P" }), connectionGone: () => false };
    assert.equal(planResume(f.mgr, j1.id, env).ok, true);
    const j2 = f.mgr.create("agent", "scout: b", false, { agent: "scout", task: "b", resumes: j1.id });
    j2.session = { ...j1.session };
    const running = f.run(j2, "HANG", { session: { id: j2.session.id, dir: j2.session.dir } });
    for (let i = 0; i < 100 && !(j2.state === "running" && j2.proc?.pid); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(j2.state, "running");
    assert.match((planResume(f.mgr, j1.id, env) as any).answer, /still running/);
    assert.equal(f.mgr.stop(j2.id), true);
    await running;
    assert.equal(j2.state, "stopped");
    assert.notEqual(j2.proc?.exitCode, null, "자식 프로세스가 끝났다");
    for (const id of [j1.id, j2.id]) assert.match((planResume(f.mgr, id, env) as any).answer, /was stopped/, `${id}: 사용자의 중지를 이어서 하기로 뒤집지 않는다`);
  } finally { f.done(); }
});

test("이어서 시키기: 총 시간 한도 · 진행 없음 알림은 이어서 한 Job 에도 그 Job 의 시작부터 센다", async () => {
  const { sweepJobs } = await import("../agent/extensions/oxy-jobs/sweep.ts");
  const k = await resumeKit();
  try {
    const j2 = k.next("running");
    j2.startedAt = 1_000_000; j2.lastActivityAt = 1_000_000;
    const first = k.f; first.startedAt = 0;   // 첫 Job 이 오래 전에 시작했어도 이어서 한 Job 의 시간에 섞이지 않는다
    const stops: string[] = []; const notes: string[] = [];
    const io = { notify: (_j: any, t: string) => notes.push(t), stop: (j: any, r: string) => { stops.push(`${j.id}:${r}`); j.state = "stopped"; }, heartbeat: () => null, waitingUntil: () => null };
    const cfg = { intervalMs: 1, bashIdleMs: 1, agentIdleMs: 60_000, agentMaxMs: 600_000, hungMs: 10 ** 9 };
    sweepJobs(k.mgr.list(), io, cfg, 1_000_000 + 70_000);
    assert.equal(notes.length, 1);
    assert.match(notes[0], new RegExp(`${j2.id} .*no progress`));
    sweepJobs(k.mgr.list(), io, cfg, 1_000_000 + 600_000);
    assert.deepEqual(stops, [`${j2.id}:time limit 10m`]);
    assert.match((k.R.planResume(k.mgr, k.f.id, k.env) as any).answer, /was stopped/);
  } finally { k.done(); }
});

test("이어서 시키기: read-before-edit 기록은 이어받지 않는다 — 다시 뜬 자식은 읽기 전에 고칠 수 없다", async () => {
  const { default: ext } = await import("../agent/extensions/oxy-read-before-edit.ts");
  const dir = nfs.mkdtempSync(join(osTmpdir(), "oxy-rbe-"));
  const file = join(dir, "a.txt");
  nfs.writeFileSync(file, "hello\n");
  const boot = () => {
    const h: Record<string, (e: any, c: any) => any> = {};
    ext({ on: (n: string, fn: any) => { h[n] = fn; } } as any);
    return h;
  };
  try {
    const ctx = { cwd: dir };
    const first = boot();
    first.session_start({}, ctx);
    await first.tool_result({ toolName: "read", input: { path: file }, isError: false }, ctx);
    assert.equal(await first.tool_call({ toolName: "edit", input: { path: file } }, ctx), undefined, "읽은 뒤에는 고칠 수 있다");
    const resumed = boot();   // 같은 세션 파일로 다시 뜬 자식 = 새 프로세스 = 새 기록
    resumed.session_start({}, ctx);
    const r = await resumed.tool_call({ toolName: "edit", input: { path: file } }, ctx);
    assert.equal(r?.block, true);
    assert.match(r.reason, /have not read/);
  } finally { nfs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- 이어서 시키기 · 검토 반영

test("이어서 시키기: 세션 파일의 첫 줄이 읽히지 않거나 id 가 다르면 이어서 하지 않는다 (pi 는 조용히 새 세션을 만든다)", async () => {
  const k = await resumeKit();
  try {
    const file = join(k.f.session!.dir, `2026-01-01T00-00-00-000Z_${k.f.id}.jsonl`);
    assert.equal(k.R.planResume(k.mgr, k.f.id, k.env).ok, true);
    for (const bad of ["not json\n", "{}\n", `${JSON.stringify({ type: "session", id: "other" })}\n`, "", `{"type":"session","id":"${k.f.id}"`]) {
      nfs.writeFileSync(file, bad);
      assert.match((k.R.planResume(k.mgr, k.f.id, k.env) as any).answer, /saved session is missing or unreadable.*[Ss]tart a new helper/s, JSON.stringify(bad));
    }
    nfs.writeFileSync(file, `${JSON.stringify({ type: "session", id: k.f.id })}\n{"type":"message"}\n`);
    assert.equal(k.R.planResume(k.mgr, k.f.id, k.env).ok, true, "머리가 맞으면 뒤는 보지 않는다");
  } finally { k.done(); }
});

test("이어서 시키기: 작업 번호는 다시 열린 대화의 가장 큰 job-N 다음부터 센다", async () => {
  const { highestJobNumber } = await import("../agent/extensions/oxy-jobs/resume.ts");
  const { JobManager } = await import("../agent/extensions/oxy-jobs/manager.ts");
  assert.equal(highestJobNumber([]), 0);
  assert.equal(highestJobNumber([{ type: "message", message: { role: "toolResult", content: [{ type: "text", text: "[oxy-jobs] job-3 (scout: x) done; also job-12 and subjob-99, job-x" }] } }]), 12);
  // pi 는 도구 선언을 담은 system 메시지도 기록에 남긴다: 그 글의 "e.g. job-3" 은 대화에서 나온 번호가 아니다
  const sys = { type: "message", message: { role: "system", content: "pass resume=<its job id>, e.g. job-3" } };
  assert.equal(highestJobNumber([sys, { type: "model_change", note: "job-7" }]), 0);
  assert.equal(highestJobNumber([sys, { type: "message", message: { role: "toolResult", content: [{ type: "text", text: "[oxy-jobs] job-2 done" }] } }]), 2);
  assert.equal(highestJobNumber([{ type: "message", message: { role: "user", content: "job-5" } }, { type: "custom_message", content: "job-6" }, { type: "message", message: { role: "assistant", content: [{ type: "text", text: "job-4" }] } }]), 6);
  // 너무 긴 숫자는 번호가 아니다 (안전한 정수를 넘으면 1e+22 나 Infinity 가 id 가 된다)
  const big = "job-" + "9".repeat(30);
  assert.equal(highestJobNumber([{ type: "message", message: { role: "user", content: `${big} and job-3` } }]), 3);
  const dir = nfs.mkdtempSync(join(osTmpdir(), "oxy-skip-"));
  try {
    const mgr = new JobManager(join(dir, "jobs"), { maxBash: 1, maxAgents: 1 });
    mgr.skipTo(7);
    assert.equal(mgr.create("agent", "a", false).id, "job-8");
    mgr.skipTo(3);
    assert.equal(mgr.create("agent", "a", false).id, "job-9", "작은 값으로는 되돌아가지 않는다");
    mgr.skipTo(1e22); mgr.skipTo(Infinity); mgr.skipTo(NaN);
    assert.equal(mgr.create("agent", "a", false).id, "job-10", "안전하지 않은 값은 무시한다");
  } finally { nfs.rmSync(dir, { recursive: true, force: true }); }
});

test("subagent: 슬롯을 기다리는 동안 중단하면 Job 이 멈추고 자식은 뜨지 않는다 (슬롯이 나도)", async () => {
  const f = await fakeChild();
  try {
    f.mgr.agentSlots.limit = 1;
    const hold = f.mgr.create("agent", "scout: hold", false, { agent: "scout", task: "hold" });
    const holding = f.run(hold, "HANG");
    for (let i = 0; i < 100 && hold.state !== "running"; i++) await new Promise((r) => setTimeout(r, 50));
    const ac = new AbortController();
    const waiting = f.mgr.create("agent", "scout: wait", false, { agent: "scout", task: "wait" });
    const queued = f.run(waiting, "SECOND", { signal: ac.signal, slots: f.mgr.agentSlots });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(waiting.state, "queued");
    ac.abort();
    const t0 = Date.now();
    await queued;                                          // 슬롯이 나기를 기다리지 않고 끝난다
    assert.ok(Date.now() - t0 < 1000);
    assert.equal(waiting.state, "stopped");
    assert.equal(waiting.result, "(stopped before it started)", "뜨기 전에 멈춘 Job 의 결과 글");
    assert.equal(f.mgr.agentSlots.waiting, 0, "기다림 줄에서도 빠진다");
    f.mgr.stop(hold.id);
    await holding;
    assert.equal(f.calls().length, 1, "기다리던 Job 의 자식은 뜨지 않았다");
  } finally { f.done(); }
});

test("subagent: 중단은 vLLM 혼잡 대기도 곧 끝낸다 (자식은 뜨지 않는다)", async () => {
  const http = await import("node:http");
  const srv = http.createServer((_q, res) => { res.writeHead(200, { "content-type": "text/plain" }); res.end('vllm:num_requests_waiting{m="x"} 1\nvllm:kv_cache_usage_perc{m="x"} 0.3\n'); });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const f = await fakeChild();
  const prev = process.env.OXY_VLLM_METRICS;
  process.env.OXY_VLLM_METRICS = "on";
  try {
    const job = f.mgr.create("agent", "scout: a", false, { agent: "scout", task: "a" });
    const ac = new AbortController();
    const t0 = Date.now();
    const p = f.run(job, "a", { signal: ac.signal, metricsBaseUrl: `http://127.0.0.1:${(srv.address() as any).port}/v1` });
    setTimeout(() => ac.abort(), 300);
    await p;
    assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0}ms`);
    assert.equal(job.state, "stopped");
    assert.equal(f.calls().length, 0);
  } finally { if (prev === undefined) delete process.env.OXY_VLLM_METRICS; else process.env.OXY_VLLM_METRICS = prev; srv.close(); f.done(); }
});

test("이어서 시키기: 슬롯을 기다리는 중에 멈춘 Job 은 슬롯이 나도 뜨지 않는다", async () => {
  const f = await fakeChild();
  try {
    const { sessionDirFor } = await import("../agent/extensions/oxy-jobs/resume.ts");
    const j1 = f.mgr.create("agent", "scout: a", false, { agent: "scout", task: "a" });
    j1.session = { id: j1.id, dir: sessionDirFor(f.mgr.runDir, j1.id), cwd: f.dir };
    await f.run(j1, "first", { session: { id: j1.id, dir: j1.session.dir } });
    const hold = f.mgr.create("agent", "scout: hold", false, { agent: "scout", task: "hold" });
    f.mgr.agentSlots.limit = 1;
    const holding = f.run(hold, "HANG");
    for (let i = 0; i < 100 && hold.state !== "running"; i++) await new Promise((r) => setTimeout(r, 50));
    const j2 = f.mgr.create("agent", "scout: b", false, { agent: "scout", task: "b", resumes: j1.id });
    j2.session = { ...j1.session };
    const queued = f.run(j2, "second", { session: { id: j2.session.id, dir: j2.session.dir } });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(j2.state, "queued");
    assert.equal(f.mgr.stop(j2.id), true);
    f.mgr.stop(hold.id);
    await holding; await queued;
    assert.equal(j2.state, "stopped");
    assert.equal(f.calls().length, 2, "첫 Job 과 붙잡은 Job 뿐, 멈춘 Job 은 뜨지 않았다");
  } finally { f.done(); }
});

test("subagent: 실행 중 예외가 나도 이미 멈춘 Job 을 failed 로 덮어쓰지 않는다", async () => {
  const f = await fakeChild();
  try {
    const job = f.mgr.create("agent", "scout: a", false, { agent: "scout", task: "a" });
    const session = { id: "job-1", get dir(): string { f.mgr.stop(job.id); throw new Error("boom"); } };
    await f.run(job, "a", { session });
    assert.equal(job.state, "stopped");
  } finally { f.done(); }
});

// ---------------------------------------------------------------- 컨텍스트 항목 계산 (docs/context-view-spec.md §3 · §4)
const ctxMod = () => import("../agent/extensions/oxygen-pi-tui/context-breakdown.ts");
const SKILLS_SECTION = (names: string[]) => `<skills>\nThe following skills provide specialized instructions.\n\n<available_skills>\n${names.map((n) => `  <skill>\n    <name>${n}</name>\n    <description>Does ${n} things</description>\n    <location>/x/${n}/SKILL.md</location>\n  </skill>`).join("\n")}\n</available_skills>\n</skills>`;
const FILES_SECTION = (files: Array<[string, string]>) => `<project_context>\nProject-specific instructions and guidelines:\n\n${files.map(([p, c]) => `<project_instructions path="${p}">\n${c}\n</project_instructions>`).join("\n\n")}\n</project_context>`;
const tool = (name: string) => ({ name, description: `${name} tool`, parameters: { type: "object", properties: { path: { type: "string" } } } });
const requestMessages = (): any[] => [
  {
    role: "system", content: "", timestamp: 1,
    sections: { preamble: "You are a coding agent.", cwd: "<cwd>\n/work\n</cwd>", skills: SKILLS_SECTION(["find-code", "git-flow", "sql-tips"]), project_context: FILES_SECTION([["C:\\a\\AGENTS.md", "rule one"], ["C:\\proj\\CLAUDE.md", "rule two"]]) },
    toolsAdded: [tool("read"), tool("bash")],
  },
  { role: "user", content: "SECRET-USER-TEXT please read it", timestamp: 2 },
  { role: "assistant", content: [{ type: "thinking", thinking: "SECRET-THINKING" }, { type: "text", text: "SECRET-ANSWER" }, { type: "toolCall", id: "c1", name: "read", arguments: { path: "src/payment/refund.ts" } }], timestamp: 3 },
  { role: "toolResult", toolCallId: "c1", toolName: "read", content: [{ type: "text", text: "SECRET-FILE-BODY ".repeat(200) }], isError: false, timestamp: 4 },
  { role: "custom", customType: "oxy-flow", content: "SECRET-FLOW-STATE", display: false, timestamp: 5 },
  { role: "custom", customType: "oxy-jobs", content: "job done", display: true, timestamp: 6 },
  { role: "user", content: "다음은 한글 메시지입니다", timestamp: 7 },
];

test("컨텍스트 계산: 글자 수 → 토큰 추정은 한글과 그 밖의 글자에 다른 비율을 쓴다", async () => {
  const M = await ctxMod();
  assert.equal(M.estimateTokens(""), 0);
  assert.equal(M.estimateTokens("a".repeat(400)), 400 * M.OTHER_TOKENS_PER_CHAR);
  assert.equal(M.estimateTokens("가".repeat(100)), 100 * M.HANGUL_TOKENS_PER_CHAR);
  assert.equal(M.estimateTokens("가a"), M.HANGUL_TOKENS_PER_CHAR + M.OTHER_TOKENS_PER_CHAR, "섞인 글은 글자별로 센다");
  assert.ok(M.HANGUL_TOKENS_PER_CHAR > 2 * M.OTHER_TOKENS_PER_CHAR, "한글은 같은 글자 수에서 영어보다 토큰이 많다");
  assert.ok(M.estimateTokens("한".repeat(40)) > M.estimateTokens("h".repeat(40)) * 2);
});

test("컨텍스트 계산: 비율로 맞춘 값은 반올림해도 합계가 정확히 총합이다", async () => {
  const M = await ctxMod();
  const cases: Array<[number[], number]> = [[[1, 1, 1], 100], [[3.9, 6, 2.1, 1.7, 24.1], 52_400], [[0.4, 0.4, 0.4], 7], [[5, 0, 0, 5], 1], [[10, 20, 30], 0], [[0, 0], 50], [[1e6, 1, 1], 2]];
  for (const [w, total] of cases) {
    const out = M.scaleToTotal(w, total);
    assert.equal(out.length, w.length);
    assert.ok(out.every((n: number) => Number.isInteger(n) && n >= 0), JSON.stringify(out));
    const wantSum = w.some((x) => x > 0) ? total : 0;
    assert.equal(out.reduce((a: number, b: number) => a + b, 0), wantSum, `${JSON.stringify(w)} → ${JSON.stringify(out)}`);
  }
  const two = M.scaleToTotal([1e6, 1, 1], 1000);
  assert.ok(two[1] >= 1 && two[2] >= 1, "0 이 아닌 항목은 1토큰 이상 (막대에서 한 칸 이상)");
  assert.deepEqual(M.scaleToTotal([0, 5, 0], 9), [0, 9, 0], "0 인 항목은 0 으로 남는다");
});

test("컨텍스트 계산: 요청을 종류별로 나누고 항목 목록에 이름과 크기만 남긴다 (메시지 내용 없음)", async () => {
  const M = await ctxMod();
  const m = M.measureRequest(requestMessages());
  const c = m.categories;
  assert.equal(c.tools.count, 2);
  assert.deepEqual(c.tools.entries.map((e: any) => e.label).sort(), ["bash", "read"]);
  assert.equal(c.skills.count, 3);
  assert.deepEqual(c.skills.entries.map((e: any) => e.label).filter((l: string) => !l.startsWith("(")).sort(), ["find-code", "git-flow", "sql-tips"]);
  assert.equal(c.files.count, 2);
  assert.deepEqual(c.files.entries.filter((e: any) => !e.label.startsWith("(")).map((e: any) => e.label).sort(), ["AGENTS.md", "CLAUDE.md"]);
  assert.ok(c.system.tokens > 0 && c.system.entries.some((e: any) => e.label === "preamble"), "skills · project_context 를 뺀 절은 시스템 프롬프트");
  assert.ok(!c.system.entries.some((e: any) => e.label === "skills" || e.label === "project_context"));
  assert.equal(c.messages.count, 3, "user 2 + assistant 1");
  assert.deepEqual(c.messages.entries.map((e: any) => e.label), ["user #1", "assistant #2", "user #3"]);
  assert.equal(c.results.count, 1);
  assert.equal(c.results.entries[0].label, "read");
  assert.equal(c.results.entries[0].target, "src/payment/refund.ts", "도구 결과는 도구 이름과 대상까지");
  assert.equal(c.work.count, 2);
  assert.deepEqual(c.work.names, ["Flow", "Jobs"]);
  assert.equal(c.summary.tokens, 0);
  assert.ok(c.results.tokens > c.messages.tokens / 3, "큰 도구 결과는 크게 센다");
  assert.ok(!JSON.stringify(m).includes("SECRET"), "메시지 · 결과 내용은 계산 결과에 남지 않는다");
  for (const id of M.CATEGORY_IDS) assert.equal(c[id].tokens, c[id].entries.reduce((s: number, e: any) => s + e.tokens, 0), `${id}: 항목 합 = 종류 합`);
});

test("컨텍스트 계산: 뒤 system 메시지가 절을 바꾸거나 빼고 도구를 더하거나 뺀다, 숨긴 도구는 세지 않는다", async () => {
  const M = await ctxMod();
  const base = requestMessages();
  const patched = [...base, { role: "system", content: "", timestamp: 9, sections: { skills: null, extra: "<extra>more</extra>" }, toolsRemoved: [{ name: "bash" }], toolsAdded: [tool("grep")] }];
  const m = M.measureRequest(patched);
  assert.equal(m.categories.skills.count, 0, "null 은 절을 뺀다");
  assert.ok(m.categories.system.entries.some((e: any) => e.label === "extra"));
  assert.deepEqual(m.categories.tools.entries.map((e: any) => e.label).sort(), ["grep", "read"]);
  const hidden = M.measureRequest(base, { hiddenTools: ["bash"] });
  assert.deepEqual(hidden.categories.tools.entries.map((e: any) => e.label), ["read"]);
});

test("컨텍스트 계산: 압축 요약 · 작업 기록 · 사용자 bash 는 제 종류로, oxy 가 아닌 custom 은 메시지로", async () => {
  const M = await ctxMod();
  const msgs = [
    { role: "compactionSummary", summary: "요약 ".repeat(50), tokensBefore: 9000, timestamp: 1 },
    { role: "custom", customType: "oxy-flow-rollback", content: "r", display: false, timestamp: 2 },
    { role: "custom", customType: "oxy-loop-guard", content: "stop", display: false, timestamp: 3 },
    { role: "custom", customType: "other-ext", content: "hi", display: true, timestamp: 4 },
    { role: "bashExecution", command: "git status", output: "clean", exitCode: 0, cancelled: false, truncated: false, timestamp: 5 },
    { role: "bashExecution", command: "secret", output: "x", excludeFromContext: true, timestamp: 6 },
  ];
  const c = M.measureRequest(msgs).categories;
  assert.ok(c.summary.tokens > 0 && c.summary.count === 1);
  assert.deepEqual(c.work.names, ["Flow", "Loop guard"]);
  assert.equal(c.messages.count, 1);
  assert.equal(c.results.count, 1);
  assert.equal(c.results.entries[0].target, "!git status");
});

test("컨텍스트 계산: 이상한 입력이 와도 던지지 않고 빈 계산을 낸다", async () => {
  const M = await ctxMod();
  for (const bad of [null, undefined, 5, "x", [null, 3, "y", {}, { role: "user" }, { role: "assistant", content: 7 }, { role: "toolResult", content: null }, { role: "system", sections: 5, toolsAdded: "x" }]]) {
    const m = M.measureRequest(bad as any);
    for (const id of M.CATEGORY_IDS) assert.ok(Number.isFinite(m.categories[id].tokens), id);
  }
  const circular: any = { role: "user", content: "a" }; circular.self = circular;
  assert.doesNotThrow(() => M.measureRequest([circular]));
});

test("컨텍스트 계산: 단수 · 복수 (1 tool, 9 tools)", async () => {
  const M = await ctxMod();
  assert.equal(M.countText("tools", 1), "1 tool");
  assert.equal(M.countText("tools", 9), "9 tools");
  assert.equal(M.countText("skills", 1), "1 skill");
  assert.equal(M.countText("files", 2), "2 files");
  assert.equal(M.countText("files", 1), "1 file");
  assert.equal(M.countText("messages", 1), "1 message");
  assert.equal(M.countText("messages", 34), "34 messages");
  assert.equal(M.countText("results", 1), "1 result");
  assert.equal(M.countText("results", 27), "27 results");
  assert.equal(M.countText("tools", 0), "0 tools");
  assert.equal(M.countText("system", 5), "", "개수를 쓰지 않는 종류");
});

const windowInput = { window: 131_072, rollover: { enabled: true, pct: 50 }, workRecord: true, compaction: { enabled: true, reserveTokens: 49_152 } };

test("컨텍스트 계산: 총합을 모르는 때(압축 직후) · 첫 요청 전은 0 이 아니라 상태로 돌려준다", async () => {
  const M = await ctxMod();
  const measure = M.measureRequest(requestMessages());
  const none = M.buildBreakdown(null, { tokens: 5000, contextWindow: 131_072 }, windowInput);
  assert.equal(none.state, "no-request");
  assert.equal(none.percent, null, "첫 요청 전에는 막대 · 퍼센트가 없다");
  const unknown = M.buildBreakdown(measure, { tokens: null, contextWindow: 131_072 }, windowInput);
  assert.equal(unknown.state, "unknown-total");
  assert.equal(unknown.total, null);
  assert.equal(unknown.percent, null);
  assert.ok(unknown.estimateTotal > 0);
  assert.ok(unknown.categories.every((k: any) => k.estimate && k.share === null), "추정값만, 퍼센트 없음");
  const noModel = M.buildBreakdown(measure, undefined, windowInput);
  assert.equal(noModel.state, "unknown-total");
});

test("컨텍스트 계산: 알 때는 종류 합 = 총합 (서버가 센 값), 종류 안의 항목 합 = 종류 합", async () => {
  const M = await ctxMod();
  const measure = M.measureRequest(requestMessages());
  for (const total of [1, 10, 777, 5_943, 52_437, 131_072]) {
    const b = M.buildBreakdown(measure, { tokens: total, contextWindow: 131_072 }, windowInput);
    assert.equal(b.state, "known");
    assert.equal(b.total, total);
    assert.equal(b.categories.reduce((s: number, k: any) => s + k.tokens, 0), total, `total ${total}`);
    for (const k of b.categories) assert.equal(k.entries.reduce((s: number, e: any) => s + e.tokens, 0), k.tokens, `${k.id} @${total}`);
    assert.equal(b.groups.start + b.groups.conversation, total);
    assert.ok(Math.abs(b.percent - (total / 131_072) * 100) < 1e-9);
  }
  const b = M.buildBreakdown(measure, { tokens: 52_437, contextWindow: 131_072 }, windowInput);
  assert.deepEqual(b.categories.map((k: any) => k.id), ["system", "tools", "skills", "files", "messages", "results", "work"], "압축 요약은 그 종류가 있을 때만");
  const tools = b.categories.find((k: any) => k.id === "tools");
  assert.equal(tools.countText, "2 tools");
  assert.ok(tools.entries[0].tokens >= tools.entries[1].tokens, "항목은 큰 것부터");
  assert.ok(tools.share > 0 && tools.share < 100);
  assert.deepEqual(b.categories.find((k: any) => k.id === "work").names, ["Flow", "Jobs"]);
});

test("컨텍스트 계산: 한글 메시지는 같은 글자 수의 영어보다 큰 몫을 받는다", async () => {
  const M = await ctxMod();
  const mk = (text: string) => M.measureRequest([{ role: "system", content: "s".repeat(400), timestamp: 0 }, { role: "user", content: text, timestamp: 1 }]);
  const ko = M.buildBreakdown(mk("가".repeat(400)), { tokens: 2000, contextWindow: 100_000 }, windowInput);
  const en = M.buildBreakdown(mk("a".repeat(400)), { tokens: 2000, contextWindow: 100_000 }, windowInput);
  const of = (b: any, id: string) => b.categories.find((k: any) => k.id === id).tokens;
  assert.ok(of(ko, "messages") > of(en, "messages"), "총합이 같아도 한글 대화가 더 큰 몫");
  assert.ok(of(ko, "messages") / of(ko, "system") > 2 * (of(en, "messages") / of(en, "system")), "같은 글자 수의 영어 시스템 글 대비 2배 넘게 크다");
});

test("컨텍스트 계산: 응답이 끝나면 그 메시지가 종류에 더해진다", async () => {
  const M = await ctxMod();
  const m0 = M.measureRequest(requestMessages());
  const m1 = M.appendMessage(m0, { role: "assistant", content: [{ type: "text", text: "a".repeat(800) }] });
  assert.equal(m1.categories.messages.count, m0.categories.messages.count + 1);
  assert.equal(m1.categories.messages.entries.at(-1)!.label, "assistant #4");
  assert.equal(m0.categories.messages.count, 3, "원본은 바뀌지 않는다");
  const m2 = M.appendMessage(m1, { role: "toolResult", toolCallId: "c9", toolName: "bash", content: [{ type: "text", text: "ok" }] });
  assert.equal(m2.categories.results.entries.at(-1)!.label, "bash");
});

test("컨텍스트 계산: 새 세션 · 자동 압축 지점은 실제 설정으로 계산하고, 꺼졌거나 0 이하면 뺀다", async () => {
  const M = await ctxMod();
  const t = M.thresholds(windowInput);
  assert.deepEqual(t.newSession, { tokens: 65_536, percent: 50 });
  assert.deepEqual(t.autoCompact, { tokens: 81_920, percent: 62.5 });
  assert.deepEqual(t.list.map((x: any) => x.kind), ["newSession", "autoCompact"], "먼저 일어나는 순서");
  assert.equal(M.thresholds({ ...windowInput, rollover: { enabled: false, pct: 50 } }).newSession, undefined);
  assert.equal(M.thresholds({ ...windowInput, workRecord: false }).newSession, undefined, "작업 기록이 없으면 새 세션으로 넘어가지 않는다");
  assert.equal(M.thresholds({ ...windowInput, rollover: { enabled: true, pct: 0 } }).newSession, undefined);
  assert.equal(M.thresholds({ ...windowInput, rollover: { enabled: true, pct: 150 } }).newSession, undefined, "창을 넘는 값은 일어나지 않는다");
  assert.equal(M.thresholds({ ...windowInput, compaction: { enabled: false, reserveTokens: 49_152 } }).autoCompact, undefined);
  assert.equal(M.thresholds({ ...windowInput, compaction: { enabled: true, reserveTokens: 131_072 } }).autoCompact, undefined, "창 − reserve 가 0 이하");
  assert.equal(M.thresholds({ ...windowInput, compaction: { enabled: true, reserveTokens: 200_000 } }).autoCompact, undefined);
  assert.deepEqual(M.thresholds({ ...windowInput, compaction: { enabled: true, reserveTokens: 0 } }).autoCompact, { tokens: 131_072, percent: 100 });
  assert.deepEqual(M.thresholds({ ...windowInput, window: 0 }).list, [], "창을 모르면 표시 없음");
  const small = M.thresholds({ ...windowInput, window: 65_536, rollover: { enabled: true, pct: 50 } });
  assert.deepEqual(small.list.map((x: any) => x.kind), ["autoCompact", "newSession"], "창이 작으면 압축이 먼저 일어난다");
});

test("컨텍스트 계산: 자동 압축 설정은 pi 설정(전역 + 프로젝트 합친 것)에서 모델별 값 · 기본값 순으로 읽는다", async () => {
  const M = await ctxMod();
  assert.deepEqual(M.compactionSettings({}, undefined), { enabled: true, reserveTokens: 16_384 }, "pi 기본값");
  assert.deepEqual(M.compactionSettings({ compaction: { enabled: false, reserveTokens: 49_152 } }, undefined), { enabled: false, reserveTokens: 49_152 });
  const s = { compaction: { reserveTokens: 49_152, modelOverrides: { "oxy-vllm/m1": { reserveTokens: 20_000 } } } };
  assert.equal(M.compactionSettings(s, { provider: "oxy-vllm", id: "m1" }).reserveTokens, 20_000, "모델별 값이 먼저");
  assert.equal(M.compactionSettings(s, { provider: "oxy-vllm", id: "other" }).reserveTokens, 49_152);
  assert.equal(M.compactionSettings({ compaction: { reserveTokens: "x" } } as any, undefined).reserveTokens, 16_384, "잘못된 값은 기본값");
  assert.equal(M.compactionSettings(null as any, undefined).enabled, true);
});

test("컨텍스트 계산: 새 세션 설정은 oxy-flow 와 같은 환경변수를 읽는다", async () => {
  const M = await ctxMod();
  const keys = ["OXY_FLOW", "OXY_FLOW_ROLLOVER", "OXY_FLOW_ROLLOVER_PCT", "OXY_SUBAGENT_DEPTH"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];
    assert.deepEqual(M.rolloverSetting(), { enabled: true, pct: 50 });
    process.env.OXY_FLOW_ROLLOVER_PCT = "70";
    assert.deepEqual(M.rolloverSetting(), { enabled: true, pct: 70 });
    process.env.OXY_FLOW_ROLLOVER = "off";
    assert.equal(M.rolloverSetting().enabled, false);
    delete process.env.OXY_FLOW_ROLLOVER; process.env.OXY_FLOW = "off";
    assert.equal(M.rolloverSetting().enabled, false, "oxy-flow 자체가 꺼지면 넘어가지 않는다");
    delete process.env.OXY_FLOW; process.env.OXY_SUBAGENT_DEPTH = "1";
    assert.equal(M.rolloverSetting().enabled, false, "subagent 안에서는 oxy-flow 가 동작하지 않는다");
  } finally { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
});

test("컨텍스트 계산: 첫 요청 전에는 처음부터 실리는 것만 추정한다 (시스템 옵션 · 도구 정의)", async () => {
  const M = await ctxMod();
  const opts = {
    customPrompt: "You are Oxygen.", appendSystemPrompt: "", sections: { tools: "<tools>\n- read\n</tools>" },
    contextFiles: [{ path: "C:\\a\\AGENTS.md", content: "x".repeat(400) }],
    skills: [{ name: "find-code", description: "Find code quickly" }, { name: "git-flow", description: "Git" }],
    selectedTools: ["read", "bash"], hiddenTools: ["bash"],
  };
  const m = M.measureStart(opts, [tool("read"), tool("bash"), tool("grep")]);
  assert.equal(m.source, "start");
  assert.equal(m.categories.files.count, 1);
  assert.equal(m.categories.skills.count, 2);
  assert.deepEqual(m.categories.tools.entries.map((e: any) => e.label), ["read"], "켜진 도구만, 숨긴 것은 뺌");
  assert.equal(m.categories.messages.count, 0);
  const b = M.buildBreakdown(m, { tokens: null, contextWindow: 131_072 }, windowInput);
  assert.equal(b.state, "no-request");
  assert.ok(b.estimateTotal > 0 && b.categories.find((k: any) => k.id === "files").estimate);
  assert.equal(M.measureStart(undefined as any, undefined as any).source, "start", "옵션을 못 읽어도 던지지 않는다");
});

test("컨텍스트 추적: 요청마다 최신 계산만 메모리에 두고, 던지지 않으며, 새 세션에서 비운다", async () => {
  const T = await import("../agent/extensions/oxygen-pi-tui/context-tracker.ts");
  const t = new T.ContextTracker();
  assert.equal(t.latest(), null);
  t.onRequest(requestMessages(), { hiddenTools: [] });
  const first = t.latest()!;
  assert.equal(first.categories.messages.count, 3);
  t.onMessageEnd({ role: "assistant", content: [{ type: "text", text: "hi" }] });
  assert.equal(t.latest()!.categories.messages.count, 4);
  t.onRequest(requestMessages().slice(0, 2), {});
  assert.equal(t.latest()!.categories.messages.count, 1, "새 요청이 앞의 것을 대신한다");
  assert.doesNotThrow(() => t.onRequest({ get length(): number { throw new Error("boom"); } } as any, {}));
  assert.equal(t.latest()!.categories.messages.count, 1, "실패하면 앞의 계산을 그대로 둔다");
  assert.doesNotThrow(() => t.onMessageEnd(undefined as any));
  t.afterCompaction([{ role: "compactionSummary", summary: "sum", tokensBefore: 1, timestamp: 1 }, { role: "user", content: "kept", timestamp: 2 }]);
  const c = t.latest()!.categories;
  assert.ok(c.tools.count === 0 || c.tools.count === 2, "처음부터 실리는 것은 앞의 계산에서 이어 받는다");
  assert.equal(c.summary.count, 1);
  assert.equal(c.messages.count, 1);
  t.reset();
  assert.equal(t.latest(), null);
});

test("컨텍스트 추적: 압축 뒤에도 처음부터 실리는 것은 이어 받는다", async () => {
  const T = await import("../agent/extensions/oxygen-pi-tui/context-tracker.ts");
  const t = new T.ContextTracker();
  t.onRequest(requestMessages(), {});
  t.afterCompaction([{ role: "compactionSummary", summary: "s", tokensBefore: 1, timestamp: 1 }]);
  const c = t.latest()!.categories;
  assert.equal(c.tools.count, 2);
  assert.equal(c.skills.count, 3);
  assert.equal(c.files.count, 2);
  assert.equal(c.messages.count, 0);
  assert.equal(c.results.count, 0);
});

test("컨텍스트 추적: 뷰가 열릴 때 계산 + 서버 총합 + 실제 설정의 지점을 모아 준다 (요청 전에는 옵션에서 센다)", async () => {
  const T = await import("../agent/extensions/oxygen-pi-tui/context-tracker.ts");
  const keys = ["OXY_FLOW", "OXY_FLOW_ROLLOVER", "OXY_FLOW_ROLLOVER_PCT", "OXY_SUBAGENT_DEPTH"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  try {
  const t = new T.ContextTracker();
  const settings = { compaction: { enabled: true, reserveTokens: 49_152 } };
  const usage = { tokens: 52_437, contextWindow: 131_072 };
  const before = T.currentBreakdown({ tracker: t, usage: { tokens: null, contextWindow: 131_072 }, model: undefined, settings, workRecord: true, start: () => ({ options: { customPrompt: "p", contextFiles: [{ path: "/a/AGENTS.md", content: "x" }] }, tools: [tool("read")] }) });
  assert.equal(before.state, "no-request");
  assert.equal(before.categories.find((k: any) => k.id === "files")!.count, 1);
  t.onRequest(requestMessages(), {});
  const b = T.currentBreakdown({ tracker: t, usage, model: { provider: "oxy-vllm", id: "m1" }, settings, workRecord: true });
  assert.equal(b.state, "known");
  assert.equal(b.categories.reduce((s: number, k: any) => s + k.tokens, 0), 52_437);
  assert.deepEqual(b.thresholds.list.map((x: any) => x.kind), ["newSession", "autoCompact"]);
  const off = T.currentBreakdown({ tracker: t, usage, model: undefined, settings: { compaction: { enabled: false } }, workRecord: false });
  assert.deepEqual(off.thresholds.list, [], "자동 압축이 꺼지고 작업 기록이 없으면 지점이 없다");
  const thrown = T.currentBreakdown({ tracker: new T.ContextTracker(), usage, model: undefined, settings, workRecord: true, start: () => { throw new Error("x"); } });
  assert.equal(thrown.state, "no-request", "옵션을 못 읽어도 던지지 않는다");
  } finally { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
});

// ---------------------------------------------------------------- 컨텍스트 뷰: 선택 · 색 · 그리기 (docs/context-view-spec.md §2 · §3)
const viewMod = () => import("../agent/extensions/oxygen-pi-tui/context-view.ts");
const edMod = () => import("../agent/extensions/oxygen-pi-tui/editor.ts");
const vw = (s: string) => [...s.replace(/\x1b\[[0-9;]*m/g, "")].reduce((n, ch) => n + (/[가-힣]/.test(ch) ? 2 : 1), 0);
const vm = { width: vw, trunc: (s: string, w: number, e = "…") => { let out = ""; for (const ch of s) { if (vw(out + ch) > w - vw(e)) break; out += ch; } return out + e; } };
const glyphMod = () => import("../agent/extensions/oxygen-pi-tui/glyphs.ts");
const vgU = (await glyphMod()).glyphs("unicode");
const vgA = (await glyphMod()).glyphs("ascii");
const vg = vgU;
const tagStyle = (noColor = false) => ({
  noColor, frame: (s: string) => s, text: (s: string) => s, bold: (s: string) => s, muted: (s: string) => s, warning: (s: string) => `\x1b[33m${s}\x1b[39m`,
  brand: (s: string) => s, rowSel: (s: string) => s, cat: (_id: string, s: string) => s, free: (s: string) => s,
});
const viewBreakdown = async (usage: { tokens: number | null; contextWindow: number } | null = { tokens: 52_437, contextWindow: 131_072 }, input: any = windowInput, msgs: any[] = requestMessages()) => {
  const M = await ctxMod();
  return M.buildBreakdown(M.measureRequest(msgs, {}), usage ?? undefined, input);
};
const plainLines = (l: string[]) => l.map((x) => x.replace(/\x1b\[[0-9;]*m/g, ""));

test("컨텍스트 뷰 선택 [BEHAVIOR]: 순서는 Flow → Jobs → ctx, ctx 는 줄에 그리지 않고 차례만 센다 (빈 항목이어도 ctx 만 있으면 고를 수 있다)", async () => {
  const { barItems, barLine } = await import("../agent/extensions/oxy-monitor/bar.ts");
  const none = new Set<string>();
  const flow = { hasContent: true, done: 3, total: 7, node: "n4" };
  const items = barItems({ active: 1, recent: 0 }, flow, none, { available: true, open: false });
  assert.deepEqual(items.map((i) => i.kind), ["flow", "jobs", "ctx"]);
  assert.deepEqual(barItems(null, null, none, { available: true, open: true }).map((i) => [i.kind, i.open]), [["ctx", true]], "Flow · Jobs 가 없으면 ctx 만");
  assert.deepEqual(barItems(null, null, none, { available: false, open: false }), [], "oxygen-pi-tui 가 꺼져 있으면 ctx 항목이 없다");
  assert.deepEqual(barItems(null, null, none), [], "인자를 안 주면 ctx 없음 (기존 호출)");
  const st = { width: vw, glyph: () => "·", item: (s: string) => s, focus: (s: string) => `[${s}]`, hint: (s: string) => `{${s}}` };
  const onCtx = barLine(items, 2, 80, st);
  assert.match(onCtx.line, /\{←→ 이동  Enter 열기·닫기  ↑ 입력창\}$/, "ctx 를 골랐어도 키 안내는 이 줄에");
  assert.ok(!onCtx.line.includes("[") , "ctx 는 이 줄에서 강조하지 않는다");
  assert.deepEqual(onCtx.ranges.map((r) => r.kind), ["flow", "jobs"], "클릭 범위는 그려진 것만");
  const only = barLine(barItems(null, null, none, { available: true, open: false }), 0, 80, st);
  assert.equal(only.line.trim(), "{←→ 이동  Enter 열기·닫기  ↑ 입력창}", "그릴 항목이 없어도 키 안내는 보인다");
  assert.deepEqual(only.ranges, []);
});

test("컨텍스트 뷰 색 [BEHAVIOR]: 50% 경고는 그대로, 빨강은 자동 압축 지점 − 5%p (꺼지면 85%)", async () => {
  const E = await edMod();
  const at = 62.5;   // 131,072 창 · 예약 49,152
  assert.deepEqual([49.9, 50, 56.9, 57.5, 62.5, 100].map((p) => E.usageLevelAt(p, at)), ["normal", "warning", "warning", "error", "error", "error"]);
  assert.deepEqual([84.9, 85].map((p) => E.usageLevelAt(p, null)), ["warning", "error"], "자동 압축이 꺼져 있으면 85%");
  assert.equal(E.usageLevelAt(80, 0), "warning", "계산값이 0 이하면 지점이 없는 것");
  assert.equal(E.usageLevelAt(null, at), "normal");
});

test("컨텍스트 뷰 `ctx …` 범위 [BEHAVIOR]: 꼬리(rpm · 금액)는 제외하고, 폭 종류마다 · `ctx ?` 도 잡는다", async () => {
  const E = await edMod();
  const usage = { percent: 40, tokens: 52_000, contextWindow: 131_072, rate: "3 rpm · 12.4K tpm" };
  for (const [width, wc] of [[100, "wide"], [80, "normal"], [56, "narrow"]] as const) {
    const p = E.usageParts(usage, wc, "·");
    const whole = E.usageLabel(usage, wc, "·");
    const span = E.rightLabelSpan(vm, width, "", whole)!;
    assert.equal(span.end, width - 3, `${width}칸: 오른쪽 끝은 ─ 와 모서리 앞`);
    assert.equal(span.end - span.start, vw(whole));
    assert.ok(whole.startsWith(p.ctx));
    assert.equal(p.ctx, wc === "narrow" ? "ctx 40%" : "ctx 40% · 52K/131K");
    assert.equal(p.tail, wc === "narrow" ? "" : "3 rpm · 12.4K tpm");
  }
  assert.deepEqual(E.usageParts({ percent: null }, "narrow", "·"), { ctx: "ctx ?", tail: "" });
  const q = E.rightLabelSpan(vm, 56, "", "ctx ?")!;
  assert.equal(q.end - q.start, 5);
  assert.equal(E.rightLabelSpan(vm, 56, "", ""), null);
  // 줄의 실제 모양과 같은 위치: borderLine 이 그린 줄에서 라벨이 그 열에 있다
  const line = E.borderLine(vm, vg, 56, [vg.bl, vg.br], "", "ctx 40%", (s: string) => s);
  const sp = E.rightLabelSpan(vm, 56, "", "ctx 40%")!;
  assert.equal([...line].slice(sp.start, sp.end).join(""), "ctx 40%");
  assert.equal(vw(line), 56);
});

test("컨텍스트 뷰 그리기 [CONTRACT]: 모든 줄이 정확히 폭, 줄 수는 높이 이하, 글은 명세 그대로 (60칸 · 54칸)", async () => {
  const V = await viewMod();
  const b = await viewBreakdown();
  for (const width of [60, 54]) {
    const lines = V.renderContextView({ m: vm, g: vg, width, height: 30, breakdown: b, modelId: "qwen3-30b", state: V.initialViewState("tools"), st: tagStyle() });
    assert.ok(lines.every((l) => vw(l) === width), `${width}: 폭 ${lines.map(vw).join(",")}`);
    const t = plainLines(lines).join("\n");
    assert.match(t, /^╭─ ◆ Context ─+ qwen3-30b · 131K ─╮/);
    for (const s of ["Loaded at start", "System prompt", "Tool definitions", "Skill list", "Project instructions", "Added by the conversation", "Messages", "Tool results", "Work record", "Total from the server. Items are estimated.", "▲▼ Move  Enter Details  Esc Close", "52.4K used · 40%"]) assert.ok(t.includes(s), s);
    assert.ok(!t.includes("Compaction summary"), "압축 전에는 없다");
    assert.match(t, /▸ ■ Tool definitions/);
    assert.match(t, /until new session/);
    assert.match(t, /new session 50%/);
    assert.match(t, /auto-compact 63%/);
    assert.match(lines.at(-1)!, /^╰─+╯$/);
  }
});

test("컨텍스트 뷰 줄이기 [BEHAVIOR]: 모자라면 설명 → 빈 줄 → 소계 순서로 빼고, 그래도 모자라면 목록을 스크롤하되 테두리 · 고른 줄 · 키 안내는 남긴다", async () => {
  const V = await viewMod();
  const b = await viewBreakdown();
  const st = V.initialViewState("work");
  const at = (height: number, state = st) => plainLines(V.renderContextView({ m: vm, g: vg, width: 60, height, breakdown: b, modelId: "m", state, st: tagStyle() }));
  const full = at(40);
  const h = full.length;
  const has = (l: string[], s: string) => l.some((x) => x.includes(s));
  assert.ok(has(full, "Total from the server"));
  const a = at(h - 1);
  assert.ok(!has(a, "Total from the server") && has(a, "Loaded at start"), "설명 줄이 먼저");
  const c = at(h - 4);
  assert.ok(!has(c, "Total from the server"));
  assert.equal(c.filter((x) => /^│ +│$/.test(x)).length, 0, "빈 줄도 빠졌다");
  assert.ok(has(c, "Loaded at start"), "소계는 아직 있다");
  const d = at(h - 6);
  assert.ok(!has(d, "Loaded at start") || !has(d, "Added by the conversation"), "소계가 빠지기 시작");
  for (const rows of [8, 7, 6]) {
    const s = at(rows);
    assert.ok(s.length <= rows, `${rows}줄: ${s.length}`);
    assert.match(s[0], /^╭/); assert.match(s.at(-1)!, /^╰/);
    assert.ok(has(s, "Esc Close"), `${rows}: 키 안내`);
    assert.ok(has(s, "▸"), `${rows}: 고른 줄`);
  }
  // 고른 줄이 목록 아래쪽이어도 스크롤되어 보인다
  assert.ok(has(at(7, V.initialViewState("work")), "▸ ■ Work record"));
  assert.ok(has(at(7, V.initialViewState("tools")), "▸ ■ Tool definitions"));
});

test("컨텍스트 뷰 너무 작음 [BEHAVIOR]: 뷰가 들어갈 수 없으면 안내 한 줄(상자)을 그리고 줄 수를 넘지 않는다", async () => {
  const V = await viewMod();
  const b = await viewBreakdown();
  const small = (width: number, height: number) => V.renderContextView({ m: vm, g: vg, width, height, breakdown: b, state: V.initialViewState(), st: tagStyle() });
  assert.ok(plainLines(small(60, 4)).join("\n").includes("Too small"));
  assert.ok(small(60, 4).length <= 4);
  const one = small(60, 1);
  assert.equal(one.length, 1);
  assert.ok(one[0].startsWith("Too small"));
  assert.ok(small(30, 30).every((l) => vw(l) <= 30));
  assert.equal(small(60, 0).length <= 1, true);
});

test("컨텍스트 뷰 모를 때 [BEHAVIOR]: 압축 직후와 요청 전은 막대 · 퍼센트 없이 추정만 (명세 §3 모르는 상태)", async () => {
  const V = await viewMod();
  const M = await ctxMod();
  const render = (b: any) => plainLines(V.renderContextView({ m: vm, g: vg, width: 60, height: 40, breakdown: b, modelId: "m", state: V.initialViewState(), st: tagStyle() })).join("\n");
  const after = render(M.buildBreakdown(M.measureRequest(requestMessages(), { source: "compaction" }), { tokens: null, contextWindow: 131_072 }, windowInput));
  assert.match(after, /Usage is known after the next reply/);
  assert.match(after, /Just compacted: no count from the server yet\./);
  assert.match(after, /Items below are estimates only: about \d/);
  assert.ok(!/%/.test(after.split("Loaded at start")[0]), "퍼센트 · 막대 없음");
  assert.ok(!after.includes("until"));
  const start = render(M.buildBreakdown(M.measureStart({ customPrompt: "p" } as any, [tool("read")]), { tokens: null, contextWindow: 131_072 }, windowInput));
  assert.match(start, /No request sent yet/);
  assert.ok(!start.includes("Usage is known"));
});

test("컨텍스트 뷰 경고 · NO_COLOR [BEHAVIOR]: 새 세션 지점을 넘으면 `New session on next message`(warning), NO_COLOR 는 남은 칸이 `·`", async () => {
  const V = await viewMod();
  const over = await viewBreakdown({ tokens: 70_000, contextWindow: 131_072 });
  const t = V.renderContextView({ m: vm, g: vg, width: 60, height: 40, breakdown: over, state: V.initialViewState(), st: tagStyle() }).join("\n");
  assert.ok(t.includes("\x1b[33mNew session on next message"));
  const nc = plainLines(V.renderContextView({ m: vm, g: vg, width: 60, height: 40, breakdown: await viewBreakdown(), state: V.initialViewState(), st: tagStyle(true) }));
  const bar = nc[2];
  assert.match(bar, /[█▀]+·+/, "채움 뒤에 `·` 로 남은 칸");
  const colored = plainLines(V.renderContextView({ m: vm, g: vg, width: 60, height: 40, breakdown: await viewBreakdown(), state: V.initialViewState(), st: tagStyle(false) }));
  assert.ok(!colored[2].includes("·"));
  assert.equal(vw(bar), 60);
  // 작은 종류도 한 칸 이상
  const M = await ctxMod();
  const tiny = M.buildBreakdown(M.measureRequest(requestMessages(), {}), { tokens: 1_000_000, contextWindow: 2_000_000 }, { ...windowInput, window: 2_000_000 });
  const cells = V.barCells(tiny, 56, tagStyle(true), vg);
  assert.equal(cells.length, 56);
});

test("컨텍스트 뷰 자세히 [BEHAVIOR]: 큰 것부터, 넘치면 `<n> more`, ▼ 로 이어 보고, Esc 는 한 단계씩", async () => {
  const V = await viewMod();
  const M = await ctxMod();
  const many = requestMessages();
  for (let i = 0; i < 30; i++) many.push({ role: "user", content: `question ${i} ${"x".repeat(i * 7)}`, timestamp: 10 + i });
  const b = M.buildBreakdown(M.measureRequest(many, {}), { tokens: 60_000, contextWindow: 131_072 }, windowInput);
  const rows = V.detailCapacity(24);
  let s = V.initialViewState("messages");
  s = V.nextViewState(s, "enter", b, rows).state;
  assert.equal(s.screen, "detail");
  const draw = (state: any) => plainLines(V.renderContextView({ m: vm, g: vg, width: 60, height: 24, breakdown: b, state, st: tagStyle() }));
  const first = draw(s);
  const all = first.join("\n");
  assert.match(all, /Context › Messages/);
  assert.match(all, /Largest first, in the current request only\./);
  assert.match(all, /▲▼ Move  Esc Back/);
  assert.match(all, /\d+ more/);
  assert.ok(first.length <= 24);
  assert.ok(first.every((l) => vw(l) === 60));
  // ▼ 를 `more` 줄까지 눌러 펼치면 뒤 항목이 이어진다
  let t = s;
  for (let i = 0; i < rows + 3; i++) t = V.nextViewState(t, "down", b, rows).state;
  assert.ok(t.detail.expanded);
  const later = draw(t).join("\n");
  assert.ok(!/\d+ more/.test(later), "펼치면 more 줄이 사라진다");
  assert.match(later, /▸/);
  // ▲ 로 되돌아가도 고른 줄은 창 안에 있다
  for (let i = 0; i < 50; i++) t = V.nextViewState(t, "up", b, rows).state;
  assert.equal(t.detail.sel, 0);
  // Esc: 자세히 → 보통, 보통 → 닫기
  const back = V.nextViewState(t, "escape", b, rows);
  assert.equal(back.state.screen, "main");
  assert.ok(!back.close);
  assert.ok(V.nextViewState(back.state, "escape", b, rows).close);
  // 보통 화면의 ▲▼ 는 끝에서 멈추고 (돌아 감기지 않는다) Enter 는 고른 종류의 자세히
  const top = V.nextViewState(V.initialViewState("system"), "up", b, rows).state;
  assert.equal(top.selected, "system");
});

test("컨텍스트 뷰 자리 [CONTRACT]: 입력창(자동완성 · 여러 줄 포함)과 바 · 푸터 위, 폭 60 (56칸 화면은 54)", async () => {
  const { viewLayout } = await import("../agent/extensions/oxygen-pi-tui/context-ui.ts");
  assert.deepEqual(viewLayout(24, 80, 3, 1), { width: 60, height: 24 - (3 + 1 + 1), bottom: 5 });
  assert.equal(viewLayout(24, 56, 3, 0).width, 54);
  assert.equal(viewLayout(24, 80, 9, 1).height, 24 - 11, "입력창이 커지면 창은 줄어든다");
  assert.equal(viewLayout(5, 80, 9, 1).height, 0, "음수가 되지 않는다");
});

test("컨텍스트 뷰 공유 표면 [BEHAVIOR]: 입력창이 없으면 ctx 항목이 없고, 붙이면 토글이 뷰 열기 · 닫기 (TUI 가 아니면 아무 일도 하지 않는다)", async () => {
  const { ContextUi, runContextCommand, CTX_KEY } = await import("../agent/extensions/oxygen-pi-tui/context-ui.ts");
  const { ContextTracker } = await import("../agent/extensions/oxygen-pi-tui/context-tracker.ts");
  const G = await import("../agent/extensions/oxygen-pi-tui/glyphs.ts");
  const pi: any = { getSettings: () => ({}), getAllTools: () => [] };
  const ui = new ContextUi(pi, new ContextTracker(), G.glyphs("unicode"), { matches: () => false, measure: vm });
  ui.publish();
  try {
    const shared = (globalThis as any)[CTX_KEY];
    assert.equal(shared.available(), false);
    let shown = 0;
    let closed = 0;
    const ctx: any = { mode: "tui", model: { id: "m" }, getContextUsage: () => ({ tokens: 10, contextWindow: 100_000, percent: 0.01 }), ui: { custom: (_f: any, o: any) => { shown++; o.onHandle({ hide() {} }); return new Promise(() => {}); } } };
    ui.bind(ctx);
    assert.equal(shared.available(), true);
    shared.setSelected(true);
    assert.equal(ui.isSelected(), true);
    shared.toggle();
    assert.equal(shown, 1);
    assert.equal(shared.isOpen(), true);
    shared.toggle();
    assert.equal(shared.isOpen(), false, "다시 고르면 닫힌다");
    ui.toggle(); ui.toggle();
    assert.equal(shown, 2);
    ui.bind(null);
    assert.equal(shared.available(), false, "입력창을 떼면 ctx 항목이 없다");
    assert.equal(shared.isOpen(), false, "입력창을 떼면 뷰도 닫혀 초점이 남지 않는다");
    void closed;
    const plain: any = { mode: "print", ui: { custom: () => { throw new Error("TUI 가 아님"); } } };
    ui.bind(plain);
    runContextCommand(ui, plain);   // 던지지 않는다
    assert.equal(ui.isOpen(), false);
  } finally { ui.unpublish(); }
  assert.equal((globalThis as any)[CTX_KEY], undefined);
});

// ---------------------------------------------------------------- 컨텍스트 뷰 보강: 내려가기 · 글자 정리 · 기호 · 수명 · 클릭 · 바 키
const manyMessages = (n: number): any[] => {
  const list = requestMessages();
  for (let i = 0; i < n; i++) list.push({ role: "user", content: `question ${i} ${"x".repeat(i * 13)}`, timestamp: 100 + i });
  return list;
};
const selectedLabel = (lines: string[]) => plainLines(lines).find((l) => l.includes("▸"))?.replace(/^│ ▸ /, "").replace(/ +\d[\d.]*K? *│$/, "").trim();

test("컨텍스트 뷰 자세히 [BEHAVIOR]: ▼ 를 끝까지 눌러 가면 모든 항목이 한 번씩 고른 줄이 된다 (`<n> more` 줄 다음은 첫 숨은 항목)", async () => {
  const V = await viewMod();
  const b = await viewBreakdown({ tokens: 60_000, contextWindow: 131_072 }, windowInput, manyMessages(40));
  const entries = b.categories.find((c: any) => c.id === "messages")!.entries;
  assert.ok(entries.length >= 40);
  for (const height of [12, 14, 18, 24, 30]) {
    const rows = V.detailCapacity(height);
    const draw = (state: any) => V.renderContextView({ m: vm, g: vg, width: 60, height, breakdown: b, state, st: tagStyle() });
    let s = V.nextViewState(V.initialViewState("messages"), "enter", b, rows).state;
    const seen: string[] = [];
    let steps = 0;
    for (; steps < entries.length + 5; steps++) {
      const lines = draw(s);
      assert.ok(lines.length <= height, `${height}: 줄 수`);
      const sel = selectedLabel(lines);
      assert.ok(sel, `${height}: 고른 줄이 항상 보인다 (step ${steps})`);
      seen.push(sel!);
      const next = V.nextViewState(s, "down", b, rows).state;
      if (JSON.stringify(next.detail) === JSON.stringify(s.detail)) break;
      s = next;
    }
    const drawnAsSelected = new Set(seen);
    const missing = entries.filter((e: any) => !drawnAsSelected.has(e.label)).map((e: any) => e.label);
    assert.deepEqual(missing, [], `${height}칸 높이: 고른 줄이 된 적 없는 항목`);
    // 위로 되돌아갈 때도 같은 항목을 거친다
    for (let i = 0; i < entries.length + 5; i++) s = V.nextViewState(s, "up", b, rows).state;
    assert.equal(selectedLabel(draw(s)), entries[0].label, `${height}: ▲ 로 처음까지`);
  }
});

test("컨텍스트 뷰 글자 정리 [CONTRACT]: 도구 인자 · 경로 · 이름 · 표시 이름의 제어 문자(C0 · DEL · C1 · ESC · 줄바꿈)는 창에 닿지 않는다", async () => {
  const V = await viewMod();
  const M = await ctxMod();
  const evil = "ok\x1b[2J\x1b]52;c;QUJD\x07\x00\x7f\x9b\nline2\r\u2028end";
  assert.equal(V.cleanText(evil).match(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/), null);
  assert.equal(V.cleanText("a\nb\tc"), "a b c", "줄바꿈 · 탭은 빈칸 하나로");
  assert.equal(V.cleanText("a\u00ad\u200b\u200d\u200f\u2060\u2064\ufeffb 한글"), "ab 한글", "폭 0 글자는 터미널마다 폭을 다르게 세어 테두리가 밀린다");
  const msgs: any[] = [
    { role: "system", content: "", timestamp: 1, sections: { preamble: "p", skills: SKILLS_SECTION([`sk${evil}`]), project_context: FILES_SECTION([[`C:\\a${evil}\\AGENTS.md`, "x"]]) }, toolsAdded: [{ ...tool(`tl${evil}`) }] },
    { role: "user", content: "q", timestamp: 2 },
    { role: "assistant", content: [{ type: "toolCall", id: "c1", name: `rd${evil}`, arguments: { path: `src/${evil}.ts` } }], timestamp: 3 },
    { role: "toolResult", toolCallId: "c1", toolName: `rd${evil}`, content: [{ type: "text", text: "body" }], isError: false, timestamp: 4 },
    { role: "custom", customType: `oxy-${evil}`, content: "x", display: false, timestamp: 5 },
    { role: "custom", customType: `zz${evil}`, content: "x", display: true, timestamp: 6 },
  ];
  const b = M.buildBreakdown(M.measureRequest(msgs, {}), { tokens: 5000, contextWindow: 131_072 }, windowInput);
  for (const id of b.categories.map((c: any) => c.id)) {
    let s: any = V.initialViewState(id);
    for (const screen of ["main", "detail"]) {
      s = screen === "main" ? s : V.nextViewState(s, "enter", b, 10).state;
      const raw = V.renderContextView({ m: vm, g: vg, width: 60, height: 30, breakdown: b, modelId: `m${evil}`, state: s, st: tagStyle() }).join("\n");
      assert.deepEqual((raw.match(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g) ?? []).filter((c) => c !== "\n" && c !== "\x1b"), [], `${id}/${screen}`);
      assert.ok(!raw.includes("\x1b]52"), `${id}/${screen}: OSC 52`);
      assert.ok(!raw.includes("\x1b[2J"), `${id}/${screen}: 화면 지우기`);
      assert.ok(!raw.includes("\x07"), `${id}/${screen}: BEL`);
    }
  }
});

test("컨텍스트 항목 [BEHAVIOR]: 도구 호출의 대상은 알려진 키에서만 (임의의 글 인자는 보이지 않는다)", async () => {
  const M = await ctxMod();
  const one = (args: any) => M.measureRequest([
    { role: "assistant", content: [{ type: "toolCall", id: "c", name: "t", arguments: args }], timestamp: 1 },
    { role: "toolResult", toolCallId: "c", toolName: "t", content: [{ type: "text", text: "r" }], isError: false, timestamp: 2 },
  ], {}).categories.results.entries[0].target;
  assert.equal(one({ path: "a/b.ts", other: "x" }), "a/b.ts");
  assert.equal(one({ secretToken: "hunter2-not-a-target" }), undefined, "모르는 키의 글은 대상이 아니다");
  assert.equal(one({}), undefined);
});

test("컨텍스트 뷰 기호 [CONTRACT]: 화면 기호는 glyphs.ts 한 곳에서, ascii 모드는 1칸 ASCII 만", async () => {
  const V = await viewMod();
  const b = await viewBreakdown();
  const fits = (s: string) => /^[\x20-\x7e]*$/.test(s);
  for (const state of [V.initialViewState("tools"), V.nextViewState(V.initialViewState("tools"), "enter", b, 10).state]) {
    const lines = plainLines(V.renderContextView({ m: vm, g: vgA, width: 60, height: 30, breakdown: b, modelId: "m", state, st: tagStyle() }));
    assert.ok(lines.every((l) => vw(l) === 60), "ascii: 폭");
    const bad = lines.filter((l) => !fits(l));
    assert.deepEqual(bad, [], "ascii 모드에 ASCII 가 아닌 글자가 남았다");
  }
  const long = await ctxMod().then((M) => M.buildBreakdown(M.measureRequest([
    { role: "assistant", content: [{ type: "toolCall", id: "c", name: "read", arguments: { path: "src/deep/".repeat(12) + "a.ts" } }], timestamp: 1 },
    { role: "toolResult", toolCallId: "c", toolName: "read", content: [{ type: "text", text: "r" }], isError: false, timestamp: 2 },
  ], {}), { tokens: 5000, contextWindow: 131_072 }, windowInput));
  const cut = plainLines(V.renderContextView({ m: vm, g: vgA, width: 60, height: 30, breakdown: long, modelId: "m", state: V.nextViewState(V.initialViewState("results"), "enter", long, 10).state, st: tagStyle() }));
  assert.ok(cut.some((l) => l.includes("src/deep/")) && cut.every(fits), "ascii: 줄인 경로도 ASCII 로");
  const uni = plainLines(V.renderContextView({ m: vm, g: vgU, width: 60, height: 30, breakdown: b, modelId: "m", state: V.initialViewState("tools"), st: tagStyle() })).join("\n");
  for (const ch of ["▸", "■", "▲", "▼", "◆"]) assert.ok(uni.includes(ch), ch);
  for (const k of ["meter", "meterAlt", "pointer", "square", "up", "down", "prompt", "more"]) {
    assert.equal(typeof (vgU as any)[k], "string", `unicode.${k}`);
    assert.equal(vw((vgA as any)[k]) >= 1, true, `ascii.${k}`);
    assert.match((vgA as any)[k], /^[\x20-\x7e]+$/, `ascii.${k}`);
  }
  const src = (await import("node:fs")).readFileSync(new URL("../agent/extensions/oxygen-pi-tui/context-view.ts", import.meta.url), "utf8");
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.equal(code.match(/[█▀▲▼▸■›…◆]/g), null, "context-view.ts 의 코드에 기호 글자가 직접 있다");
});

test("컨텍스트 뷰 색 기준 [BEHAVIOR]: 자동 압축 지점 − 5%p 가 0 이하면 85% 기준으로 (빨강이 0% 부터 켜지지 않는다)", async () => {
  const E = await edMod();
  assert.equal(E.usageLevelAt(10, 3), "normal");
  assert.equal(E.usageLevelAt(10, 5), "normal");
  assert.equal(E.usageLevelAt(86, 5), "error");
  assert.equal(E.usageLevelAt(10, 5.1), "error", "0.1%p 보다 크면 그 기준: 경계 바로 위");
});

test("컨텍스트 뷰 수명 [BEHAVIOR]: Esc · Ctrl+C · Ctrl+D · 입력창 떼기 · 다시 고르기가 모두 뷰를 닫고 초점을 남기지 않는다", async () => {
  const { ContextUi } = await import("../agent/extensions/oxygen-pi-tui/context-ui.ts");
  const { ContextTracker } = await import("../agent/extensions/oxygen-pi-tui/context-tracker.ts");
  const fake = () => {
    const rec = { factory: 0, done: 0, comp: null as any, hidden: 0, renders: 0 };
    const pi: any = { getSettings: () => ({}), getAllTools: () => [] };
    const ui = new ContextUi(pi, new ContextTracker(), vgU, { matches: (d: string, k: string) => d === k, measure: vm });
    const theme: any = { fg: (_t: string, s: string) => s, bg: (_t: string, s: string) => s, bold: (s: string) => s, appearance: "dark", getColorMode: () => "truecolor" };
    const tui: any = { terminal: { rows: 25, columns: 80 }, requestRender: () => { rec.renders++; } };
    const ctx: any = {
      mode: "tui", model: { id: "m" }, getContextUsage: () => ({ tokens: 1000, contextWindow: 100_000, percent: 1 }),
      ui: { custom: (factory: any, o: any) => { rec.factory++; rec.comp = factory(tui, theme, {}, () => { rec.done++; }); o.onHandle({ hide() { rec.hidden++; } }); return new Promise(() => {}); } },
    };
    ui.bind(ctx);
    return { rec, ui, ctx, tui };
  };
  for (const key of ["escape", "ctrl+c", "ctrl+d"]) {
    const { rec, ui } = fake();
    ui.toggle();
    assert.equal(rec.factory, 1);
    assert.equal(ui.isOpen(), true);
    rec.comp.handleInput(key);
    assert.equal(rec.done, 1, `${key}: done 호출`);
    assert.equal(ui.isOpen(), false, `${key}: 닫힘`);
    rec.comp.handleInput("escape");   // 닫힌 뒤의 키는 아무 일도 하지 않는다
    assert.equal(rec.done, 1);
  }
  const a = fake();
  a.ui.toggle();
  a.rec.comp.handleInput("down"); a.rec.comp.handleInput("enter");
  assert.equal(a.rec.done, 0, "↓ · Enter 는 자세히로 들어갈 뿐 닫지 않는다");
  a.rec.comp.handleInput("escape");
  assert.equal(a.rec.done, 0, "자세히에서 Esc 는 한 단계 뒤로");
  a.rec.comp.handleInput("escape");
  assert.equal(a.rec.done, 1);
  const b = fake();
  b.ui.toggle();
  b.ui.bind(null);
  assert.equal(b.rec.done, 1, "입력창을 떼면 done");
  assert.equal(b.ui.isOpen(), false);
  const c = fake();
  c.ui.toggle(); c.ui.toggle();
  assert.equal(c.rec.done, 1, "다시 고르면 닫힌다");
  const d = fake();
  d.ui.toggle();
  d.ui.close();
  d.ui.close();
  assert.equal(d.rec.done, 1, "두 번 닫아도 done 은 한 번");
  // 세션이 바뀌어 새 ctx 를 붙이면 앞 뷰는 닫힌 채
  const e = fake();
  e.ui.toggle();
  e.ui.bind(null);
  e.ui.bind(e.ctx);
  assert.equal(e.ui.isOpen(), false);
});

test("컨텍스트 뷰 클릭 [BEHAVIOR]: `ctx …` 범위 안은 토글, 한 칸 밖 · 다른 행은 토글하지 않고 열려 있으면 닫는다", async () => {
  const { handleCtxClick } = await import("../agent/extensions/oxygen-pi-tui/context-ui.ts");
  const mk = (open: boolean) => { const calls = { toggle: 0, close: 0 }; return { calls, ui: { isOpen: () => open, toggle: () => { calls.toggle++; }, close: () => { calls.close++; } } }; };
  const span = { start: 42, end: 58 };
  const ev = (x: number, y: number, extra: any = {}) => ({ type: "click", button: "left", x, y, ...extra });
  const hit = (x: number, y: number, open = false, e: any = {}) => { const m = mk(open); const r = handleCtxClick(m.ui, ev(x, y, e), 2, span); return { ...m.calls, r }; };
  assert.deepEqual(hit(42, 2), { toggle: 1, close: 0, r: true }, "시작 칸");
  assert.deepEqual(hit(57, 2), { toggle: 1, close: 0, r: true }, "끝 칸");
  assert.deepEqual(hit(41, 2), { toggle: 0, close: 0, r: false }, "한 칸 앞");
  assert.deepEqual(hit(58, 2), { toggle: 0, close: 0, r: false }, "한 칸 뒤 (꼬리)");
  assert.deepEqual(hit(50, 1), { toggle: 0, close: 0, r: false }, "다른 행");
  assert.deepEqual(hit(41, 2, true), { toggle: 0, close: 1, r: false }, "열려 있을 때 밖을 누르면 닫는다");
  assert.deepEqual(hit(50, 0, true), { toggle: 0, close: 1, r: false });
  assert.deepEqual(hit(50, 2, true), { toggle: 1, close: 0, r: true }, "열려 있을 때 범위 안은 토글(닫기)");
  assert.deepEqual(hit(50, 2, false, { button: "right" }), { toggle: 0, close: 0, r: false }, "오른쪽 버튼은 무시");
  assert.deepEqual(hit(50, 2, false, { type: "press" }), { toggle: 0, close: 0, r: false });
  const none = mk(false);
  assert.equal(handleCtxClick(none.ui, ev(50, 2), 2, null), false, "범위를 모르면(첫 그리기 전) 아무것도 하지 않는다");
  assert.equal(handleCtxClick(none.ui, ev(50, 2), -1, span), false, "아랫줄을 못 찾았으면 토글하지 않는다");
});

test("컨텍스트 뷰 명령 [BEHAVIOR]: Oxygen 화면이 꺼져 있으면 한국어 안내, TUI 가 아니면 조용히", async () => {
  const { ContextUi, runContextCommand } = await import("../agent/extensions/oxygen-pi-tui/context-ui.ts");
  const { ContextTracker } = await import("../agent/extensions/oxygen-pi-tui/context-tracker.ts");
  const ui = new ContextUi({ getSettings: () => ({}), getAllTools: () => [] } as any, new ContextTracker(), vgU, { matches: () => false, measure: vm });
  const notes: Array<[string, string]> = [];
  const tuiCtx: any = { mode: "tui", ui: { notify: (m: string, k: string) => notes.push([m, k]), custom: () => { throw new Error("열리면 안 된다"); } } };
  runContextCommand(ui, tuiCtx);
  assert.equal(notes.length, 1);
  assert.match(notes[0][0], /Oxygen 화면/);
  assert.match(notes[0][0], /\/oxygen-pi-tui on/);
  assert.ok(/[가-힣]/.test(notes[0][0]));
  const pr: any = { mode: "print", ui: { notify: () => { throw new Error("알리면 안 된다"); } } };
  runContextCommand(ui, pr);
});

test("하단 바 키 [BEHAVIOR]: 컨텍스트 뷰가 열려 있으면 바는 초점을 놓고 키를 그대로 넘긴다 (Esc · Enter · ←→ 를 삼키지 않는다)", async () => {
  const { barKeyStep, barItems } = await import("../agent/extensions/oxy-monitor/bar.ts");
  for (const key of ["left", "right", "enter", "up", "escape", "other"] as const) {
    assert.deepEqual(barKeyStep(2, 3, key, true), { focus: -1, consume: false, activate: false }, `${key}: 뷰가 열려 있다`);
  }
  assert.deepEqual(barKeyStep(0, 3, "right", false), { focus: 1, consume: true, activate: false });
  assert.deepEqual(barKeyStep(2, 3, "right", false), { focus: 0, consume: true, activate: false }, "끝에서 처음으로 돈다");
  assert.deepEqual(barKeyStep(0, 3, "left", false), { focus: 2, consume: true, activate: false });
  assert.deepEqual(barKeyStep(1, 3, "enter", false), { focus: 1, consume: true, activate: true });
  assert.deepEqual(barKeyStep(1, 3, "up", false), { focus: -1, consume: true, activate: false });
  assert.deepEqual(barKeyStep(1, 3, "escape", false), { focus: -1, consume: true, activate: false });
  assert.deepEqual(barKeyStep(1, 3, "other", false), { focus: -1, consume: false, activate: false }, "글자 키는 입력창으로");
  // 바의 Enter 가 ctx 항목에서 ctx 표면의 토글이 된다
  const items = barItems({ active: 1, recent: 0 }, { hasContent: true, done: 1, total: 2, node: "n1" }, new Set(), { available: true, open: false });
  const step = barKeyStep(2, items.length, "enter", false);
  assert.equal(step.activate, true);
  assert.equal(items[step.focus].kind, "ctx");
});

test("컨텍스트 추적 [BEHAVIOR]: 이어 받은 세션(메시지가 있는 session_start)은 요청 전이 아니라 서버 총합 기준으로 보인다", async () => {
  const T = await import("../agent/extensions/oxygen-pi-tui/context-tracker.ts");
  const M = await ctxMod();
  const t = new T.ContextTracker();
  const messages = requestMessages().filter((m: any) => m.role !== "system");
  const start = M.measureStart({ customPrompt: "p", contextFiles: [{ path: "/a/AGENTS.md", content: "x" }] } as any, [tool("read"), tool("bash")]);
  t.seed(messages, start);
  const usage = { tokens: 52_437, contextWindow: 131_072 };
  const b = T.currentBreakdown({ tracker: t, usage, model: undefined, settings: { compaction: { enabled: true, reserveTokens: 49_152 } }, workRecord: false });
  assert.equal(b.state, "known", "이어 받은 세션 + 서버 총합 = 아는 상태");
  assert.equal(b.categories.reduce((s: number, k: any) => s + k.tokens, 0), 52_437);
  assert.equal(b.categories.find((k: any) => k.id === "tools")!.count, 2, "도구는 시작 옵션에서");
  assert.ok(b.categories.find((k: any) => k.id === "messages")!.count >= 2, "대화는 세션 메시지에서");
  const noUsage = T.currentBreakdown({ tracker: t, usage: { tokens: null, contextWindow: 131_072 }, model: undefined, settings: {}, workRecord: false });
  assert.equal(noUsage.state, "unknown-total", "pi 는 압축 직후에만 총합을 null 로 준다: 대화가 있으니 요청 전이 아니다");
  // 세션에 저장된 시스템 메시지(절 · 도구)가 있으면 그것이 우선이고, 시작 옵션이 비어 있다고 0 으로 덮지 않는다
  const withSystem = new T.ContextTracker();
  withSystem.seed(requestMessages(), M.measureStart(undefined, []));
  assert.equal(withSystem.latest()!.categories.tools.count, 2, "저장된 시스템 메시지의 도구");
  assert.equal(withSystem.latest()!.categories.skills.count, 3);
  assert.ok(withSystem.latest()!.categories.files.tokens > 0);
  // 세션 시작 때는 시스템 프롬프트 옵션이 아직 없다: 뷰를 열 때의 시작 옵션으로 처음부터 실리는 것만 다시 채운다
  const early = new T.ContextTracker();
  early.seed(messages, M.measureStart(undefined, []));
  assert.equal(early.latest()!.categories.tools.count, 0);
  early.refreshStart(start);
  assert.equal(early.latest()!.categories.tools.count, 2, "열 때의 도구 정의");
  assert.equal(early.latest()!.source, "resume");
  assert.ok(early.latest()!.categories.messages.count >= 2, "대화는 그대로");
  const live = new T.ContextTracker();
  live.onRequest(requestMessages(), {});
  const before = live.latest();
  live.refreshStart(M.measureStart(undefined, []));
  assert.equal(live.latest(), before, "실제 요청으로 센 값은 건드리지 않는다");
  const fresh = new T.ContextTracker();
  fresh.seed([], start);
  assert.equal(fresh.latest(), null, "메시지가 없으면 심지 않는다 (새 세션)");
  t.onRequest(requestMessages(), {});
  assert.equal(t.latest()!.source, "request", "다음 요청이 새로 센 값으로 바꾼다");
});

test("컨텍스트 뷰 한 번 읽기 [BEHAVIOR]: 아랫줄 색 기준은 이미 아는 창 크기를 받아 사용량을 다시 읽지 않는다", async () => {
  const { ContextUi } = await import("../agent/extensions/oxygen-pi-tui/context-ui.ts");
  const { ContextTracker } = await import("../agent/extensions/oxygen-pi-tui/context-tracker.ts");
  let reads = 0;
  const ui = new ContextUi({ getSettings: () => ({ compaction: { enabled: true, reserveTokens: 49_152 } }), getAllTools: () => [] } as any, new ContextTracker(), vgU, { matches: () => false, measure: vm });
  const ctx: any = { model: { provider: "p", id: "m" }, getContextUsage: () => { reads++; return { tokens: 1, contextWindow: 131_072, percent: 0 }; } };
  assert.equal(ui.level(ctx, 58, 131_072), "error");
  assert.equal(ui.level(ctx, 55, 131_072), "warning");
  assert.equal(reads, 0);
});
