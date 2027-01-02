// pi-tui 의 폭 계산을 layout.ts 의 Measure 로 (chrome.ts · context-ui.ts 가 함께 쓴다)
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Measure } from "./layout.ts";

export const measure: Measure = {
  width: (s) => visibleWidth(s),
  trunc: (s, w, e = "…") => (visibleWidth(s) <= w ? s : truncateToWidth(s, w, e)),
};
