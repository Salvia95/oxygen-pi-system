// foreground bash 의 실행 층 (docs/job-lifecycle-spec.md Q2): pi 가 시간 초과 · 중단으로 `taskkill /F /T` 해도 Git Bash(MSYS)가 띄운
// 손자 프로세스는 Windows 부모가 끊겨 남는다. 그래서 pi 에 넘기는 명령 앞에 MSYS pid 를 적는 접두를 붙이고(도구 인자 · 대화 기록 · 화면의
// 명령은 그대로), 그렇게 끝났을 때만 그 pid 의 프로세스 그룹을 끝낸다. 정상 종료는 끝내지 않는다 (일부러 남기는 데몬이 있을 수 있다).
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface ShellExecOptions { onData: (data: Buffer) => void; signal?: AbortSignal; timeout?: number; env?: NodeJS.ProcessEnv }
export interface ShellOps { exec: (command: string, cwd: string, options: ShellExecOptions) => Promise<{ exitCode: number | null }> }

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** pi 의 시간 초과 · 중단 오류 (dist/core/tools/bash.js) */
const ENDED_BY_PI = /^(?:aborted|timeout:)/;
const STALE_PID_FILE_MS = 86_400_000;
const swept = new Set<string>();

/** 이 프로세스가 처음 쓰는 폴더의 오래된 pid 파일을 치운다 (파일만: 프로세스는 건드리지 않는다). pi 가 강제 종료되면 지우지 못하고 남는다 */
function sweepStale(dir: string): void {
  if (swept.has(dir)) return;
  swept.add(dir);
  try {
    for (const n of readdirSync(dir)) {
      if (!n.endsWith(".pid")) continue;
      const f = join(dir, n);
      try { if (Date.now() - statSync(f).mtimeMs > STALE_PID_FILE_MS) rmSync(f, { force: true }); } catch { /* 다른 호출이 지웠다 */ }
    }
  } catch { /* 폴더를 읽지 못하면 다음 프로세스가 치운다 */ }
}

export function groupKillOps(
  inner: ShellOps,
  o: { shell: () => string; kill: (shell: string, pidFile: string) => void; dir?: string; msys?: boolean },
): ShellOps {
  const msys = o.msys ?? process.platform === "win32";
  const dir = o.dir ?? join(tmpdir(), "oxy-fg-pids");
  return {
    exec: async (command, cwd, options) => {
      if (!msys) return inner.exec(command, cwd, options);
      // pi 는 도구 호출을 동시에 실행한다: 호출마다 다른 파일이어야 한 호출의 시간 초과가 다른 호출의 그룹을 끝내지 않는다
      try { mkdirSync(dir, { recursive: true }); } catch { return inner.exec(command, cwd, options); }
      sweepStale(dir);
      const file = join(dir, `${process.pid}-${randomUUID()}.pid`);
      // 같은 줄에 붙여 bash 오류 메시지의 줄 번호를 바꾸지 않는다
      const prefix = `printf %s "$$" > ${shQuote(file.replace(/\\/g, "/"))}; `;
      try {
        return await inner.exec(prefix + command, cwd, options);
      } catch (e) {
        if (e instanceof Error && ENDED_BY_PI.test(e.message)) o.kill(o.shell(), file);
        throw e;
      } finally {
        rmSync(file, { force: true });
      }
    },
  };
}
