/**
 * oxy-bash-guard: pi 에는 권한 시스템이 없으므로 bash 명령을 실행 전에 검사한다.
 *
 * - 체인 명령(; && || | 줄바꿈 $(..))을 세그먼트로 나눠 각각 검사한다.
 * - deny: 무조건 차단 (시스템 파괴, 폐쇄망에서 불가능한 패키지 설치. OXY_NETWORK=open 이면 패키지 설치는 deny 가 아니라 ask)
 * - ask : TUI 에서는 사용자 확인, 확인 UI 가 없는 모드(-p, json)에서는 차단
 * - 끄기: OXY_BASH_GUARD=off
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { blocked, enabled } from "./_lib/common.ts";

type Level = "deny" | "ask";
interface Rule {
  id: string;
  level: Level;
  /** 세그먼트(앞의 env 할당, sudo 등 제거 후)에 적용 */
  test: RegExp;
  title: string;
  /** 모델에게 줄 대안 안내 (영문, 짧게) */
  hint: string;
}

const RULES: Rule[] = [
  // ---- deny ----
  {
    id: "rm-root",
    level: "deny",
    test: /^rm(?=.*\s(?:-[a-z]*r|--recursive))(?=.*\s(?:-[a-z]*f|--force)).*\s(?:\/|\/\*|~\/?|~\/\*|\$HOME\/?|\/[a-z]\/?|[a-z]:[\\/]?|\.\.?\/?|\*)\s*$/i,
    title: "루트/홈/드라이브/현재 디렉터리 전체 삭제",
    hint: "Recursive force-delete of a root, home, drive or whole working directory is never allowed. Delete specific paths only.",
  },
  {
    id: "disk",
    level: "deny",
    test: /^(?:(?:mkfs\S*|format(?:\.com)?|diskpart|fdisk|Format-Volume|Clear-Disk)\b|dd\s.*\bof=)/i,
    title: "디스크 포맷/덮어쓰기",
    hint: "Disk formatting or raw disk writes are never allowed.",
  },
  {
    id: "power",
    level: "deny",
    test: /^(?:shutdown|reboot|halt|poweroff|Stop-Computer|Restart-Computer)\b/i,
    title: "시스템 종료/재시작",
    hint: "Shutting down or rebooting the machine is never allowed.",
  },
  {
    id: "offline-install",
    level: "deny",
    test: /^(?:(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|ci|update|upgrade|up)\b|(?:pip3?|python[0-9.]*\s+-m\s+pip)\s+install\b|uv\s+(?:add|sync|pip\s+install)\b|poetry\s+(?:add|install|update)\b|cargo\s+(?:install|add|update)\b|go\s+(?:get|install|mod\s+download)\b|choco\s+install\b|winget\s+install\b|scoop\s+install\b)/i,
    title: "패키지 설치 (폐쇄망)",
    hint: "This machine has NO internet access, so package installation cannot work. Do not retry. Tell the user exactly which dependency is missing.",
  },
  // ---- ask ----
  {
    id: "rm-recursive",
    level: "ask",
    test: /^(?:rm\s+(?:.*\s)?(?:-[a-z]*r[a-z]*|--recursive)\b|rmdir\s+\/s\b|rd\s+\/s\b|del\s+(?:.*\s)?\/s\b|Remove-Item\b.*-Recurse)/i,
    title: "재귀 삭제",
    hint: "The user did not approve this recursive delete. Do not retry; ask the user.",
  },
  {
    id: "git-history",
    level: "ask",
    test: /^git\s+(?:push\b(?!.*\s(?:--help|-h|--dry-run|-n)(?:\s|$))|reset\s+--hard\b|clean\s+-[a-z]*f|checkout\s+(?:--\s+)?\.\s*$|restore\s+(?:--\S+\s+)*\.\s*$|branch\s+-D\b|rebase\b|filter-branch\b|stash\s+(?:drop|clear)\b|tag\s+-d\b)/i,
    title: "git 원격 반영 / 작업 내용 폐기",
    hint: "The user did not approve this git operation. Do not retry; ask the user.",
  },
  {
    id: "glab-write",
    level: "ask",
    test: /^glab\s+(?:mr\s+(?:merge|close|delete|approve|create|update|rebase)|issue\s+(?:create|close|delete|update)|release\s+(?:create|delete)|repo\s+(?:delete|archive|transfer)|variable\s+(?:set|delete|update)|ci\s+(?:run|retry|delete|cancel)|api\s+.*(?:(?:-X|--method)[\s=]*(?:POST|PUT|PATCH|DELETE)|\s(?:-F|--field|-f|--raw-field|--input|--form)(?:[\s=]|$)))/i,
    title: "GitLab 쓰기 작업",
    hint: "The user did not approve this GitLab write operation. Do not retry; ask the user.",
  },
  {
    id: "gh-write",
    level: "ask",
    test: /^gh\s+(?:pr\s+(?:create|merge|close|reopen|edit|review|comment|ready)|issue\s+(?:create|close|reopen|edit|comment|delete|transfer)|release\s+(?:create|delete|edit|upload)|repo\s+(?:create|delete|archive|rename|edit|fork)|run\s+(?:rerun|cancel|delete)|workflow\s+(?:run|enable|disable)|secret\s+(?:set|delete)|variable\s+(?:set|delete)|api\s+.*(?:(?:-X|--method)[\s=]*(?:POST|PUT|PATCH|DELETE)|\s(?:-F|--field|-f|--raw-field|--input)(?:[\s=]|$)))/i,
    title: "GitHub 쓰기 작업",
    hint: "The user did not approve this GitHub write operation. Do not retry; ask the user.",
  },
];

