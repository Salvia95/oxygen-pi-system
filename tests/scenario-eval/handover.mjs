// M4: 끊은 세션의 Task 기록을 새 세션이 이어받게 표시한다. pi 의 /oxy-rollover(컨텍스트가 찼을 때의 세션 넘기기)가 하는 일과 같은 코드(markContinue · setHandoff)다.
// 표시 없이 새 세션을 열면 oxy-flow 는 앞 작업을 보관(parked)하고 빈 기록으로 시작한다 (docs/flow-spec.md). 넘기기 명령은 화면이 있는 모드에서만 돌아 json 모드에서는 이렇게 한다
import { FileFlowEngine } from "../../agent/extensions/oxy-flow/store.ts";

/** → 넘기지 못한 이유 (넘겼으면 null). 넘기지 못한 실행은 M4 로 판정하지 않는다 */
export function handOver(dir, lastUser, lastReply) {
  const e = new FileFlowEngine(dir);
  try {
    if (!e.writable) return `Task 기록을 다른 pi(pid ${e.lockOwner})가 잡고 있음`;
    if (!e.hasContent()) return "넘길 Task 기록이 없음";
    e.setHandoff(lastUser, lastReply);
    e.markContinue();
    return null;
  } finally { e.release(); }
}
