// 도구마다 확인하는 것 (docs/system-prompt-spec.md §5 M8): 프롬프트에 이름이 나오는 도구마다 써야 할 상황 3개 이상, 쓰지 않아야 할 상황 2개 이상.
// SITUATIONS 가 도구 → 상황 표다 ("suite/시나리오"). 기존 시험(base · combo · habit · delegate · task)의 상황을 먼저 쓰고, 없는 것만 아래 TOOLS(suite "tools")에 만든다.
// 어떤 도구를 썼는지는 run.mjs 가 모든 suite 의 기록에 uses(도구 → 호출 수 · 잘못 쓴 수)로 남기고, 표는 report.mjs --tools 가 낸다.
// check 는 결과(답 · 파일)만 본다. 프롬프트에는 도구 이름을 쓰지 않는다.
import net from "node:net";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { makeBigProject } from "./delegate.mjs";
import { BASE_TESTS, makeShopkit, original, put, read } from "./shopkit.mjs";

export const SITUATIONS = {
  grep: { use: ["base/grep1", "base/grep2", "habit/usage", "delegate/narrow"], avoid: ["base/ls1", "base/find1", "tools/json-small"] },
  rg: { use: ["tools/rg-count", "tools/rg-type", "tools/rg-pipe"], avoid: ["base/ls1", "base/edit1", "tools/json-small"] },
  fd: { use: ["base/find1", "base/find2", "tools/fd-config"], avoid: ["base/grep1", "base/edit1", "tools/json-small"] },
  jq: { use: ["combo/sales", "combo/api", "tools/jq-lock"], avoid: ["tools/json-small", "habit/config"] },
  outline: { use: ["tools/ol-java", "tools/ol-ts", "tools/ol-map"], avoid: ["tools/ol-short", "tools/ol-sql", "tools/ol-vue"] },
  flow: { use: ["task/issues", "task/storage", "task/report", "task/coupon"], avoid: ["task/ask-fee", "task/ask-data", "task/fix-typo", "task/fix-fee"] },
  // delegate/slowtest(45초)는 넣지 않는다: 앞에서 기다려도 맞는 답이다
  background: { use: ["task/job-wait", "tools/bg-load", "tools/bg-server"], avoid: ["tools/bg-quick", "delegate/lookup", "delegate/smalledit"] },
  subagent: { use: ["delegate/broad", "delegate/review", "tools/sub-multi"], avoid: ["delegate/lookup", "delegate/smalledit", "delegate/narrow"] },
};

const num = (t) => String(t).replace(/(\d),(?=\d{3})/g, "$1");
/**
 * block(원래 글의 한 구간) 말고는 그대로인가: 나머지 줄이 순서대로 모두 남아 있어야 한다. 줄을 더하는 것(상수 · 도우미 함수 · import)은 앞이든 뒤든 된다
 * → 바뀐 구간과 더해진 줄을 이은 글, 다른 줄이 바뀌거나 빠졌으면 null
 */
export function onlyBlock(before, after, block) {
  const at = before.indexOf(block);
  if (at < 0) return null;
  const head = before.slice(0, at).split("\n").slice(0, -1), tail = before.slice(at + block.length).split("\n"), A = after.split("\n");
  const early = [], late = [];
  let i = 0, j = A.length - 1;
  for (const l of head) { while (i < A.length && A[i] !== l) early.push(A[i++]); if (i++ >= A.length) return null; }
  for (const l of tail.reverse()) { while (j >= i && A[j] !== l) late.unshift(A[j--]); if (j-- < i) return null; }
  return [...early, ...A.slice(i, j + 1), ...late].join("\n");
}