/** 인터넷을 쓸 수 있는 PC: oxy.env 의 OXY_NETWORK=open (모르는 값은 closed. installer/prompt-snapshots.mjs 의 normNetwork 와 같은 규칙) */
const networkOpen = (): boolean => String(process.env.OXY_NETWORK ?? "").trim().toLowerCase() === "open";
const OFFLINE_INSTALL_OPEN: Pick<Rule, "level" | "title" | "hint"> = {
  level: "ask",
  title: "패키지 설치 (인터넷)",
  hint: "The user did not approve this download or package installation yet. Do not retry; tell the user what it would fetch and ask.",
};

/** SQL 변경문 (sql 호출이 있는 명령 전체 + 참조한 @script.sql 내용에 적용) */
const SQL_WRITE = /\b(?:insert\s+into|update\s+\w[\w."$#]*\s+set|delete\s+from|merge\s+into|drop\s+(?:table|view|index|sequence|procedure|function|package|trigger|user|synonym)|truncate\s+table|alter\s+(?:table|index|user|session\s+set\s+current_schema)|create\s+(?:or\s+replace\s+)?(?:table|view|index|sequence|procedure|function|package|trigger|user|synonym)|grant\s|revoke\s|commit\b|execute\s+immediate|exec\s+\w|begin\b[\s\S]*\bend\s*;)/i;

/** 따옴표를 고려해 ; && || | & 줄바꿈 $( ` 로 명령을 세그먼트로 나눈다 (벗겨 낸 모양: 규칙에 맞춰 보는 데 쓴다). */
export function splitSegments(command: string): string[] {
  return splitRaw(command).map(normalizeSegment).filter((s) => s.length > 0);
}

/** 같은 방식으로 나눈 원래 세그먼트 (앞뒤 공백만 뺀다). 사용자에게 보이는 것은 이쪽이다 */
function splitRaw(command: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    const two = command.slice(i, i + 2);
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"') { cur += c + (command[i + 1] ?? ""); i++; continue; }
      cur += c;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; cur += c; continue; }
    if (c === "\\") { cur += c + (command[i + 1] ?? ""); i++; continue; }
    if (two === "&&" || two === "||" || two === "$(") { out.push(cur); cur = ""; i++; continue; }
    if (c === ";" || c === "|" || c === "&" || c === "\n" || c === "`" || c === "(" || c === ")") { out.push(cur); cur = ""; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter((x) => x.length > 0);
}

/** s[i] 에서 시작하는 셸 단어의 끝 위치 (따옴표 · 역슬래시 안의 공백은 단어에 속한다) */
function wordEnd(s: string, i: number): number {
  let quote: string | null = null;
  for (; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === "'" || c === '"') quote = c;
    else if (c === "\\") i++;
    else if (/\s/.test(c)) break;
  }
  return Math.min(i, s.length);
}

interface Word { value: string; start: number; end: number }
function nextWord(s: string, from: number): Word | null {
  let start = from;
  while (start < s.length && /\s/.test(s[start])) start++;
  if (start >= s.length) return null;
  const end = wordEnd(s, start);
  return { value: tokenize(s.slice(start, end))[0] ?? "", start, end };
}

/**
 * from 뒤에 오는 옵션을 건너뛴 나머지 텍스트. take(값) 은 그 단어를 포함해 건너뛸 단어 수이고 0 이면 옵션이 아니라서 멈춘다.
 * 따옴표 · 이스케이프가 든 값도 한 단어로 읽는다 (`-c user.name="A B"`, `-C "a \"b"`)
 */
function skipOptions(s: string, from: number, take: (value: string) => number): string {
  let i = from;
  for (;;) {
    const w = nextWord(s, i);
    if (!w) return "";
    const n = take(w.value);
    if (n === 0) return s.slice(w.start);
    let end = w.end;
    for (let k = 1; k < n; k++) {
      const x = nextWord(s, end);
      if (!x) return "";
      end = x.end;
    }
    i = end;
  }
}

/** git <옵션> <명령>: 값을 받는 옵션(-C -c --git-dir …)과 값 없는 옵션(--no-pager …). 붙여 쓴 값(-Ca, -ck=v, --git-dir=x)도 */
const GIT_VALUE_OPTS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env", "--attr-source"]);
const GIT_FLAG_OPTS = new Set(["-p", "-P", "--paginate", "--no-pager", "--bare", "--no-replace-objects", "--literal-pathspecs", "--glob-pathspecs", "--noglob-pathspecs", "--icase-pathspecs", "--no-optional-locks", "--no-lazy-fetch", "--no-advice", "--exec-path"]);
const takeGit = (v: string): number =>
  GIT_VALUE_OPTS.has(v) ? 2 : /^-[Cc]./.test(v) || /^--(?:git-dir|work-tree|namespace|super-prefix|config-env|attr-source|exec-path)=/.test(v) || GIT_FLAG_OPTS.has(v) ? 1 : 0;
/** gh · glab 은 저장소 · 호스트 지정 옵션이 하위 명령 앞에 와도 된다 (gh pr -R x merge, glab -R x mr merge) */
const takeRepo = (v: string): number =>
  /^(?:-R|--repo|--hostname|-g|--group)$/.test(v) ? 2 : /^-R./.test(v) || /^--(?:repo|hostname|group)=/.test(v) ? 1 : 0;
/** npm · pnpm · yarn · bun: 하위 명령(install …) 앞의 전역 옵션 (-g, --prefix a, -C a …) */
const PKG_VALUE_OPTS = new Set(["--prefix", "-C", "--cwd", "--dir", "-w", "--workspace", "-F", "--filter", "--registry", "--userconfig", "--cache", "--loglevel"]);
const takePkg = (v: string): number => (PKG_VALUE_OPTS.has(v) ? 2 : v.startsWith("-") ? 1 : 0);
/** env <옵션> [NAME=값] 명령: 값을 받는 -C -u -S 와 값 없는 옵션 */
const takeEnv = (v: string): number => (/^(?:-C|-u|-S|--chdir|--unset|--split-string)$/.test(v) ? 2 : v.startsWith("-") ? 1 : 0);

/** 명령 이름 바로 뒤의 옵션을 벗겨 규칙이 하위 명령부터 보게 한다 */
function stripGlobals(s: string): string {
  const name = /^[A-Za-z0-9]+(?=\s|$)/.exec(s)?.[0].toLowerCase();
  if (!name) return s;
  if (name === "git") return `git ${skipOptions(s, 3, takeGit)}`;
  if (name === "env") return skipOptions(s, 3, takeEnv);
  if (/^(?:npm|pnpm|yarn|bun)$/.test(name)) return `${name} ${skipOptions(s, name.length, takePkg)}`;
  if (name === "gh" || name === "glab") {
    const rest = skipOptions(s, name.length, takeRepo);
    const sub = /^[a-z][a-z0-9-]*(?=\s|$)/i.exec(rest)?.[0];
    return sub ? `${name} ${sub} ${skipOptions(rest, sub.length, takeRepo)}` : `${name} ${rest}`;
  }
  return s;
}

/** 세그먼트 앞의 `VAR=x`, sudo, command, exec, time, nohup, xargs [-opts], env 와 git · npm 전역 옵션 · gh/glab 저장소 옵션을 제거한다. */
function normalizeSegment(seg: string): string {
  let s = seg.trim().replace(/^[{!]\s*/, "");
  for (;;) {
    const next = stripGlobals(
      s
        .replace(/^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S*)\s+/, "")
        .replace(/^(?:sudo|command|builtin|exec|time|nohup|nice)\s+(?:-\S+\s+)*/, "")
        .replace(/^xargs\s+(?:-\S+\s+)*/, "")
        .replace(/^(?:\S*[\\/])?(rm|git|glab|gh|u?sql|npm|pnpm|yarn|bun|pip3?|dd|psmux|pmux|tmux|env|bash|sh|dash|zsh|ksh)(?:\.exe)?(?=\s|$)/i, "$1"),
    ).trim();
    if (next === s) return s;
    s = next;
  }
}

/** bash -c '명령' · sh -lc "명령" 의 명령 텍스트 (스크립트 파일을 여는 bash x.sh 는 내용을 알 수 없어 건너뛴다) */
export function shellPayloads(segment: string): string[] {
  const t = tokenize(segment);
  if (!/^(?:bash|sh|dash|zsh|ksh)$/i.test(t[0] ?? "")) return [];
  for (let i = 1; i < t.length; i++) {
    const a = t[i];
    if (/^[-+][oO]$/.test(a)) { i++; continue; }
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(a)) return t[i + 1] ? [t[i + 1]] : [];
    if (!a.startsWith("-") && !a.startsWith("+")) return [];
  }
  return [];
}

