/**
 * oxy-bash-override: pi 의 내장 `bash` 도구를 같은 이름으로 다시 등록해 실행 층만 바꾼다 (docs/job-lifecycle-spec.md Q2).
 * 설명 · 프롬프트 · 스키마 · 화면은 pi 의 `createBashToolDefinition` 그대로이고, 명령(`event.input`)은 건드리지 않는다.
 * 시간 제한이 지나거나 중단돼 pi 가 트리를 끝낼 때 Git Bash 의 손자 프로세스가 남지 않게 한다 (_lib/fgbash.ts).
 * 시간 제한 값은 oxy-bash-timeout.ts.
 * 참고: 사용자가 `!` 로 직접 실행하는 명령(user_bash)은 도구가 아니라 이 경로를 지나지 않는다.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { groupKillOps } from "./_lib/fgbash.ts";
import { killMsysGroup } from "./oxy-jobs/manager.ts";

const GIT_BASH = "C:/Program Files/Git/bin/bash.exe";

/** pi 가 설정의 셸 경로에 하는 정리 (settings-manager.js getShellPath): Git Bash · WSL 식 드라이브 경로 `/c/...` 는 `C:\...`, 앞의 `~` 는 홈. pi 가 이 함수를 내놓지 않아 같은 규칙을 따른다 */
export function normalizeShellPath(p: string | undefined, platform: string = process.platform): string | undefined {
  if (!p) return p;
  let out = p;
  if (platform === "win32" && out.startsWith("/") && !out.startsWith("//") && !out.includes("\\")) {
    const m = out.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
    if (m) out = `${m[1].toUpperCase()}:\\${(m[2] ?? "").replaceAll("/", "\\")}`;
  }
  if (out === "~") return homedir();
  if (out.startsWith("~/") || (platform === "win32" && out.startsWith("~\\"))) return join(homedir(), out.slice(2));
  return out;
}

/** 끝낸 프로세스의 그룹만 끝낸다 (bash 는 이미 죽었으므로 leaderAlive=false) */
const killGroup = (shell: string, pidFile: string) => killMsysGroup(shell, pidFile, false);

/** pi 모듈(createBashToolDefinition · createLocalBashOperations)을 받아 bash 도구를 등록한다 */
export function registerBashOverride(pi: ExtensionAPI, mod: any): void {
  const base = mod.createBashToolDefinition(process.cwd());
  pi.registerTool({
    ...base,
    async execute(id: string, params: any, signal: any, onUpdate: any, ctx: any) {
      // pi 가 내장 bash 를 만들 때와 같은 설정: 셸 경로 · 명령 접두 (agent-session.js _buildRuntime)
      const s = (pi.getSettings?.() ?? {}) as { shellPath?: string; shellCommandPrefix?: string };
      const shellPath = normalizeShellPath(s.shellPath);
      const operations = groupKillOps(mod.createLocalBashOperations({ shellPath }), {
        shell: () => (shellPath && existsSync(shellPath) ? shellPath : GIT_BASH),
        kill: killGroup,
      });
      const tool = mod.createBashToolDefinition(ctx?.cwd || process.cwd(), { operations, commandPrefix: s.shellCommandPrefix, shellPath: s.shellPath });
      return tool.execute(id, params, signal, onUpdate, ctx);
    },
  } as any);
}

export default async function (pi: ExtensionAPI) {
  const mod = await import("@earendil-works/pi-coding-agent");
  registerBashOverride(pi, mod);
}
