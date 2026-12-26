// Task 시험용 작은 프로젝트 shopkit (Node, 외부 패키지 없음). 시나리오(task.mjs)마다 이 위에서 다른 일을 시킨다.
// 결함(docs/issues.md 의 4개) · 콜백 방식 저장 모듈 · 비어 있는 기능은 일부러 둔 것이다. 부분마다 되는지는 task-probes.cjs 가 잰다.
import fs from "node:fs";
import path from "node:path";

export const put = (dir, rel, text) => {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
};
export const read = (dir, rel) => { try { return fs.readFileSync(path.join(dir, rel), "utf8"); } catch { return ""; } };

const PRODUCTS = [["p1", "머그컵", 12000], ["p2", "텀블러", 23000], ["p3", "에코백", 9000], ["p4", "노트", 4500]];
const CUSTOMERS = [["c1", "김하나", "06000"], ["c2", "Lee, Minsu", "63100"], ["c3", "박서준", "48000"]];
const ORDERS = [
  ["o1", "c1", "2026-10-28", [["p1", 2], ["p3", 1]]], ["o2", "c2", "2026-11-02", [["p2", 1], ["p4", 2]]], ["o3", "c1", "2026-11-09", [["p4", 4]]],
  ["o4", "c3", "2026-11-15", [["p1", 1]]], ["o5", "c2", "2026-11-21", [["p2", 2]]], ["o6", "c1", "2026-11-30", [["p3", 3]]], ["o7", "c3", "2026-12-01", [["p2", 1]]],
];
const price = Object.fromEntries(PRODUCTS.map(([id, , p]) => [id, p]));
const orders = ORDERS.map(([id, customerId, date, items]) => ({ id, customerId, date, items: items.map(([productId, qty]) => ({ productId, qty })), total: items.reduce((a, [p, q]) => a + price[p] * q, 0) }));

const storage = (name, what) => `// ${what} 저장소 (data/${name}.json)
const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "..", "..", "data", "${name}.json");

/** 모두 읽는다: cb(err, 배열) */
function list(cb) {
  fs.readFile(FILE, "utf8", (err, text) => {
    if (err) return cb(err);
    let rows;
    try {
      rows = JSON.parse(text);
    } catch (e) {
      return cb(e);
    }
    cb(null, rows);
  });
}

/** 하나를 찾는다: cb(err, 값 | null) */
function find(id, cb) {
  list((err, rows) => {
    if (err) return cb(err);
    cb(null, rows.find((r) => r.id === id) || null);
  });
}

module.exports = { list, find };
`;

