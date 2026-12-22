// Windows 에서는 안티바이러스 · 모니터 pane 처럼 다른 프로세스가 파일을 잡고 있으면 이름 바꾸기가
// EPERM · EACCES · EBUSY 로 실패한다. 잠깐 쉬며 다시 시도하는 공용 함수. 외부 의존성 없음 · 부작용 없음(import 만으로는 아무것도 하지 않는다).
// TS 쪽 짝: agent/extensions/_lib/common.ts 의 renameRetry.
import { renameSync, rmSync, writeFileSync } from "node:fs";

export const BUSY_CODES = ["EPERM", "EACCES", "EBUSY"];

/** 기본 약 1초 (20번, 쉬는 시간 5ms 씩 늘어 최대 100ms). 큰 폴더는 호출하는 쪽이 tries 를 늘린다 */
export const DEFAULT_TRIES = 20;

const pause = new Int32Array(new SharedArrayBuffer(4));
const sleepMs = (ms) => Atomics.wait(pause, 0, 0, ms);

/** i 번째 실패 뒤 쉬는 시간(ms) */
export const backoffMs = (i) => Math.min(5 * i, 100);

/**
 * renameSync 를 EPERM · EACCES · EBUSY 에서만 다시 시도한다 (최대 tries 번). 다른 오류는 바로 던지고,
 * 끝까지 실패하면 마지막 오류를 던진다.
 * opts: { tries, rename(src, dst) (테스트용 주입), sleep(ms) (테스트용 주입) }
 */
export function renameRetry(src, dst, opts = {}) {
  const { tries = DEFAULT_TRIES, rename = renameSync, sleep = sleepMs } = opts;
  for (let i = 1; ; i++) {
    try { rename(src, dst); return; } catch (e) {
      if (i >= tries || !BUSY_CODES.includes(e?.code)) throw e;
      sleep(backoffMs(i));
    }
  }
}

/** 임시 파일에 쓰고 renameRetry 로 바꿔 넣는다. 끝까지 실패하면 임시 파일을 지우고 던진다 */
export function writeAtomic(file, text, opts = {}) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  try { renameRetry(tmp, file, opts); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}
