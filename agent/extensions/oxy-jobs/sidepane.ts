// /jobs 의 "옆 pane 에 로그 열기" · "옆 창에 로그 열기" 를 작업과 함께 닫는다 (docs/job-lifecycle-spec.md §4).
//   두 터미널 모두 pane 이 스스로 끝나게 띄운다 — 작업이 끝날 때 하네스가 로그 옆에 <작업 id>.done 표식 파일을 만들고,
//   pane 의 스크립트가 그것을 보고 tail 을 끝낸 뒤 끝남 안내 한 줄을 보이고 PANE_HOLD_SECONDS 초 기다렸다가 끝난다 (docs/job-lifecycle-spec.md §4).
//   표식 · 스크립트는 실행 폴더의 logs/ 에 있어 실행 폴더와 함께 정리된다.
//   psmux: pane 을 열 때 id 를 받아 두고, 스크립트가 끝나지 않을 때를 위해 늦춰 둔 kill-pane 이 그 pane 만 닫는다. 세션을 떠날 때는 바로 닫는다.
//   Windows Terminal: `wt split-pane` 은 닫을 핸들이 없어 스크립트가 끝나는 것으로만 닫힌다.
// pi 에 의존하지 않는다 (psmux 를 부르는 함수는 받아서 쓴다).
import { writeFileSync } from "node:fs";
import type { Run } from "../oxy-monitor/pane.ts";
import type { Job } from "./manager.ts";

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** 작업 로그 옆의 "작업이 끝났다" 표식 */
export const doneMarker = (logFile: string): string => logFile.replace(/\.log$/, ".done");
/** pane 에서 돌릴 스크립트 (작업마다 하나) */
export const paneScriptFile = (logFile: string): string => logFile.replace(/\.log$/, ".pane.sh");

/** Git Bash 가 읽는 경로 (C:\x → /c/x) */
export const toPosix = (p: string): string => p.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_m, d: string) => `/${d.toLowerCase()}`);

export const PANE_HOLD_SECONDS = 10;
/** 스크립트가 끝나지 않을 때 psmux pane 을 닫는 늦춘 시각: 안내를 보이는 시간(PANE_HOLD_SECONDS) 뒤 표식 확인 · tail 정리 여유 */
export const PANE_FALLBACK_MS = (PANE_HOLD_SECONDS + 2) * 1000;

/**
 * 표식이 생길 때까지 로그를 따라 보다가 끝낸다. 마지막 출력이 보이도록 표식을 본 뒤 1초 더 기다린다 (MSYS tail -F 는 1초마다 읽는다; -F 는 아직 없는 로그(대기 중인 작업)도 생길 때까지 기다린다).
 * 그 뒤 끝남 안내 한 줄을 보이고 hold 초 기다렸다가 끝난다 (hold 는 시험에서 줄인다)
 */
export const paneScriptText = (log: string, done: string, hold = PANE_HOLD_SECONDS): string =>
  `tail -n 100 -F ${shQuote(log)} &\nt=$!\nwhile [ ! -e ${shQuote(done)} ]; do sleep 1; done\nsleep 1\nkill $t 2>/dev/null\n` +
  `echo ${shQuote(`작업 끝남 · ${hold}초 뒤 닫힘`)}\nsleep ${hold}\n`;

/** psmux pane 의 셸이 해석하는 명령: 스크립트 파일 하나 */
export const paneCommand = (scriptPosix: string): string => `bash ${shQuote(scriptPosix)}`;

/** wt.exe 의 인수. wt 는 ; 로 명령을 나누므로 스크립트는 파일로 넘기고 인수에는 ; 를 넣지 않는다 (실행 폴더 경로에 ; 가 있으면 wt 가 거기서 나눈다) */
export const wtPaneArgs = (title: string, shell: string, scriptPosix: string): string[] => ["-w", "0", "split-pane", "--title", title, shell, scriptPosix];