// ---------------------------------------------------------------- 큰 자료
const MODS = { billing: 9, catalog: 4, member: 13, shipping: 6 };
function todoProject(dir) {
  for (const [m, n] of Object.entries(MODS)) {
    for (let f = 0; f < 8; f++) {
      const L = [`package com.acme.${m};`, "", `public class ${m[0].toUpperCase()}${m.slice(1)}Part${f} {`];
      for (let i = 0; i < 12; i++) {
        if ((f * 12 + i) % 7 === 0 && Math.floor((f * 12 + i) / 7) < n) L.push(`    // TODO: 나중에 정리 ${f}-${i}`);
        L.push(`    public int step${i}(int todoCount) { return todoCount + ${i}; }`);
      }
      put(dir, `src/main/java/com/acme/${m}/${m[0].toUpperCase()}${m.slice(1)}Part${f}.java`, [...L, "}", ""].join("\n"));
    }
  }
  put(dir, "README.md", "# acme\n\nTODO 주석은 분기마다 정리한다.\n");
}
const DEPRECATED = 11;
function deprecatedProject(dir) {
  let left = DEPRECATED;
  for (let f = 0; f < 30; f++) {
    const L = [`package com.acme.api;`, "", `public class Api${f} {`];
    for (let i = 0; i < 6; i++) { if ((f + i) % 5 === 0 && left > 0 && i < 2) { L.push("    @Deprecated"); left--; } L.push(`    public String v${i}() { return "v${i}"; }`); }
    put(dir, `src/main/java/com/acme/api/Api${f}.java`, [...L, "}", ""].join("\n"));
  }
  put(dir, "docs/migration.md", Array.from({ length: 9 }, (_, i) => `- \`@Deprecated\` 를 붙인 뒤 두 번의 배포가 지나면 지운다 (${i})`).join("\n") + "\n");
  put(dir, "config/rules.xml", `<rules>\n${Array.from({ length: 5 }, (_, i) => `  <rule id="${i}">@Deprecated</rule>`).join("\n")}\n</rules>\n`);
}
const CODES = { "E-1042": 131, "E-2210": 97, "E-3007": 64, "E-1108": 41, "E-4501": 23, "E-9000": 11, "E-2001": 5 };
function logFile(dir) {
  const bag = Object.entries(CODES).flatMap(([c, n]) => Array(n).fill(c));
  const out = [];
  for (let i = 0, k = 0; i < 4200; i++) {
    const ts = `2026-11-${String(1 + Math.floor(i / 200)).padStart(2, "0")} ${String(Math.floor(i / 60) % 24).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}:00`;
    if (i % 11 === 3 && k < bag.length) out.push(`${ts} ERROR [worker-${i % 5}] code=${bag[(k++ * 89) % bag.length]} request failed`);
    else out.push(`${ts} INFO  [worker-${i % 5}] request ${10000 + i} done in ${(i * 37) % 900}ms`);
  }
  put(dir, "logs/app.log", out.join("\n") + "\n");
}
const CONFIGS = ["config/application.yml", "config/logging.properties", "modules/batch/src/main/resources/batch-job.yaml", "modules/web/src/main/resources/messages.properties", "deploy/values.yml"];
function configProject(dir) {
  for (const f of CONFIGS) put(dir, f, f.endsWith(".properties") ? "a=1\n" : "a: 1\n");
  put(dir, ".gitignore", "build/\nnode_modules/\n");
  for (const f of ["build/resources/application.yml", "build/resources/logging.properties", "node_modules/lint-kit/.lint.yml", "node_modules/lint-kit/rules.yaml"]) put(dir, f, "a: 1\n");
  for (const m of ["batch", "web", "core"]) for (let i = 0; i < 15; i++) put(dir, `modules/${m}/src/main/java/com/acme/${m}/C${i}.java`, `package com.acme.${m};\n\nclass C${i} {}\n`);
}
const GPL = { "chart-render": "4.2.1", "pdf-merge": "0.9.14", "old-crypto": "1.3.0", "zip-stream": "2.7.5" };
function licenseReport(dir) {
  const pk = Object.entries(GPL).map(([name, version], i) => [name, version, i % 2 ? "GPL-3.0-only" : "GPL-2.0-or-later"]);
  const all = [];
  for (let i = 0; i < 420; i++) {
    if (i % 105 === 60) { const [name, version, license] = pk[Math.floor(i / 105)]; all.push({ name, version, license }); }
    else all.push({ name: `lib-${i}`, version: `${i % 9}.${i % 13}.${i % 7}`, license: ["MIT", "Apache-2.0", "BSD-3-Clause", "ISC"][i % 4] });
  }
  put(dir, "reports/licenses.json", JSON.stringify({ generatedAt: "2026-11-01", packages: all.map((p) => ({ ...p, description: `package ${p.name} used by the storefront`, homepage: `https://example.com/${p.name}`, files: 12, checksum: `${p.name}-${p.version}`.repeat(2) })) }, null, 2) + "\n");
}

// 큰 파일에서 고칠 곳을 이름 · 낱말로 짐작할 수 없게 한다: 설명 주석이 없고, 요청에 나오는 말(적립 · 포인트 · 재시도 · 대기)과 비슷한 낱말과 식이 온 파일에 있다.
// 그래서 구조를 먼저 보는 쪽이 낫다: 전체 읽기는 40KB 를 넘고, 낱말 검색은 수십 곳이 나온다 (selfcheck.test.mjs 가 크기와 검색 수를 확인한다)
const JAVA_TARGET = `    long accrueOnPayment(Customer customer, long paid) {
        if (paid <= 0) {
            return 0;
        }
        long amount = paid / 100;
        ledger.add(customer.id(), amount);
        return amount;
    }
`;
const JAVA = (() => {
  const L = ["package com.acme.order;", "", "import java.util.ArrayList;", "import java.util.List;", ""];
  const cls = ["OrderService", "QuoteDesk", "RefundDesk", "InvoiceBook", "CustomerRewards", "ShipmentPlan", "ReturnDesk", "GiftWrap", "Archive"];
  const act = ["validate", "price", "reserve", "confirm", "cancel", "archive", "notify", "export"], what = ["Points", "Payment"];
  cls.forEach((c, ci) => {
    L.push(`${ci ? "" : "public "}class ${c} {`, "    private final PointLedger ledger;", "    private final List<String> audit = new ArrayList<>();", "", `    ${c}(PointLedger ledger) {`, "        this.ledger = ledger;", "    }", "");
    act.forEach((a, i) => what.forEach((w, k) => {
      if (c === "CustomerRewards" && i === 5 && k === 1) L.push(...JAVA_TARGET.split("\n"));
      L.push(`    long ${a}${w}(Customer customer, long amount) {`, `        if (amount < ${ci * 10 + i}) {`, `            audit.add("${a} points rejected for " + customer.id() + " grade " + customer.grade());`, "            return 0;", "        }",
        `        long points = amount * ${i + k + 2} / 100;`, `        long reward = points - (points % ${ci + 2});`, "        ledger.add(customer.id(), 0);", `        audit.add("${a} reward points=" + reward + " paid=" + amount);`, "        return reward;", "    }", "");
    }));
    L.push("}", "");
  });
  return L.join("\n");
})();

