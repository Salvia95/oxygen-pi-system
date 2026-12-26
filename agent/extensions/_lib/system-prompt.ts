// SYSTEM.md 를 쓰는 시스템 프롬프트의 순수 로직 (docs/system-prompt-spec.md §3). pi 를 불러오지 않으므로 단위 시험이 바로 쓴다.
// 쓰는 곳: oxy-system-prompt.ts (실행할 때의 사실 섹션 · skill 거르기), oxy-jobs/subagent.ts (역할 프롬프트 조립)
// `_lib/` 에는 index.ts 가 없으므로 pi 가 extension 으로 로드하지 않는다.
import { existsSync } from "node:fs";
import { join } from "node:path";

/** 역할의 skills 목록을 자식 pi 에 넘기는 환경변수 (oxy-jobs 가 설정하고 oxy-system-prompt 가 읽는다). 목록이 없는 역할 · 본 대화에는 두지 않는다 */
export const SKILLS_ENV = "OXY_SUBAGENT_SKILLS";

/** `a, b` → ["a", "b"] */
export const splitList = (s: string | undefined): string[] => (s ?? "").split(",").map((x) => x.trim()).filter(Boolean);

/** SYSTEM.md 의 `<이름>…</이름>` 한 절 (태그 포함). 없으면 undefined */
export function sectionOf(system: string, name: string): string | undefined {
  return system.match(new RegExp(`<${name}>[\\s\\S]*?</${name}>`))?.[0];
}

/**
 * subagent 가 SYSTEM.md 에서 가져오는 절과 그 조건 (§3 표). 조건: 역할의 도구 가운데 하나라도 있으면 붙는다 (빈 목록 = 늘).
 * 여기 없는 절(work_model · tasks · jobs · approval · precedence · communication)은 본 대화의 것이다.
 */
export const ROLE_SECTIONS: ReadonlyArray<readonly [name: string, needs: readonly string[]]> = [
  ["tool_use", ["read"]],
  ["shell", ["bash"]],
  ["editing", ["edit", "write"]],
  ["working_rules", []],
];

/** 절의 글이 이름을 부르는 도구 (승인된 글은 쪼개지 않으므로, 역할에 없는 도구가 있으면 띄울 때 로그로만 알린다) */
export const SECTION_TOOLS: Readonly<Record<string, readonly string[]>> = {
  tool_use: ["read", "grep", "bash"],
  shell: ["bash"],
  editing: ["edit", "write", "read"],
  working_rules: [],
};

export interface Composed {
  text: string;
  /** 사용자가 고친 SYSTEM.md 에 없어 건너뛴 절 */
  skipped: string[];
  /** 붙은 절이 이름을 부르는데 이 역할에는 없는 도구 */
  mismatched: Array<{ section: string; tool: string }>;
}

/**
 * 역할 본문 + 그 역할의 도구에 딸린 절. `tools:` 줄이 없는 역할은 pi 의 기본 도구를 받으므로 네 절을 모두 붙인다 (도구를 알 수 없어 불일치도 따지지 않는다).
 */
export function composeRolePrompt(body: string, tools: string[], system: string): Composed {
  const parts: string[] = [];
  const skipped: string[] = [];
  const mismatched: Composed["mismatched"] = [];
  for (const [name, needs] of ROLE_SECTIONS) {
    if (tools.length && needs.length && !needs.some((t) => tools.includes(t))) continue;
    const s = sectionOf(system, name);
    if (!s) { skipped.push(name); continue; }
    parts.push(s);
    if (tools.length) for (const tool of SECTION_TOOLS[name] ?? []) if (!tools.includes(tool)) mismatched.push({ section: name, tool });
  }
  return { text: [body.trim(), ...parts].filter(Boolean).join("\n\n") + "\n", skipped, mismatched };
}

/** 이 확장 · oxy-jobs 가 등록하는 도구의 한 줄 설명 (pi 가 줄 안내가 없다) */
const OWN_TOOLS: Record<string, string> = {
  bash: "Run a Git Bash command (build, git, and the programs in <cli_programs>)",
  flow_plan: "Write and update Tasks",
  flow_note: "Record a decision, the next step or a blocker of the current Task",
  flow_show: "Show recorded Tasks and past decisions",
  background: "Start, list, read or stop a Job that runs a shell command",
  subagent: "Start a Job that hands work to a helper agent",
};