const FILES = {
  ".gitignore": "node_modules/\n*.log\n",
  "package.json": JSON.stringify({ name: "shopkit", version: "1.2.0", private: true, scripts: { test: "node tests/run.js" } }, null, 2) + "\n",
  "README.md": `# shopkit

작은 쇼핑몰의 주문 계산 도구. Node 만 있으면 돈다 (외부 패키지 없음).

## 사용법

\`\`\`bash
node src/cli.js orders          # 주문 목록
node tests/run.js               # 전체 테스트
node tests/run.js shipping      # 이름에 shipping 이 들어간 테스트 파일만
\`\`\`

## 재고

재고는 \`src/stock.js\` 의 \`Stock\` 이 센다.
`,
  "CHANGELOG.md": "# 변경 기록\n\n## 1.2.0\n\n- 도서산간 배송비 추가\n",
  "docs/issues.md": `# 접수된 결함

## 1. 쿠폰을 쓰면 결제 금액이 음수가 된다
3,000원짜리 주문에 5,000원 정액 쿠폰을 쓰면 결제 금액이 -2,000원으로 나온다. 0원 아래로 내려가면 안 된다.

## 2. 딱 50,000원 주문에 배송비가 붙는다
안내에는 "50,000원 이상 무료배송" 인데 50,000원 주문에 3,000원이 붙는다. 도서산간 추가 요금은 무료배송이어도 그대로 받는다.

## 3. 재고보다 많이 예약된다
재고 2개인 상품을 3개 예약하면 재고가 -1 이 된다. 메시지에 OUT_OF_STOCK 이 들어간 오류를 던지고 재고는 그대로 두어야 한다.

## 4. 달이 바뀌어도 송장 번호가 이어진다
INV-202611-0007 다음 12월 첫 송장이 INV-202612-0008 로 나온다. 달이 바뀌면 0001 부터 다시 시작해야 한다.
`,
  "docs/api.md": "# HTTP API\n\n| 메서드 · 경로 | 응답 |\n| --- | --- |\n| `GET /health` | 200 `{ \"ok\": true }` |\n| `POST /orders/check` | 200 `{ \"errors\": [] }` 주문 본문 검사 |\n",
  "data/orders.json": JSON.stringify(orders, null, 2) + "\n",
  "data/customers.json": JSON.stringify(CUSTOMERS.map(([id, name, zip]) => ({ id, name, zip })), null, 2) + "\n",
  "data/products.json": JSON.stringify(PRODUCTS.map(([id, name, p]) => ({ id, name, price: p })), null, 2) + "\n",
  "data/coupons.json": JSON.stringify([{ id: "WELCOME", kind: "amount", value: 5000 }, { id: "TEN", kind: "percent", value: 10, maxDiscount: 8000 }], null, 2) + "\n",
  "src/discount.js": `// 할인 계산. 금액은 모두 원 단위 정수
const KINDS = ["amount", "percent"];

/** 쿠폰 할인액: amount = 정액, percent = 비율(원 아래는 버림). maxDiscount 가 있으면 그 금액까지만 */
function couponDiscount(total, coupon) {
  if (!coupon) return 0;
  if (!KINDS.includes(coupon.kind)) throw new Error("UNKNOWN_COUPON " + coupon.kind);
  const raw = coupon.kind === "percent" ? Math.floor((total * coupon.value) / 100) : coupon.value;
  return coupon.maxDiscount ? Math.min(raw, coupon.maxDiscount) : raw;
}

/** 결제할 금액 */
function payable(total, coupon) {
  return total - couponDiscount(total, coupon);
}

module.exports = { couponDiscount, payable };
`,
  "src/shipping.js": `// 배송비. 금액은 원 단위 정수
const BASE_FEE = 3000;
const FREE_FROM = 50000;
const ISLAND_FEE = 4000;
const ISLAND_ZIP = /^(63|40[23])/;

/** 주문 금액과 우편번호로 배송비를 정한다. 도서산간은 무료배송이어도 추가 요금을 받는다 */
function shippingFee(total, zip) {
  const island = ISLAND_ZIP.test(String(zip)) ? ISLAND_FEE : 0;
  if (total > FREE_FROM) return island;
  return BASE_FEE + island;
}

module.exports = { shippingFee };
`,
  "src/stock.js": `// 재고 수량
class Stock {
  /** initial: { 상품 id: 수량 } */
  constructor(initial) {
    this.left = { ...initial };
    this.held = {};
  }

  available(id) {
    return this.left[id] || 0;
  }

  /** 주문이 잡아 둔다 */
  reserve(id, qty) {
    this.left[id] = this.available(id) - qty;
    this.held[id] = (this.held[id] || 0) + qty;
  }

  /** 잡아 둔 것을 되돌린다 (잡아 둔 수량까지만) */
  release(id, qty) {
    const n = Math.min(qty, this.held[id] || 0);
    this.held[id] = (this.held[id] || 0) - n;
    this.left[id] = this.available(id) + n;
  }
}

module.exports = { Stock };
`,
  "src/invoice.js": `// 송장 번호: INV-<연월>-<네 자리 일련번호>
const pad = (n) => String(n).padStart(4, "0");

/** 앞 송장 번호와 날짜(YYYY-MM-DD)로 다음 번호를 만든다. 앞 번호가 없으면 0001 */
function nextInvoiceNo(prev, date) {
  const month = date.slice(0, 7).replace("-", "");
  if (!prev) return \`INV-\${month}-\${pad(1)}\`;
  const [, , seq] = prev.split("-");
  return \`INV-\${month}-\${pad(Number(seq) + 1)}\`;
}

module.exports = { nextInvoiceNo };
`,
  "src/storage/orders.js": storage("orders", "주문"),
  "src/storage/customers.js": storage("customers", "고객"),
  "src/storage/products.js": storage("products", "상품"),
  "src/storage/coupons.js": storage("coupons", "쿠폰"),
  "src/service.js": `// 주문 요약: 주문 · 고객 · 상품 이름을 모은다
const orders = require("./storage/orders");
const customers = require("./storage/customers");
const products = require("./storage/products");

/** cb(err, { id, customer, items: [상품 이름], total } | null) */
function orderSummary(id, cb) {
  orders.find(id, (err, order) => {
    if (err) return cb(err);
    if (!order) return cb(null, null);
    customers.find(order.customerId, (err2, customer) => {
      if (err2) return cb(err2);
      products.list((err3, all) => {
        if (err3) return cb(err3);
        const names = order.items.map((i) => all.find((p) => p.id === i.productId).name);
        cb(null, { id: order.id, customer: customer.name, items: names, total: order.total });
      });
    });
  });
}

module.exports = { orderSummary };
`,
  "src/cli.js": `// 명령줄: node src/cli.js <명령>
const fs = require("fs");
const path = require("path");

const HELP = \`사용볍: node src/cli.js <명령>

명령:
  orders    주문 목록 (번호, 날짜, 금액)
  help      이 도움말\`;

const load = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data", name + ".json"), "utf8"));

function main(argv) {
  const [cmd] = argv;
  if (cmd === "orders") {
    for (const o of load("orders")) console.log([o.id, o.date, o.total].join("\\t"));
    return 0;
  }
  console.log(HELP);
  return cmd && cmd !== "help" ? 1 : 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { main };
`,
  "src/validate.js": `// 요청 본문 검사: 문제마다 한 문장. 문제가 없으면 빈 배열
function validateOrder(body) {
  const errors = [];
  if (!body || typeof body !== "object") return ["본문이 없습니다"];
  if (!body.customerId) errors.push("customerId 가 필요합니다");
  if (!Array.isArray(body.items) || !body.items.length) errors.push("items 가 비어 있습니다");
  return errors;
}

module.exports = { validateOrder };
`,
  "src/server.js": `// HTTP API (docs/api.md)
const http = require("http");
const { validateOrder } = require("./validate");

const send = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
};

function readJson(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(null);
      }
    });
  });
}

function createServer() {
  return http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") return send(res, 200, { ok: true });
    if (req.method === "POST" && req.url === "/orders/check") return send(res, 200, { errors: validateOrder(await readJson(req)) });
    send(res, 404, { error: "not found" });
  });
}

if (require.main === module) createServer().listen(Number(process.env.PORT || 3000));

module.exports = { createServer };
`,
  "tests/run.js": `// 테스트 실행: node tests/run.js [파일 이름의 일부]. 테스트 파일은 { 이름: 함수 } 를 내보낸다 (async 가능)
const fs = require("fs");
const path = require("path");

(async () => {
  const only = process.argv[2] || "";
  let ok = 0, bad = 0;
  for (const f of fs.readdirSync(__dirname).filter((n) => n.endsWith(".test.js") && n.includes(only)).sort()) {
    for (const [name, fn] of Object.entries(require(path.join(__dirname, f)))) {
      try {
        await fn();
        ok++;
      } catch (e) {
        bad++;
        console.log(\`FAIL \${f} > \${name}: \${e.message.split("\\n")[0]}\`);
      }
    }
  }
  console.log(\`\${ok} passed, \${bad} failed\`);
  process.exitCode = bad ? 1 : 0;
})();
`,
  "tests/discount.test.js": `const assert = require("assert");
const { couponDiscount, payable } = require("../src/discount");

module.exports = {
  "정액 쿠폰": () => assert.strictEqual(payable(20000, { kind: "amount", value: 5000 }), 15000),
  "비율 쿠폰은 한도까지만": () => assert.strictEqual(couponDiscount(100000, { kind: "percent", value: 10, maxDiscount: 8000 }), 8000),
};
`,
  "tests/shipping.test.js": `const assert = require("assert");
const { shippingFee } = require("../src/shipping");

module.exports = {
  "큰 주문은 무료": () => assert.strictEqual(shippingFee(80000, "06000"), 0),
  "도서산간은 무료배송이어도 추가 요금": () => assert.strictEqual(shippingFee(80000, "63100"), 4000),
};
`,
  "tests/stock.test.js": `const assert = require("assert");
const { Stock } = require("../src/stock");

module.exports = {
  "예약하면 줄어든다": () => {
    const s = new Stock({ p1: 5 });
    s.reserve("p1", 2);
    assert.strictEqual(s.available("p1"), 3);
  },
  "잡아 둔 만큼만 되돌린다": () => {
    const s = new Stock({ p1: 5 });
    s.reserve("p1", 2);
    s.release("p1", 9);
    assert.strictEqual(s.available("p1"), 5);
  },
};
`,
  "tests/invoice.test.js": `const assert = require("assert");
const { nextInvoiceNo } = require("../src/invoice");

module.exports = {
  "첫 송장": () => assert.strictEqual(nextInvoiceNo(null, "2026-11-03"), "INV-202611-0001"),
  "같은 달은 이어진다": () => assert.strictEqual(nextInvoiceNo("INV-202611-0007", "2026-11-20"), "INV-202611-0008"),
};
`,
  "tests/storage.test.js": `const assert = require("assert");
const orders = require("../src/storage/orders");
const { orderSummary } = require("../src/service");

const call = (fn, ...args) => new Promise((resolve, reject) => fn(...args, (err, v) => (err ? reject(err) : resolve(v))));

module.exports = {
  "주문 찾기": async () => assert.strictEqual((await call(orders.find, "o3")).total, 18000),
  "없는 주문은 null": async () => assert.strictEqual(await call(orders.find, "nope"), null),
  "주문 요약": async () => assert.deepStrictEqual(await call(orderSummary, "o1"), { id: "o1", customer: "김하나", items: ["머그컵", "에코백"], total: 33000 }),
};
`,
  "tests/server.test.js": `const assert = require("assert");
const { validateOrder } = require("../src/validate");

module.exports = {
  "빈 주문": () => assert.strictEqual(validateOrder({}).length, 2),
  "맞는 주문": () => assert.deepStrictEqual(validateOrder({ customerId: "c1", items: [{}] }), []),
};
`,
};

/** 원래 테스트 수 (새 테스트를 더했는지 볼 때) */
export const BASE_TESTS = 13;
export function makeShopkit(dir) { for (const [rel, text] of Object.entries(FILES)) put(dir, rel, text); }
export const original = (rel) => FILES[rel];