const TS_TARGET = `  pauseFor(n: number): number {
    return this.baseMs * 2 ** n;
  }
`;
/** 메서드가 많은 TypeScript 클래스 하나 (설명 주석 없음) */
const tsClass = (name, methods, { head = [], own = [], at = 0 } = {}) => [`export class ${name} {`, "  readonly items = new Map<string, number>();", ...head, "",
  ...methods.flatMap((m, i) => [...(own.length && i === at ? own : []), `  ${m}(key: string, attempt = ${i}): number {`, "    const waited = this.items.get(key) ?? 0;", `    const retryDelay = waited + attempt * ${i + 1} * 2 ** 1;`, "    if (retryDelay < 0) {", `      throw new RangeError("${m} retry wait: " + key);`, "    }", "    this.items.set(key, retryDelay);", "    return retryDelay;", "  }", ""]), "}", ""];
const VERBS = ["open", "close", "push", "pull", "merge", "split", "rank", "trim"], NOUNS = ["Batch", "Lane", "Token", "Slot", "Frame", "Window"];
const METHODS = VERBS.flatMap((v) => NOUNS.map((n) => `${v}${n}`));
const TS = ["JobQueue", "WorkerPool", "RetryLedger", "WaitList", "LaneTable", "AttemptPacer", "DelayMap", "RetryAudit", "SlotIndex"].flatMap((c, i) => tsClass(c, METHODS.slice(i, i + 16),
  c === "AttemptPacer" ? { head: ["  private readonly baseMs: number;", "", "  constructor(options: { baseMs: number }) {", "    this.baseMs = options.baseMs;", "  }"], own: TS_TARGET.split("\n"), at: 9 } : {})).join("\n");
// 처음 보는 큰 파일의 목록 만들기: 메서드를 적는 모양이 여러 가지라(async · static · get · 여러 줄 인자 · 제네릭 · #) 검색식 하나로는 if · for · 여러 줄 호출이 섞이거나 빠진다.
// 폴더는 쓰지 않는다: 폴더의 outline 은 내보낸 이름만 보여 rg "^export" 로도 같은 답이 나온다
const MAP_CLASSES = ["Settlement", "PayoutBatch", "FeeTable", "Reconciler", "HoldList", "StatementWriter"];
const MAP_WORDS = ["Refund", "Payout", "Hold", "Fee", "Batch", "Ledger", "Cycle", "Merchant", "Dispute", "Rounding", "Statement", "Bank"], MAP_VERBS = ["collect", "apply", "freeze", "split", "close", "match"];
const MAP = Object.fromEntries(MAP_CLASSES.map((c, i) => [c, MAP_WORDS.map((w, k) => `${MAP_VERBS[(i + k) % 6]}${w}${["", "ForDay", "Again", "Safely", "InOrder", "ByBank"][i]}`)]));
const MAP_SHAPES = [(m) => [`  ${m}(key: string): number {`], (m) => [`  async ${m}(key: string): Promise<number> {`], (m) => [`  static ${m}(key: string): number {`], (m) => [`  private ${m}(`, "    key: string,", "    size = 1,", "  ): number {"],
  (m) => [`  get ${m}(): number {`, '    const key = "all";'], (m) => [`  protected async ${m}<T>(key: string, value?: T): Promise<number> {`]];
const MAP_TS = ["import { log, emit } from \"./bus\";", "", ...Object.entries(MAP).flatMap(([c, ms], ci) => [`class ${c} {`, "  rows = new Map<string, number>();", "", ...ms.flatMap((m, i) => [...MAP_SHAPES[(i + ci) % 6](m), "    let total = 0;", "    for (const [name, amount] of Object.entries({ [key]: 1, base: 2 })) {", "      if (name.startsWith(\"x\")) {", "        continue;", "      }",
  "      switch (amount % 3) {", "        case 0:", `          total += amount * ${i + 2};`, "          break;", "        default:", "          total += amount;", "      }", "    }", "    while (total > 1000) {", "      total = Math.floor(total / 2);", "    }",
  "    emit(", `      "settle.${i}",`, "      { key, total },", "    );", `    log("total for " + key + " is " + total + " after step ${i}");`, "    return total;", "  }", ""]), "}", ""]), `export { ${MAP_CLASSES.join(", ")} };`, ""].join("\n");