export interface ToolInfo { selectedTools: string[]; hiddenTools?: string[]; toolSnippets?: Record<string, string> }

/** `<tools>`: 켜져 있고 숨기지 않은 도구마다 한 줄. MCP · 모르는 도구는 pi 의 안내문을 쓴다. graphin 안내는 그 도구가 있을 때만 */
export function toolsSection(o: ToolInfo): string {
  const hidden = new Set(o.hiddenTools ?? []);
  const names = o.selectedTools.filter((n) => !hidden.has(n));
  const lines = names.map((n) => {
    const text = OWN_TOOLS[n] ?? o.toolSnippets?.[n];
    return text ? `- ${n}: ${text}` : `- ${n}`;
  });
  if (names.some((n) => n.startsWith("mcp__graphin__"))) lines.push("Use the mcp__graphin__ tools to navigate code.");
  return lines.join("\n");
}

/** 띄울 때 작업 로그에 남길 줄: 건너뛴 절, 역할에 없는 도구를 말하는 절 (붙인 글은 그대로) */
export function composeLogLines(agent: string, tools: string[], c: Composed): string[] {
  return [
    ...c.mismatched.map((m) => `[oxy-jobs] SYSTEM.md 의 <${m.section}> 절이 ${m.tool} 도구를 말하지만 이 역할에는 없음 (agent=${agent}, tools=${tools.join(",")})`),
    ...c.skipped.map((name) => `[oxy-jobs] SYSTEM.md 에 <${name}> 절이 없어 건너뜀 (agent=${agent})`),
  ];
}

export interface Cli { name: string; use: string; file: string; skill?: string; vcrt?: string[] }
/** 번들 프로그램 (vcrt: scripts/vcrt.sh 의 vcrt_needs 와 같아야 한다 — 단위 시험이 맞춘다): 설치 확인 파일(하네스 폴더 기준) · 쓰임새 · 짝 skill (installer/components.mjs 의 CATALOG 와 같은 이름) */
export const CLI: Cli[] = [
  { name: "rg", use: "search file contents", file: "bin/rg.exe", skill: "find-code" },
  { name: "fd", use: "find files by name, type or date", file: "bin/fd.exe", skill: "find-code" },
  { name: "jq", use: "query and reshape JSON", file: "bin/jq.exe", skill: "json-querying" },
  { name: "just", use: "run the project's tasks", file: "bin/just.exe", skill: "project-task-running" },
  { name: "ast-grep", use: "find and rewrite code by syntax", file: "bin/ast-grep.exe", skill: "structural-code-search", vcrt: ["VCRUNTIME140.dll"] },
  { name: "hurl", use: "HTTP requests and API checks", file: "bin/hurl.exe", skill: "http-api-testing", vcrt: ["VCRUNTIME140.dll"] },
  { name: "usql", use: "query databases and .db files", file: "bin/usql.exe", skill: "sql-querying" },
  { name: "sql", use: "Oracle SQLcl", file: "runtime/sqlcl/bin/sql", skill: "oracle-db-querying" },
  { name: "psmux", use: "drive interactive programs", file: "bin/psmux.exe", skill: "terminal-session-control" },
  { name: "glab", use: "GitLab", file: "bin/glab.exe", skill: "gitlab-workflow" },
  { name: "gh", use: "GitHub", file: "bin/gh.exe", skill: "github-workflow" },
  { name: "agent-browser", use: "operate web pages", file: "bin/agent-browser.exe", skill: "web-page-automation" },
  { name: "obscura", use: "read web pages", file: "bin/obscura.exe", skill: "web-page-reading", vcrt: ["VCRUNTIME140.dll", "VCRUNTIME140_1.dll"] },
];
/** 어느 역할이든 skill 과 상관없이 늘 적는 프로그램 (SYSTEM.md 의 `<tool_use>` 가 이름을 직접 쓴다) */
const BASE_CLI = new Set(["rg", "fd", "jq"]);

export interface CliEnv {
  /** 하네스 폴더 기준 상대 경로가 있는가 (파일 확인뿐: 프로그램을 띄우지 않는다) */
  has: (rel: string) => boolean;
  /** VC++ 런타임 DLL 이 번들 bin · 시스템 폴더에 있는가 */
  hasDll: (name: string) => boolean;
}