/** 작업의 pane 스크립트를 써 두고 그 경로를 돌려준다 (끝났으면 쓸 일이 없다: 호출하는 쪽이 실행 중일 때만 부른다) */
export function writePaneScript(job: Job): string {
  const file = paneScriptFile(job.logFile);
  writeFileSync(file, paneScriptText(toPosix(job.logFile), toPosix(doneMarker(job.logFile))));
  return file;
}

/** psmux pane 하나를 열고 id(%N)를 돌려준다. 못 열었거나 id 가 아니면 null (엉뚱한 대상을 닫지 않게) */
export function openLogPane(run: Run, piPane: string, command: string): string | null {
  const r = run(["split-window", "-t", piPane, "-h", "-d", "-l", "40%", "-P", "-F", "#{pane_id}", command]);
  const id = r.stdout.trim();
  return r.status === 0 && /^%\d+$/.test(id) ? id : null;
}

export const closePaneRef = (run: Run, id: string): void => { run(["kill-pane", "-t", id]); };

/**
 * 열어 둔 옆 pane · 옆 창. 작업이 끝나면 settle (스크립트가 끝남 안내를 보이고 스스로 닫으므로 바로 닫지 않는다), 없으면 close.
 * 세션을 떠날 때는 늘 close. 둘 다 없는 것(옆 창)은 표식으로만 끝난다
 */
export interface PaneRef { close?: () => void; settle?: (onClosed?: () => void) => void }

/** psmux pane: 끝났을 때 늦춰 둔 kill-pane (스크립트가 끝나지 않을 때만 소용; unref 라 pi 의 종료를 막지 않는다), close 는 바로 닫고 걸어 둔 것을 거둔다 */
export function psmuxPaneRef(run: Run, id: string, fallbackMs = PANE_FALLBACK_MS): Required<PaneRef> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => { if (timer) { clearTimeout(timer); timer = null; } };
  return {
    settle: (onClosed) => { stop(); timer = setTimeout(() => { timer = null; closePaneRef(run, id); onClosed?.(); }, fallbackMs); timer.unref?.(); },
    close: () => { stop(); closePaneRef(run, id); },
  };
}

/** 작업별로 열어 둔 pane 의 목록. 작업이 끝나면(settle) 그 작업의 pane 에 끝남을 알리고 표식을 쓴다 */
export class SidePanes {
  private open = new Map<Job, PaneRef[]>();
  /** 끝남으로 settle 해 둔 pane: 세션을 떠날 때 늦춘 타이머가 pi 와 함께 사라지므로 closeAll 이 거두어 바로 닫는다 */
  private settled: PaneRef[] = [];

  add(job: Job, pane: PaneRef): void {
    const list = this.open.get(job) ?? [];
    list.push(pane);
    this.open.set(job, list);
    if (job.state !== "queued" && job.state !== "running") this.finish(job, true);   // 이미 끝난 작업: 끝없이 tail 하지 않게 바로 끝낸다
  }

  /** 끝난 작업의 pane 에 끝남을 알린다. 작업 관리자의 changed() 가 부른다 */
  settle(): void {
    for (const job of [...this.open.keys()]) if (job.state !== "queued" && job.state !== "running") this.finish(job, true);
  }

  /** 세션을 떠난다: 아직 실행 중인 작업의 pane 도, 끝남으로 settle 해 둔 pane 도 바로 닫는다 (남기고 가면 닫을 주인이 없다). 부르는 순서와 무관하다 */
  closeAll(): void {
    for (const job of [...this.open.keys()]) this.finish(job, false);
    const later = this.settled;
    this.settled = [];
    for (const p of later) { try { p.close?.(); } catch { /* 이미 닫힌 pane */ } }
  }

  private finish(job: Job, ended: boolean): void {
    const panes = this.open.get(job) ?? [];
    this.open.delete(job);
    try { writeFileSync(doneMarker(job.logFile), ""); } catch { /* 표식을 못 써도 pane 은 닫는다 */ }
    for (const p of panes) {
      try {
        if (ended && p.settle) { this.settled.push(p); p.settle(() => { this.settled = this.settled.filter((x) => x !== p); }); } else p.close?.();
      } catch { /* 이미 닫힌 pane */ }
    }
  }
}