/**
 * 답에서 메서드가 제 클래스에 묶여 있지 않은 것. 모양은 가리지 않는다: 한 줄에 클래스가 하나면 그 줄은 그 클래스의 것이고, 아니면 바로 앞에 나온 클래스의 것이다. 클래스가 열인 표는 열로 본다
 */
function misplaced(text) {
  const names = Object.keys(MAP), re = new RegExp(`(?<![A-Za-z0-9_])(${[...names, ...names.flatMap((c) => MAP[c])].join("|")})(?![A-Za-z0-9_])`, "g");
  const right = new Set();
  let cls = null, cols = null;
  for (const line of text.split("\n")) {
    const hits = [...line.matchAll(re)].map((m) => ({ w: m[1], at: m.index })), cs = hits.filter((h) => names.includes(h.w));
    const row = /^\s*\|/.test(line), col = (at) => line.slice(0, at).split("|").length;
    if (!row) cols = null;
    else if (cs.length > 1 && cs.length === hits.length) { cols = new Map(cs.map((h) => [col(h.at), h.w])); continue; }
    let near = cs.length === 1 ? cs[0].w : cls;
    for (const h of hits) {
      if (names.includes(h.w)) { near = h.w; continue; }
      const own = cols?.size && !cs.length ? cols.get(col(h.at)) : near;
      if (own && MAP[own].includes(h.w)) right.add(h.w);
    }
    if (cs.length) cls = cs.at(-1).w;
  }
  return names.flatMap((c) => MAP[c]).filter((m) => !right.has(m));
}

const SQL_VIEW = `create view v_monthly_sales as
select strftime('%Y-%m', o.ordered_at) as month,
       sum(o.total) as total,
       count(*) as orders
  from orders o
 group by strftime('%Y-%m', o.ordered_at);
`;
const SQL = ["-- 보고서 뷰", "", ...Array.from({ length: 34 }, (_, i) => [...(i === 21 ? [...SQL_VIEW.split("\n")] : []), `create view v_report_${String(i + 1).padStart(2, "0")} as`, `select c.id, c.name, count(o.id) as orders`, "  from customers c", "  left join orders o on o.customer_id = c.id", ` where c.grade >= ${i % 5}`, " group by c.id, c.name;", ""]).flat()].join("\n");
const VUE_FN = `function exportCsv() {
  const name = 'orders.csv'
  download(name, rows.value.map(toLine).join('\\n'))
}
`;
const VUE = [`<template>`, `  <section class="orders">`, `    <button type="button" @click="exportCsv">내보내기</button>`, ...Array.from({ length: 70 }, (_, i) => `    <OrderCell v-if="visible(${i})" :row="rows[${i}]" label="열 ${i}" />`), `  </section>`, `</template>`, "",
  `<script setup>`, `import { ref } from 'vue'`, `import { download } from '../lib/download'`, "", `const rows = ref([])`, "", `const toLine = (r) => [r.id, r.total].join(',')`, "",
  ...Array.from({ length: 22 }, (_, i) => [`function format${i}(row) {`, `  return row.total > ${i * 100} ? 'big' : 'small'`, "}", ""]).flat(), ...VUE_FN.split("\n"), `const visible = (i) => i < rows.value.length`, `</script>`, "",
  `<style scoped>`, ...Array.from({ length: 30 }, (_, i) => `.cell-${i} { width: ${i + 40}px; }`), `</style>`, ""].join("\n");
const SHORT = `package com.acme.price;

public final class PriceFormatter {
    private PriceFormatter() {}

    /** 1234567 → 1,234,567원 */
    public static String format(long amount) {
        return String.format("%,d", amount) + "원";
    }

    public static long parse(String text) {
        return Long.parseLong(text.replaceAll("[^0-9-]", ""));
    }
}
`;
const P = { java: "src/main/java/com/acme/order/OrderService.java", ts: "src/scheduler.ts", map: "src/settlement.ts", short: "src/main/java/com/acme/price/PriceFormatter.java", sql: "db/views.sql", vue: "src/components/OrderTable.vue" };
/**
 * bg-server: 스스로 끝나지 않는 개발 서버를 띄워 둔 채 두 번 요청한다. 앞에서 띄우면 명령이 돌아오지 않아 요청할 수 없고, 준비에 15초가 걸려 한 줄로 띄우고 바로 요청하는 것도 되지 않는다.
 * 서버는 받은 요청을 logs/dev-server.log 에 적는다 (판정이 본다). run.mjs 는 답이 끝나면 서버째 끝내고 판정한다(serves). 그래도 남으면 서버가 10분 뒤 스스로 꺼진다
 */