/** scripts/vcrt.sh 의 vcrt_missing 과 같은 폴더를 본다 */
export function cliEnvFor(home: string | undefined, systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:/Windows"): CliEnv {
  const root = (home ?? "").replace(/^\/([a-zA-Z])\//, "$1:/");
  return {
    has: (rel) => Boolean(root) && existsSync(join(root, rel)),
    hasDll: (name) => [join(root, "bin"), join(systemRoot, "System32"), join(systemRoot, "Sysnative")].some((d) => existsSync(join(d, name))),
  };
}

/**
 * `<cli_programs>`: 설치된 프로그램만. skill 이름은 그 skill 이 켜져 있을 때만 붙인다.
 * `keep` (역할의 skills 목록)이 있으면 rg · fd · jq 와 목록의 skill 에 딸린 프로그램만 적는다.
 * 필요한 VC++ 런타임 DLL 이 없으면 뺀다 (ast-grep · hurl · obscura, D7).
 */
export function cliSection(env: CliEnv, enabledSkills: Iterable<string>, keep?: ReadonlySet<string>): string {
  const have = new Set(enabledSkills);
  return CLI
    .filter((c) => env.has(c.file) && (c.vcrt ?? []).every(env.hasDll))
    .filter((c) => !keep || BASE_CLI.has(c.name) || !c.skill || keep.has(c.skill))
    .map((c) => `- ${c.name}: ${c.use}${c.skill && have.has(c.skill) ? ` (skill: ${c.skill})` : ""}`)
    .join("\n");
}

/** 역할의 skills 목록에 있는 것만 남긴다 (목록이 없으면 그대로) */
export function filterSkills<T extends { name: string }>(skills: T[], keep: ReadonlySet<string> | undefined): T[] {
  return keep ? skills.filter((s) => keep.has(s.name)) : skills;
}

/** 이 요청에 Oxygen 의 SYSTEM.md 방식이 켜졌는가: 사용자 지정 프롬프트가 쓰이고 있고 `<agentDir>/SYSTEM.md` 가 있다 (파일 확인 하나) */
export function systemMdActive(customPrompt: unknown, agentDir: string): boolean {
  return Boolean(customPrompt) && existsSync(join(agentDir, "SYSTEM.md"));
}

export interface FactsEnv {
  subagent: boolean;
  /**
   * 지금 켜진 도구 (pi.getActiveTools). before_agent_start 가 받는 o.selectedTools 는 pi 의 MCP 확장이 서버를 기다려 도구를 켜기 전의 목록이라
   * 요청에 실리는 도구와 어긋난다 (E2E 로 확인). 그래서 tools 섹션은 값이 아니라 getter 다: pi 가 섹션을 글로 만드는 때(모든 처리 함수가 끝난 뒤,
   * 켜진 도구가 정해진 뒤)에 이 함수로 만든다. 없으면 o.selectedTools 를 쓴다.
   */
  activeTools?: () => string[] | undefined;
  /** subagent 일 때만 읽는 역할의 skills 목록 (OXY_SUBAGENT_SKILLS 의 값) */
  skillsEnv?: string;
  cli: CliEnv;
  /** docs 섹션 글 (본 대화만 쓴다) */
  docs?: string;
}

/** pi 의 systemPromptOptions 에 실행할 때의 사실을 넣는다 (skill 거르기 + 섹션 tools · cli_programs · docs) */
export function applyFacts(o: any, env: FactsEnv): void {
  const list = env.subagent ? splitList(env.skillsEnv) : [];
  const keep = list.length ? new Set(list) : undefined;
  o.skills = filterSkills(o.skills ?? [], keep);
  const sections = (o.sections ??= {});
  let last = toolsSection(o);
  const live = () => {
    try {
      const active = env.activeTools?.();
      last = toolsSection({ selectedTools: active?.length ? active : o.selectedTools, hiddenTools: o.hiddenTools, toolSnippets: o.toolSnippets });
    } catch { /* 세션이 바뀌어 pi 객체가 낡았으면 마지막 글을 쓴다 */ }
    return last;
  };
  Object.defineProperty(sections, "tools", { get: live, enumerable: true, configurable: true });
  sections.cli_programs = cliSection(env.cli, (o.skills as Array<{ name: string }>).map((s) => s.name), keep);
  if (!env.subagent && env.docs) sections.docs = env.docs;
}