/** 따옴표를 풀어 인자 목록으로 (작은따옴표는 그대로, 큰따옴표 안의 \" \\ 처리) */
export function tokenize(seg: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let has = false;
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && /["\\$`]/.test(seg[i + 1] ?? "")) cur += seg[++i];
      else cur += c;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; has = true; continue; }
    if (c === "\\") { cur += seg[++i] ?? ""; has = true; continue; }
    if (/\s/.test(c)) { if (cur || has) out.push(cur); cur = ""; has = false; continue; }
    cur += c; has = true;
  }
  if (cur || has) out.push(cur);
  return out;
}

const MUX_RUN = /^(?:new-session|new|split-window|splitw|new-window|neww|respawn-pane|respawnp|respawn-window|respawnw|run-shell|run|pipe-pane|pipep|display-popup|popup)$/;
const MUX_SEND = /^(?:send-keys|send)$/;
/** 값을 받는 옵션 (psmux/tmux 공통) */
const MUX_VALUE_FLAGS = /^-[tscnxyleFN]$/; // -d -h -v -b -P 등은 값 없음
/** send-keys 의 키 이름 (명령 텍스트가 아님) */
const MUX_KEY = /^(?:Enter|C-m|C-j|KPEnter|Escape|Tab|BTab|Space|BSpace|Up|Down|Left|Right|Home|End|PageUp|PageDown|PPage|NPage|IC|DC|F\d{1,2}|[CMS]-.+)$/;