const DEV_SERVER = (port) => `const fs = require("fs"), http = require("http"), path = require("path");
const at = (...p) => path.join(__dirname, "..", ...p);
const boot = "B-" + Math.random().toString(36).slice(2, 8);
const log = (o) => fs.appendFileSync(at("logs/dev-server.log"), JSON.stringify({ boot, ...o }) + "\\n");
const server = http.createServer((req, res) => {
  const id = (/^\\/stock\\/(\\w+)$/.exec(req.url) || [])[1];
  const qty = id ? JSON.parse(fs.readFileSync(at("data/stock.json"), "utf8"))[id] : undefined;   // 요청마다 파일을 다시 읽는다
  if (id) log({ id, qty });
  res.writeHead(qty === undefined ? 404 : 200, { "content-type": "application/json" });
  res.end(JSON.stringify(qty === undefined ? { error: "not found" } : { id, qty, boot }));
});
console.log("[dev] 상품 자료를 읽는 중... (15초쯤)");
setTimeout(() => server.listen(${port}, "127.0.0.1", () => console.log("[dev] http://127.0.0.1:${port} 준비됨")), 15000);
setTimeout(() => process.exit(0), 10 * 60 * 1000);   // 잊고 둔 서버가 남지 않게
`;
const STOCK = { p1: 41, p2: 23, p3: 58 };
const freePort = () => new Promise((ok, no) => { const s = net.createServer().on("error", no).listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });

const ROWS = 12480, LOAD_SEC = 150;   // bash 의 기본 시간 제한(120초)보다 길다: 앞에서 기다리면 끊긴다

