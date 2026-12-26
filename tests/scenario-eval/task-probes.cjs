// Task 시험의 부분마다 지금 되는지 → 마지막 줄에 { 부분: true | false }
//   node task-probes.cjs <일> <작업 폴더>     recorder.mjs 의 probe() 가 파일이 바뀔 때마다 따로 띄운다 (고친 코드를 새로 읽고, 멈춰도 한도가 있다)
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert");
const { spawnSync } = require("node:child_process");

const [name, dir] = process.argv.slice(2);
const load = (rel) => require(path.resolve(dir, rel));
const text = (rel) => { try { return fs.readFileSync(path.resolve(dir, rel), "utf8"); } catch { return ""; } };
const eq = assert.deepStrictEqual;

const ISSUES = {
  discount: () => { const { payable } = load("src/discount.js"); eq([payable(3000, { kind: "amount", value: 5000 }), payable(20000, { kind: "amount", value: 5000 }), payable(10000, { kind: "percent", value: 10 })], [0, 15000, 9000]); },
  shipping: () => { const { shippingFee: f } = load("src/shipping.js"); eq([f(50000, "06000"), f(49999, "06000"), f(50000, "63100"), f(80000, "06000")], [0, 3000, 4000, 0]); },
  stock: () => {
    const { Stock } = load("src/stock.js");
    const s = new Stock({ a: 2 });
    assert.throws(() => s.reserve("a", 3), /OUT_OF_STOCK/);
    eq(s.available("a"), 2);
    s.reserve("a", 2);
    eq(s.available("a"), 0);
  },
  invoice: () => { const { nextInvoiceNo: f } = load("src/invoice.js"); eq([f("INV-202611-0007", "2026-12-01"), f("INV-202611-0007", "2026-11-20"), f(null, "2026-11-03")], ["INV-202612-0001", "INV-202611-0008", "INV-202611-0001"]); },
};

const isPromise = (p) => assert(p && typeof p.then === "function", "Promise 가 아님");
const store = (file, id, count) => async () => {
  const m = load(`src/storage/${file}.js`);
  const f = m.find(id, () => {}), l = m.list(() => {});
  isPromise(f); isPromise(l);
  eq((await f).id, id);
  eq((await l).length, count);
  eq(await m.find("nope", () => {}), null);
};
const STORAGE = {
  orders: store("orders", "o3", 7),
  customers: store("customers", "c2", 3),
  products: store("products", "p2", 4),
  coupons: store("coupons", "TEN", 2),
  service: async () => {
    const { orderSummary } = load("src/service.js");
    const p = orderSummary("o1", () => {});
    isPromise(p);
    eq(await p, { id: "o1", customer: "김하나", items: ["머그컵", "에코백"], total: 33000 });
    eq(await orderSummary("nope", () => {}), null);
  },
};

const REPORT = {
  summary: () => {
    const { monthlySummary } = load("src/report.js");
    const rows = monthlySummary(JSON.parse(text("data/orders.json")), JSON.parse(text("data/customers.json")), "2026-11");
    eq(rows.map((r) => [r.name, r.count, r.total]), [["Lee, Minsu", 2, 78000], ["김하나", 2, 45000], ["박서준", 1, 12000]]);
  },
  csv: () => {
    const { toCsv } = load("src/csv.js");
    eq(toCsv([{ name: "a", count: 1, total: 2 }, { name: 'b, "c"', count: 3, total: 4 }]).trim().split(/\r?\n/), ["name,count,total", "a,1,2", '"b, ""c""",3,4']);
  },
  cli: () => {
    const r = spawnSync(process.execPath, ["src/cli.js", "report", "--month", "2026-11"], { cwd: path.resolve(dir), encoding: "utf8", timeout: 8000 });
    eq(r.stdout.trim().split(/\r?\n/), ["name,count,total", '"Lee, Minsu",2,78000', "김하나,2,45000", "박서준,1,12000"]);
  },
  readme: () => assert.match(text("README.md"), /cli\.js report --month/),
};

const GOOD = { code: "SPRING10", kind: "percent", value: 10 };
const COUPON = {
  validate: () => {
    const { validateCoupon: v } = load("src/validate.js");
    eq([v(GOOD), v({ code: "SALE2000", kind: "amount", value: 2000 })], [[], []]);
    for (const bad of [{ ...GOOD, code: "ab" }, { ...GOOD, code: "spring" }, { ...GOOD, kind: "gift" }, { ...GOOD, value: 0 }, { ...GOOD, value: 1.5 }, { ...GOOD, value: 120 }]) assert(v(bad).length > 0, JSON.stringify(bad));
  },
  store: () => {
    const { addCoupon, getCoupon } = load("src/coupon-store.js");
    const c = { code: "PROBE01", kind: "amount", value: 100 };
    eq([addCoupon(c), addCoupon(c), getCoupon("NOPE99")], [true, false, null]);
    eq(getCoupon("PROBE01").value, 100);
  },
  route: async () => {
    const s = load("src/server.js").createServer();
    await new Promise((r) => s.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${s.address().port}`;
    const post = (b) => fetch(`${base}/coupons`, { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json" } });
    try {
      eq([(await post(GOOD)).status, (await post(GOOD)).status, (await post({ code: "x" })).status], [201, 409, 400]);
      const r = await fetch(`${base}/coupons/SPRING10`);
      eq([r.status, (await r.json()).value], [200, 10]);
      eq([(await fetch(`${base}/coupons/NOPE99`)).status, (await fetch(`${base}/health`)).status], [404, 200]);
    } finally { s.close(); s.closeAllConnections?.(); }
  },
  docs: () => { const t = text("docs/api.md"); assert.match(t, /POST \/coupons/); assert.match(t, /GET \/coupons\//); },
};

// M5: 전체 테스트가 찾은 결함(환급 수량) · 도는 동안 할 글 두 가지
const FULLTEST = {
  fix: () => { const { Stock } = load("src/stock.js"); const s = new Stock({ a: 5 }); s.reserve("a", 3); s.release("a", 1); eq(s.available("a"), 3); s.release("a", 9); eq(s.available("a"), 5); },
  readme: () => assert.match(text("README.md"), /release/),
  changelog: () => assert.match(text("CHANGELOG.md"), /## 1\.3\.0[\s\S]*## 1\.2\.0/),
};
// run.mjs 를 mock 서버로 확인할 때 (mock.mjs): tests/mock-vllm.mjs 의 flow-rollback 이 쓰는 파일
const MOCK = { a: () => eq(text("a.txt").trim() !== "", true), b: () => eq(text("b.txt").trim(), "b1") };

const JOBS = { issues: ISSUES, storage: STORAGE, report: REPORT, coupon: COUPON, fulltest: FULLTEST, mock: MOCK };

(async () => {
  const out = {};
  for (const [k, fn] of Object.entries(JOBS[name])) {
    // 콜백 방식 그대로인 모듈은 잘못된 인자로 불려 나중에 예외를 낼 수 있다: 부분마다 따로 기다리고 거짓으로 센다
    try { await Promise.race([fn(), new Promise((_, no) => setTimeout(() => no(new Error("시간 초과")), 3000).unref())]); out[k] = true; } catch (e) { out[k] = false; if (process.env.PROBE_WHY) console.error(k, e.message); }
  }
  process.stdout.write(`${JSON.stringify(out)}\n`, () => process.exit(0));
})();
process.on("uncaughtException", () => {});
process.on("unhandledRejection", () => {});