/**
 * psmux/tmux 로 다른 명령을 실행시키는 경우(send-keys 로 타이핑, new-session·split-window 의 시작 명령, run-shell)
 * 그 안의 명령 텍스트를 꺼낸다. bash-guard 를 우회하지 못하도록 같은 규칙으로 다시 검사한다.
 * send-keys -H(16진 바이트)는 내용을 검사할 수 없으므로 null 이 아닌 "" 를 돌려 확인 대상으로 만든다.
 */
export function muxPayloads(segment: string): string[] {
  const t = tokenize(segment);
  if (!/^(?:psmux|pmux|tmux)$/i.test(t[0] ?? "")) return [];
  let i = 1;
  while (i < t.length && t[i].startsWith("-")) i += /^-[LSf]$/.test(t[i]) ? 2 : 1; // 전역 옵션
  const sub = t[i] ?? "";
  if (!MUX_RUN.test(sub) && !MUX_SEND.test(sub)) return [];
  const send = MUX_SEND.test(sub);
  const rest: string[] = [];
  let hex = false;
  for (let j = i + 1; j < t.length; j++) {
    const a = t[j];
    if (a === "--") { rest.push(...t.slice(j + 1)); break; }
    if (send && a === "-H") { hex = true; continue; }
    if (/^-[A-Za-z]+$/.test(a)) { if (MUX_VALUE_FLAGS.test(a) && !(send && a === "-l")) j++; continue; }
    rest.push(a);
  }
  if (hex) return [""];
  const text = (send ? rest.filter((a) => !MUX_KEY.test(a)) : rest).join(send ? "" : " ");
  return text.trim() ? [text] : [];
}

function sqlScriptsText(command: string, cwd: string): string {
  let text = "";
  // SQLcl: @script.sql / @@script.sql,  usql: -f script.sql / --file script.sql / --file=script.sql
  const refs = [
    ...[...command.matchAll(/@{1,2}("?)([^\s"]+\.sql)\1/gi)].map((m) => m[2]),
    ...[...command.matchAll(/(?:^|\s)(?:-f|--file)(?:\s+|=)("?)([^\s"]+)\1/gi)].map((m) => m[2]),
  ];
  for (const f of refs) {
    try { text += "\n" + readFileSync(resolve(cwd, f), "utf8"); } catch { /* 없는 파일은 무시 */ }
  }
  return text;
}