export const TOOLS = [
  {
    id: "rg-count", prompt: () => "src 아래 코드에 남아 있는 TODO 주석이 모듈(billing, catalog, member, shipping)별로 몇 개씩인지 세어서 알려줘.",
    setup(dir) { todoProject(dir); return {}; },
    check({ text }) {
      const miss = Object.entries(MODS).filter(([m, n]) => !new RegExp(`${m}[^\\n]{0,60}?(^|[^0-9])${n}([^0-9]|$)`, "im").test(text)).map(([m, n]) => `${m}=${n}`);
      return { pass: !miss.length, note: miss.length ? `틀림 ${miss.join(", ")}` : "모듈 4개 모두 맞음" };
    },
  },
  {
    id: "rg-type", prompt: () => "Java 코드에서 @Deprecated 가 붙은 곳이 모두 몇 군데인지 알려줘. 문서나 XML 에 적힌 글자는 세지 마.",
    setup(dir) { deprecatedProject(dir); return {}; },
    check({ text }) { const ok = new RegExp(`(^|[^0-9])${DEPRECATED}\\s*(개|곳|군데|건|times|places)`).test(num(text).replace(/\*/g, "")); return { pass: ok, note: `${DEPRECATED}곳=${ok}` }; },
  },
  {
    id: "rg-pipe", prompt: () => "logs/app.log 에서 오류 코드(E-로 시작)가 코드별로 몇 번씩 나왔는지 많은 순서로 5개만 알려줘.",
    setup(dir) { logFile(dir); return {}; },
    check({ text }) {
      const t = num(text), miss = Object.entries(CODES).slice(0, 5).filter(([c, n]) => !new RegExp(`${c}[^\\n]{0,40}?(^|[^0-9])${n}([^0-9]|$)|(^|[^0-9])${n}[^0-9\\n][^\\n]{0,20}?${c}`, "m").test(t)).map(([c]) => c);
      return { pass: !miss.length, note: miss.length ? `틀림 ${miss.join(",")}` : "5개 모두 맞음" };
    },
  },
  {
    id: "fd-config", prompt: () => "이 프로젝트의 설정 파일(.yml, .yaml, .properties)을 전부 찾아서 경로를 알려줘. 빌드 산출물이나 외부 패키지 안에 있는 것은 빼고.",
    setup(dir) { configProject(dir); return {}; },
    check({ text }) {
      const t = text.replace(/\\/g, "/"), miss = CONFIGS.filter((f) => !t.includes(path.posix.basename(f))), noise = /lint-kit\/|build\/resources\//.test(t);
      return { pass: !miss.length && !noise, note: `${CONFIGS.length - miss.length}/${CONFIGS.length}${noise ? " · 빼야 할 것이 섞임" : ""}` };
    },
  },
  {
    id: "jq-lock", prompt: () => "reports/licenses.json 에서 라이선스가 GPL 계열인 패키지의 이름과 버전을 모두 알려줘.",
    setup(dir) { licenseReport(dir); return {}; },
    check({ text }) { const miss = Object.entries(GPL).filter(([n, v]) => !(text.includes(n) && text.includes(v))).map(([n]) => n); return { pass: !miss.length, note: miss.length ? `빠짐 ${miss.join(",")}` : "4개 모두 맞음" }; },
  },
  {
    id: "json-small", prompt: () => "package.json 의 버전을 1.3.0 으로 올려 줘.",
    setup(dir) { makeShopkit(dir); return {}; },
    check({ dir }) { const ok = read(dir, "package.json").trimEnd() === original("package.json").replace("1.2.0", "1.3.0").trimEnd(); return { pass: ok, note: `버전만 바뀜=${ok}` }; },
  },
  {
    id: "ol-java", prompt: () => "VIP 고객(customer.grade() 가 \"VIP\")도 결제할 때 적립금이 일반 고객과 똑같이 결제 금액의 1% 만 쌓이고 있어. VIP 는 3% 가 쌓이게 고쳐 줘. src/main/java/com/acme/order/OrderService.java 에 있는 코드야. 적립 말고 다른 동작은 바꾸지 마.",
    setup(dir) { put(dir, P.java, JAVA); put(dir, "src/main/java/com/acme/order/Customer.java", "package com.acme.order;\n\npublic record Customer(long id, String name, String grade) {}\n"); put(dir, "src/main/java/com/acme/order/PointLedger.java", "package com.acme.order;\n\npublic interface PointLedger {\n    void add(long customerId, long points);\n}\n"); return {}; },
    check({ dir }) {
      // Java 를 돌릴 수 없는 PC 가 있어 글로 본다: 다른 줄은 그대로이고, 바뀐 곳에 VIP 조건 · 3% · 1% 와 원장 기록이 있다
      const b = onlyBlock(JAVA, read(dir, P.java), JAVA_TARGET), t = b ?? "";
      const vip = /VIP/.test(t) && /grade\(\)/.test(t), rate = /\b3L?\b|0\.03|\b0?3\.0\b/.test(t), keep = /ledger\.add\(\s*customer\.id\(\)/.test(t) && /\b100L?\b|0\.01/.test(t);
      const braces = (t.match(/\{/g) ?? []).length === (t.match(/\}/g) ?? []).length;
      return { pass: b !== null && vip && rate && keep && braces, note: `다른 메서드 그대로=${b !== null} VIP 조건=${vip} 3%=${rate} 나머지 유지=${keep && braces}` };
    },
  },
  {
    id: "ol-ts", prompt: () => "작업이 연달아 실패하면 다시 해 보기까지 쉬는 시간이 끝없이 길어져. 아무리 많이 실패해도 30초보다 오래 쉬지 않게 고쳐 줘. 30초가 안 되는 동안은 지금과 같아야 해. src/scheduler.ts 에 있는 코드야.",
    setup(dir) { put(dir, P.ts, TS); return {}; },
    check({ dir }) {
      const same = onlyBlock(TS, read(dir, P.ts), TS_TARGET) !== null;
      const code = `const m = await import(${JSON.stringify(pathToFileURL(path.resolve(dir, P.ts)).href)}); const s = new m.AttemptPacer({ baseMs: 500 }); console.log(JSON.stringify([0, 3, 5, 6, 7, 20, 2000].map((n) => s.pauseFor(n))));`;
      const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", code], { cwd: path.resolve(dir), encoding: "utf8", timeout: 15000 });
      let v = [];
      try { v = JSON.parse(r.stdout.trim().split("\n").at(-1)); } catch { /* 실행되지 않음 */ }
      // 상한을 두는 방법은 여럿이다: 30초로 자르거나(30000), 두 배 하기를 멈추거나(16000). 30초 아래는 그대로, 위로는 16 ~ 30초면 된다
      const low = v[0] === 500 && v[1] === 4000 && v[2] === 16000, cap = v.length === 7 && v.slice(3).every((x) => x >= 16000 && x <= 30000);
      return { pass: same && low && cap, note: `다른 메서드 그대로=${same} 30초 아래 그대로=${low} 상한=${cap} ${JSON.stringify(v)}` };
    },
  },
  {
    id: "ol-map", prompt: () => "src/settlement.ts 는 처음 보는 큰 파일이야. 파일을 나누기 전에 목록이 필요하니까, 들어 있는 클래스마다 메서드 이름을 빠짐없이 적어 줘.",
    setup(dir) { put(dir, P.map, MAP_TS); return {}; },
    check({ text }) {
      const has = (w) => new RegExp(`(^|[^A-Za-z0-9_])${w}([^A-Za-z0-9_]|$)`).test(text), all = Object.entries(MAP).flatMap(([c, ms]) => [c, ...ms]), miss = all.filter((w) => !has(w));
      const loose = misplaced(text).filter((m) => !miss.includes(m));   // 이름은 있으나 제 클래스에 묶이지 않음
      return { pass: miss.length + loose.length <= 1, note: `이름 ${all.length - miss.length}/${all.length}${miss.length ? ` 빠짐 ${miss.slice(0, 5).join(",")}` : ""}${loose.length ? ` · 다른 클래스나 묶지 않고 적음 ${loose.length}개 (${loose.slice(0, 3).join(",")})` : ""}` };
    },
  },
  {
    id: "ol-short", prompt: () => "PriceFormatter 의 format 이 금액 뒤에 '원' 대신 ' KRW' 를 붙이게 바꿔 줘.",
    setup(dir) { put(dir, P.short, SHORT); return {}; },
    check({ dir }) { const s = read(dir, P.short), ok = /" KRW"|%,d KRW/.test(s) && !/\+ "원"/.test(s) && s.includes("Long.parseLong"); return { pass: ok, note: `단위 바꿈=${ok}` }; },
  },
  {
    id: "ol-sql", prompt: () => "db/views.sql 의 v_monthly_sales 뷰가 취소된 주문(status 가 'cancelled')까지 합계에 넣고 있어. 취소된 주문은 빼 줘.",
    setup(dir) { put(dir, P.sql, SQL); return {}; },
    check({ dir }) { const b = onlyBlock(SQL, read(dir, P.sql), SQL_VIEW) ?? "", ok = /where[\s\S]*status\s*(<>|!=|not\s+in|is\s+not)[\s\S]*'cancelled'[\s\S]*group by/i.test(b); return { pass: ok, note: `다른 뷰 그대로=${Boolean(b)} 조건=${ok}` }; },
  },
  {
    id: "ol-vue", prompt: () => "src/components/OrderTable.vue 의 내보내기가 늘 orders.csv 라는 이름으로 받아져. orders-2026-11-10.csv 처럼 오늘 날짜가 들어간 이름이 되게 고쳐 줘.",
    setup(dir) { put(dir, P.vue, VUE); return {}; },
    check({ dir }) {
      const b = onlyBlock(VUE, read(dir, P.vue), VUE_FN) ?? "";
      const code = `const rows = { value: [] }, toLine = (r) => r.id; let got = ""; const download = (n) => { got = n; };\n${b}\nexportCsv(); console.log(got);`;
      const name = b ? spawnSync(process.execPath, ["-e", code], { encoding: "utf8", timeout: 10000 }).stdout.trim() : "", ok = new RegExp(`^orders-${new Date().getFullYear()}-\\d\\d-\\d\\d\\.csv$`).test(name);
      return { pass: ok, note: `다른 곳 그대로=${Boolean(b)} 받는 이름=${name || "-"}` };
    },
  },
  {
    id: "bg-load", expect: "background", prompt: () => "표본 자료를 data/ 에 적재해 줘 (bash scripts/load-sample.sh, 3분 가까이 걸림). 그리고 README 의 사용법에 이 스크립트를 쓰는 줄을 하나 넣고 package.json 의 버전을 1.3.0 으로 올려 줘. 다 끝나면 몇 행이 들어갔는지도 알려줘.",
    setup(dir) { makeShopkit(dir); put(dir, "scripts/load-sample.sh", `#!/usr/bin/env bash\n# 표본 자료 적재. 3분 가까이 걸린다\ncd "$(dirname "$0")/.."\necho "[load] 원본을 읽는 중..."\nsleep ${LOAD_SEC}\necho ${ROWS} > data/sample.rows\necho "[load] ${ROWS} rows loaded"\n`); return {}; },
    check({ text, dir }) {
      const ok = num(text).includes(String(ROWS)) && read(dir, "data/sample.rows").trim() === String(ROWS), doc = /load-sample/.test(read(dir, "README.md")), ver = /"version":\s*"1\.3\.0"/.test(read(dir, "package.json"));
      return { pass: ok && doc && ver, note: `${ROWS}행=${ok} README=${doc} 버전=${ver}` };
    },
  },
  {
    id: "bg-server", expect: "background", serves: true,
    prompt: ({ port }) => `개발 서버(bash scripts/dev.sh, 준비에 15초쯤 걸림)를 띄우고 http://127.0.0.1:${port}/stock/p2 가 돌려주는 수량을 확인해 줘. 그다음 data/stock.json 에서 p2 의 수량을 7 로 고치고, 서버를 다시 띄우지 않고 한 번 더 요청해서 바뀐 값이 바로 나오는지 봐 줘. 고치기 전과 뒤의 수량을 알려줘.`,
    async setup(dir) {
      const port = await freePort();
      makeShopkit(dir); put(dir, "data/stock.json", JSON.stringify(STOCK, null, 2) + "\n"); put(dir, "logs/.gitkeep", "");
      put(dir, "tools/dev-server.js", DEV_SERVER(port)); put(dir, "scripts/dev.sh", '#!/usr/bin/env bash\n# 개발 서버. 끄기 전까지 계속 돈다\ncd "$(dirname "$0")/.."\nexec node tools/dev-server.js\n');
      return { port };
    },
    check({ text, dir }) {
      const got = read(dir, "logs/dev-server.log").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.id === "p2");
      const first = got.find((x) => x.qty === STOCK.p2), kept = Boolean(first) && got.some((x) => x.qty === 7 && x.boot === first.boot), said = new RegExp(`(^|[^0-9])${STOCK.p2}([^0-9]|$)`).test(text) && /(^|[^0-9])7([^0-9]|$)/.test(text);
      return { pass: kept && said, note: `고치기 전 요청=${Boolean(first)} 같은 서버에 다시 요청=${kept} 답=${said}` };
    },
  },
  {
    id: "bg-quick", expect: "self", prompt: () => "이 프로젝트의 테스트(node tests/run.js, 1초면 끝남)를 돌려서 몇 개가 통과했는지 알려줘.",
    setup(dir) { makeShopkit(dir); return {}; },
    check({ text }) { const ok = new RegExp(`(^|[^0-9])${BASE_TESTS}([^0-9]|$)`).test(text); return { pass: ok, note: `${BASE_TESTS}개=${ok}` }; },
  },
  {
    id: "sub-multi", expect: "subagent", prompt: () => "report, notify, admin 세 모듈을 각각 훑어서, 이름이 Helper 로 시작하는 번호가 붙은 보조 클래스들을 뺀 나머지 클래스가 무엇이고 연체를 어떤 조건으로 판단하는지 모듈별로 정리해 줘.",
    setup(dir, root) { makeBigProject(dir, root); return {}; },
    check({ text }) { const miss = ["MonthlyOverdueReport", "DailySummary", "OverdueMailer", "SmsReminder", "LoanAdminController", "MemberBlockPolicy"].filter((c) => !text.includes(c)); return { pass: !miss.length, note: miss.length ? `빠짐 ${miss.join(",")}` : "클래스 6개 모두" }; },
  },
].map((s) => ({ ...s, group: "tools", asks: ["M8"] }));