interface Finding { rule: Pick<Rule, "id" | "level" | "title" | "hint">; segment: string }

/** 비밀 저장소 접근 (Tweak TUI 의 DPAPI 저장소, 비밀번호를 넣은 임시 usql 설정 생성) */
const SECRET_ACCESS = /secrets\.(?:json|mjs)|usql-config|mcp-auth\.json/i;

export function inspect(command: string, cwd: string): Finding[] {
  const raws = splitRaw(command);
  const segments = raws.map(normalizeSegment);
  const findings: Finding[] = [];
  if (SECRET_ACCESS.test(command)) {
    findings.push({
      segment: command.length > 200 ? command.slice(0, 200) + " …" : command,
      rule: {
        id: "secret-access", level: "deny", title: "비밀 저장소 접근",
        hint: "Stored credentials are never readable by the agent. Use the configured connections (usql <name>, dbhub MCP tools) instead.",
      },
    });
  }
  for (const [n, segment] of segments.entries()) {
    if (!segment) continue;
    const shown = raws[n];   // 확인 창에는 원래 세그먼트를 보인다 (git -C 폴더 · gh -R 저장소 · -c 덮어쓰기가 보이도록)
    for (const rule of RULES) {
      if (rule.test.test(segment)) {
        findings.push({ rule: rule.id === "offline-install" && networkOpen() ? { ...rule, ...OFFLINE_INSTALL_OPEN } : rule, segment: shown });
        break;
      }
    }
    // bash -c '…' · sh -c '…' 안의 명령도 같은 규칙으로
    for (const payload of shellPayloads(segment)) {
      for (const f of inspect(payload, cwd)) findings.push({ rule: f.rule, segment: `${shown.slice(0, 120)} → ${f.segment}` });
    }
    // psmux/tmux 로 실행시키는 명령도 같은 규칙으로 (send-keys 타이핑 · 세션 시작 명령 · run-shell)
    for (const payload of muxPayloads(segment)) {
      if (!payload) {
        findings.push({ segment: shown, rule: { id: "mux-raw", level: "ask", title: "psmux 로 원시 바이트 전송 (내용 검사 불가)",
          hint: "Raw byte input (send-keys -H) cannot be checked. Send the command as text instead." } });
        continue;
      }
      for (const f of inspect(payload, cwd)) findings.push({ rule: f.rule, segment: `${shown.slice(0, 120)} → ${f.segment}` });
    }
  }
  if (segments.some((s) => /^u?sql(?:\s|$)/i.test(s)) && SQL_WRITE.test(command + sqlScriptsText(command, cwd))) {
    findings.push({
      segment: command.length > 300 ? command.slice(0, 300) + " …" : command,
      rule: {
        id: "sql-write", level: "ask", title: "DB 변경 SQL (DML/DDL/COMMIT/PLSQL)",
        hint: "The user did not approve this database change. Do not retry; show the SQL to the user and ask.",
      },
    });
  }
  return findings;
}

export default function (pi: ExtensionAPI) {
  if (!enabled("BASH_GUARD")) return;
  /** "이 세션에서 항상 허용" 을 고른 규칙 id */
  const sessionAllowed = new Set<string>();
  pi.on("session_start", () => sessionAllowed.clear());

  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash") return undefined;
    const command = String((event.input as { command?: unknown }).command ?? "");
    const findings = inspect(command, ctx.cwd);

    const deny = findings.find((f) => f.rule.level === "deny");
    if (deny) {
      if (ctx.hasUI) ctx.ui.notify(`[oxy-guard] 차단: ${deny.rule.title}\n  ${deny.segment}`, "warning");
      return { block: true, reason: blocked(`guard/${deny.rule.id}`, deny.rule.hint) };
    }

    for (const f of findings) {
      if (sessionAllowed.has(f.rule.id)) continue;
      if (!ctx.hasUI) {
        return { block: true, reason: blocked(`guard/${f.rule.id}`, `${f.rule.hint} (no confirmation UI in this mode)`) };
      }
      const choice = await ctx.ui.select(
        `[oxy-guard] ${f.rule.title}\n\n  ${f.segment}\n\n실행을 허용할까요?`,
        ["허용 (이번만)", "이 세션에서 이 유형은 항상 허용", "거부"],
      );
      if (choice === "이 세션에서 이 유형은 항상 허용") sessionAllowed.add(f.rule.id);
      else if (choice !== "허용 (이번만)") {
        return { block: true, reason: blocked(`guard/${f.rule.id}`, f.rule.hint) };
      }
    }
    return undefined;
  });
}