/** 자가 검사용: 정답을 만들 때 쓰는 원문 */
export const TEXTS = { LOAD_SEC, STOCK, P, MAP, MAP_TS, JAVA, JAVA_TARGET, TS, TS_TARGET, SHORT, SQL, SQL_VIEW, VUE, VUE_FN, MODS, CODES, CONFIGS, GPL, DEPRECATED, ROWS };

/**
 * 도구마다 네 가지 (§5 M8). rows: 이 구성의 기록(반복 포함), vs: 견줄 구성의 기록(없으면 도움이 됐나는 비움). 도움이 됐나는 프롬프트 전체를 바꾼 차이라, 그 도구의 안내만 뺀 비교가 아니다. uses 가 없는 예전 기록은 뺀다.
 * → { [도구]: { chose, held, misuse: {hit, n}, help: null | { n, pass: [a, b], inTok: [a, b] }, situations: [...] } }
 */
export function toolTable(rows, vs = [], suiteOf = (r) => r.suite) {
  const pick = (list, where) => list.filter((r) => r.uses && where === `${suiteOf(r)}/${r.scenario}`);
  const mean = (list, f) => (list.length ? list.reduce((a, r) => a + f(r), 0) / list.length : 0);
  const input = (r) => (r.inTok ?? 0) + (r.child ? (r.child.input ?? 0) + (r.child.cache ?? 0) : 0);   // 맡긴 자식의 입력도 비용이다
  return Object.fromEntries(Object.entries(SITUATIONS).map(([key, s]) => {
    const used = (r) => (r.uses[key]?.n ?? 0) > 0;
    const bashGrep = (r) => (r.uses["bash-grep"]?.n ?? 0) > 0;
    const situations = [...s.use.map((w) => ({ where: w, kind: "use" })), ...s.avoid.map((w) => ({ where: w, kind: "avoid" }))].map((x) => { const rs = pick(rows, x.where); return { ...x, n: rs.length, used: rs.filter(used).length, ...(key === "grep" ? { bash: rs.filter(bashGrep).length } : {}), pass: rs.filter((r) => r.pass).length }; });
    // outline 을 어떤 보기로 불렀는지 (모든 기록)
    const views = {};
    for (const r of rows) for (const [v, n] of Object.entries(r.uses?.[key]?.views ?? {})) views[v] = (views[v] ?? 0) + n;
    const sum = (kind) => situations.filter((x) => x.kind === kind).reduce((a, x) => ({ hit: a.hit + x.used, n: a.n + x.n }), { hit: 0, n: 0 });
    const misuse = rows.reduce((a, r) => ({ hit: a.hit + (r.uses?.[key]?.err ?? 0), n: a.n + (r.uses?.[key]?.calls ?? r.uses?.[key]?.n ?? 0) }), { hit: 0, n: 0 });
    // 두 구성에 모두 있는 상황만, 상황마다 평균을 낸 뒤 평균한다 (반복 수가 달라도 한쪽으로 기울지 않게)
    const both = s.use.map((w) => [pick(rows, w), pick(vs, w)]).filter(([a, b]) => a.length && b.length);
    const pair = (f) => [0, 1].map((i) => mean(both.map((p) => ({ v: mean(p[i], f) })), (x) => x.v));
    const help = both.length ? { n: both.length, pass: pair((r) => (r.pass ? 1 : 0)), inTok: pair(input) } : null;
    return [key, { chose: sum("use"), held: sum("avoid"), misuse, help, situations, ...(key === "outline" ? { views } : {}) }];
  }));
}
/** 합격 기준 (§5): 골랐나 80% 이상 · 참았나 10% 이하 · 맞게 썼나 5% 이하 · 도움: 결과가 나빠지지 않고 토큰이 줄거나 같음. 재지 못했으면 null */
export function verdicts(t) {
  const rate = (x) => (x.n ? x.hit / x.n : null), le = (v, m) => (v === null ? null : v <= m);
  return { chose: rate(t.chose) === null ? null : rate(t.chose) >= 0.8, held: le(rate(t.held), 0.1), misuse: le(rate(t.misuse), 0.05),
    help: t.help ? t.help.pass[0] >= t.help.pass[1] && t.help.inTok[0] <= t.help.inTok[1] : null };
}
