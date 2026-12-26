// 프롬프트 스냅숏: 모델이 읽는 글(agent/SYSTEM.md · agent/AGENTS.md · agent/agents/*.md)을 업데이트가 덮어쓰기 전에 남기고,
// 사용자가 고친 파일은 지키고, 예전 버전으로 되돌릴 수 있게 한다 (docs/system-prompt-spec.md §3 프롬프트 스냅숏 · 인터넷 설정).
//
// 판단 · 해시 · 파일 쓰기는 이 파일 하나에 있다. 설치 TUI (installer/install.mjs) 와 아래 명령줄이 같은 함수를 부른다.
//   node installer/prompt-snapshots.mjs <list|diff|hold|release|restore|network> [인자] [--root <설치 폴더>] [--agent <agent 폴더>]
// 범위는 한 설치의 agent 폴더뿐이다. 외부 npm 패키지 없음. 가져오는 것은 scripts/fs-retry.mjs 와 scripts/render-config.mjs 의 parseEnv 이고, 후자가 installer/secrets.mjs · scripts/llm-connections.mjs 를 함께 불러온다.
// 파일은 바이트로 저장 · 되돌리기 · 견주고, 해시를 낼 때만 UTF-8 로 읽는다 (UTF-8 이 아닌 파일은 고친 파일로 본다).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { renameRetry, writeAtomic } from "../scripts/fs-retry.mjs";
import { parseEnv } from "../scripts/render-config.mjs";

export const SNAP_DIR = "prompt-snapshots";
/** 남기는 스냅숏 수. 붙잡은(hold) 스냅숏은 이 수에 상관없이 지우지 않는다 */
export const KEEP = 5;
const FIXED = ["SYSTEM.md", "AGENTS.md"];
const ROLE_RE = /^agents\/[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;
const ID_RE = /^\d{8}-\d{6}(?:-\d+)?$/;

/** 이 모듈이 다루는 파일 (agent 폴더 기준 상대 경로, / 구분). 다른 경로는 어떤 명령도 건드리지 않는다 */
export const isTarget = (rel) => FIXED.includes(rel) || ROLE_RE.test(rel);

// ------------------------------------------------------------------ 인터넷 설정 (OXY_NETWORK)
/**
 * AGENTS.md 의 네트워크 줄. current = 지금 배포 중인 agent/AGENTS.md 의 줄, template = 새 틀(agent/templates/system-prompt/AGENTS.md)의 줄.
 * 이 줄이 아래 문구와 한 글자도 다르지 않을 때만 설정을 따라 바꾼다 (사용자가 고친 줄은 건드리지 않는다)
 */
export const NETWORK_LINES = {
  current: {
    closed: "- **No internet access.** Never run `npm install`, `pip install`, `curl` to public hosts, or anything that downloads. If a dependency is missing, stop and tell the user.",
    open: "- **Internet access is available.** Package installs (`npm install`, `pip install`) run only after the user confirms. Before any other download, tell the user what will be fetched.",
  },
  template: {
    closed: "- Network: closed. No internet access. Downloads and package installs (`npm install`, `pip install`, curl to public hosts) cannot work: tell the user what is missing.",
    open: "- Network: open. Internet access is available. Package installs (`npm install`, `pip install`) run only after the user confirms. Before any other download, tell the user what will be fetched.",
  },
};
const KNOWN_LINES = new Set(Object.values(NETWORK_LINES).flatMap((s) => Object.values(s)));
/** 네트워크 줄처럼 보이지만 배포한 문구가 아닌 줄 (사용자가 고친 것) */
const NETWORK_LOOKALIKE = /^\s*[-*]\s*(?:\*\*)?(?:Network:|No internet access|Internet access)/i;
const NETWORK_MARK = "@@network@@";

/** `open` 만 열린 네트워크다. 모르는 값 · 빈 값은 `closed` (가드의 oxy-bash-guard.ts 도 같은 규칙) */
export const normNetwork = (v) => (String(v ?? "").trim().toLowerCase() === "open" ? "open" : "closed");

/**
 * 텍스트의 네트워크 줄을 설정(network)에 맞춘다 → { text, status }
 *   status: applied (바꿈) · same (이미 같음) · kept (배포한 문구가 아니라 그대로 둠) · none (그런 줄이 없음)
 */
export function applyNetworkLine(text, network) {
  const want = normNetwork(network);
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const body = lines[i].trimEnd();
    const style = Object.values(NETWORK_LINES).find((s) => body === s.closed || body === s.open);
    if (!style) continue;
    if (body === style[want]) return { text, status: "same" };
    lines[i] = style[want] + (lines[i].endsWith("\r") ? "\r" : "");
    return { text: lines.join("\n"), status: "applied" };
  }
  return { text, status: lines.some((l) => NETWORK_LOOKALIKE.test(l)) ? "kept" : "none" };
}

/**
 * agent/AGENTS.md 의 네트워크 줄을 맞춘다 (없는 파일은 none). 바뀌었을 때만 쓴다.
 * UTF-8 이 아닌 파일은 건드리지 않고 kept, 쓰기가 끝내 실패하면 던지지 않고 failed (업데이트를 실패시키지 않는다)
 */
export function applyNetwork(agentDir, network, { write = writeAtomic } = {}) {
  const file = join(agentDir, "AGENTS.md");
  const bytes = readBytes(file);
  if (bytes === null) return "none";
  const text = decode(bytes);
  if (text === null) return "kept";
  const r = applyNetworkLine(text, network);
  if (r.status !== "applied") return r.status;
  try { write(file, r.text); } catch { return "failed"; }
  return "applied";
}

// ------------------------------------------------------------------ 해시
/** 줄 끝 문자와 네트워크 줄을 지운 모양. 이 줄만 바뀐 파일은 배포한 그대로로 본다 */
export function canon(rel, text) {
  const t = text.replace(/\r\n/g, "\n");
  return rel === "AGENTS.md" ? t.split("\n").map((l) => (KNOWN_LINES.has(l.trimEnd()) ? NETWORK_MARK : l)).join("\n") : t;
}
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
/** 바이트를 UTF-8 글로 (BOM 은 그대로 둔다). UTF-8 이 아니거나 NUL 이 있으면(UTF-16 등) null. 글(string)은 그대로 */
export function decode(x) {
  if (typeof x === "string") return x;
  try { const t = UTF8.decode(x); return t.includes("\0") ? null : t; } catch { return null; }
}
/** 글이나 바이트의 해시. UTF-8 이 아닌 바이트는 원본 바이트로 낸다 (어떤 배포본과도 같을 수 없다) */
export function hashOf(rel, x) {
  const t = decode(x);
  return (t === null ? createHash("sha256").update("bin:").update(x) : createHash("sha256").update(canon(rel, t))).digest("hex");
}
const sameBytes = (a, b) => a === b || (a !== null && b !== null && Buffer.from(a).equals(Buffer.from(b)));

// ------------------------------------------------------------------ 읽기 · 쓰기
const readBytes = (p) => { try { return readFileSync(p); } catch (e) { if (e?.code === "ENOENT") return null; throw e; } };

/** agent 폴더의 대상 파일 → Map(상대 경로 → 바이트) */
export function readTargets(agentDir) {
  const out = new Map();
  for (const rel of FIXED) { const t = readBytes(join(agentDir, rel)); if (t !== null) out.set(rel, t); }
  const dir = join(agentDir, "agents");
  let names = [];
  try { names = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name).sort(); } catch { /* 폴더 없음 */ }
  for (const n of names) {
    const rel = `agents/${n}`;
    if (ROLE_RE.test(rel)) out.set(rel, readFileSync(join(dir, n)));
  }
  return out;
}

const snapRoot = (agentDir) => join(agentDir, SNAP_DIR);
const statePath = (agentDir) => join(snapRoot(agentDir), "state.json");

/** 설치 · 업데이트가 남긴 기록. 없거나 읽을 수 없으면 null (기록 없는 예전 설치본으로 본다) */
export function readState(agentDir) {
  try {
    const s = JSON.parse(readFileSync(statePath(agentDir), "utf8"));
    return s && typeof s === "object" && s.shipped && typeof s.shipped === "object" ? { holds: {}, ...s } : null;
  } catch { return null; }
}

function writeState(agentDir, state) {
  mkdirSync(snapRoot(agentDir), { recursive: true });
  writeAtomic(statePath(agentDir), JSON.stringify(state, null, 2) + "\n");
}

function writeFileAtomic(file, bytes) {
  mkdirSync(dirname(file), { recursive: true });
  writeAtomic(file, bytes);
}

// ------------------------------------------------------------------ 판단
/**
 * 파일 하나의 업데이트 동작 (순수 함수).
 *   cur: 설치된 내용(글 또는 바이트) | null · nw: 새 번들의 내용 | null · rec: 배포본 해시 기록 | undefined
 *   held: 예전 버전으로 붙잡힘 · legacy: 기록(state.json)이 없는 설치 · frame: 마지막 번들에 SYSTEM.md 가 있었음
 *   bundleHasSystem: 이 번들에 agent/SYSTEM.md 가 있음
 * → { action, incoming, notice, dropRecord }
 *   action: add · replace · remove · keep · keep-deleted · current · none
 *   incoming: 새 버전을 스냅숏에 넣는다 (파일은 그대로 둔다)
 */
export function classify({ rel, cur, nw, rec, held = false, legacy = false, frame = false, bundleHasSystem = false }) {
  const h = (t) => hashOf(rel, t);
  if (held) return { action: nw === null ? "none" : "keep", incoming: nw !== null && (cur === null || h(cur) !== h(nw)), notice: "held", held: true };
  if (nw === null) {
    if (cur === null) return { action: "none", dropRecord: true };
    if (rec === undefined) return { action: "none" };                        // 사용자가 더한 파일
    if (h(cur) === rec) return { action: "remove", notice: "removed" };       // 새 버전에서 빠진 배포 파일
    return { action: "keep", dropRecord: true, notice: "kept-removed" };      // 고친 파일은 지키고 더는 배포본이 아닌 것으로 본다
  }
  if (cur === null) {
    if (rec === undefined || legacy) return { action: "add" };
    return { action: "keep-deleted", incoming: true, notice: "kept-deleted" }; // 사용자가 지운 파일은 되살리지 않는다
  }
  // UTF-8 이 아닌 파일 (CP949 · UTF-16) 은 사용자가 만든 것이다: 기록이 없는 예전 설치에서도 바꾸지 않는다
  if (decode(cur) === null) return { action: "keep", incoming: true, notice: "kept-edited" };
  if (h(cur) === h(nw)) return { action: "current" };
  if (rel === "AGENTS.md" && bundleHasSystem) {
    // 새 틀로 처음 바뀔 때 한 번만 바꾼다 (예전 원칙이 SYSTEM.md 와 어긋나므로). 그 뒤로는 이 PC 의 파일이라 늘 그대로 둔다
    if (!frame || legacy) return { action: "replace", notice: rec !== undefined && h(cur) === rec ? undefined : "frame-replaced" };
    return { action: "keep", incoming: true, notice: "kept-agents" };
  }
  if (legacy) return { action: "replace", notice: "legacy-replaced" };       // 고쳤는지 알 수 없으므로 한 번만 스냅숏을 남기고 바꾼다
  if (rec === undefined) return { action: "keep", incoming: true, notice: "kept-edited" };
  if (h(cur) === rec) return { action: "replace" };
  return { action: "keep", incoming: true, notice: "kept-edited" };
}

// ------------------------------------------------------------------ 스냅숏
const pad = (n) => String(n).padStart(2, "0");
function newId(agentDir, now) {
  const d = now;
  const base = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
  let id = base;
  for (let n = 2; existsSync(join(snapRoot(agentDir), id)); n++) id = `${base}-${n}`;
  return id;
}

/** 스냅숏 id 목록 (오래된 것부터) */
function snapshotIds(agentDir) {
  try { return readdirSync(snapRoot(agentDir), { withFileTypes: true }).filter((e) => e.isDirectory() && ID_RE.test(e.name)).map((e) => e.name).sort(); } catch { return []; }
}

export function readSnapshot(agentDir, id) {
  if (!ID_RE.test(id)) throw new Error(`스냅숏 이름이 올바르지 않습니다: ${id}`);
  try { return JSON.parse(readFileSync(join(snapRoot(agentDir), id, "snapshot.json"), "utf8")); } catch {
    throw new Error(`스냅숏을 찾을 수 없습니다: ${id} (목록: prompt-snapshots.mjs list)`);
  }
}

/**
 * 지금 파일(cur)을 스냅숏으로 남기고 id 를 돌려준다. incoming(새 번들의 내용)이 있으면 함께 넣는다.
 * 폴더는 .tmp-<id> 에 다 쓴 뒤 이름을 바꿔 놓으므로 중간에 끊겨도 반쪽 스냅숏은 목록에 나오지 않는다.
 * 맨 마지막 스냅숏과 내용이 같으면 새로 만들지 않고 그 id 를 쓴다 (이어서 설치할 때 같은 스냅숏이 쌓이지 않게)
 */
function writeSnapshot(agentDir, { reason, now, cur, state, incoming = new Map(), actions = {}, notices = [], from = null, to = null }) {
  const files = {};
  for (const [rel, t] of cur) files[rel] = { hash: hashOf(rel, t), shipped: state?.shipped?.[rel] ?? null, action: actions[rel] ?? null };
  const inc = Object.fromEntries([...incoming].map(([rel, t]) => [rel, hashOf(rel, t)]));
  const sig = createHash("sha256").update(JSON.stringify({ files: Object.entries(files).map(([k, v]) => [k, v.hash, v.shipped]), inc, to })).digest("hex");
  const last = snapshotIds(agentDir).at(-1);
  if (last) { try { if (readSnapshot(agentDir, last).sig === sig) return last; } catch { /* 새로 만든다 */ } }
  const id = newId(agentDir, now);
  const tmp = join(snapRoot(agentDir), `.tmp-${id}`);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  for (const [rel, t] of cur) writeFileAtomic(join(tmp, rel), t);
  for (const [rel, t] of incoming) writeFileAtomic(join(tmp, "incoming", rel), t);
  writeFileSync(join(tmp, "snapshot.json"), JSON.stringify({ id, createdAt: now.toISOString(), reason, from, to, sig, files, incoming: Object.keys(inc), notices }, null, 2) + "\n");
  renameRetry(tmp, join(snapRoot(agentDir), id));
  return id;
}

/** 지우기: 다른 프로그램이 잡고 있으면 잠깐 쉬며 다시 시도한다 (Windows) */
const rmRetry = (p) => rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });

/**
 * 오래된 스냅숏을 지운다: 최근 KEEP 개는 남기고, 붙잡은 스냅숏은 지우지 않는다. 끊긴 임시 폴더도 지운다.
 * 지우지 못한 것은 던지지 않고 목록으로 돌려준다 (정리는 업데이트를 실패시키지 않는다)
 */
export function prune(agentDir, keep = KEEP, { rm = rmRetry } = {}) {
  const held = new Set(Object.values(readState(agentDir)?.holds ?? {}));
  const ids = snapshotIds(agentDir);
  const failed = [];
  const drop = (name) => { try { rm(join(snapRoot(agentDir), name)); } catch { failed.push(name); } };
  for (const id of ids.slice(0, Math.max(0, ids.length - keep))) if (!held.has(id)) drop(id);
  try {
    for (const e of readdirSync(snapRoot(agentDir), { withFileTypes: true })) if (e.isDirectory() && e.name.startsWith(".tmp-")) drop(e.name);
  } catch { /* 폴더 없음 */ }
  return failed;
}

// ------------------------------------------------------------------ 설치 · 업데이트
/**
 * 복사하기 전에 부른다: 번들과 설치 폴더를 견주어 파일마다 동작을 정하고, 바뀌는 것이 있으면 스냅숏을 먼저 남긴다.
 * 이 단계는 설치 폴더의 프롬프트 파일을 바꾸지 않는다. 복사가 실패하면 commit 을 부르지 않으면 된다.
 */
export function prepare({ bundleRoot, installRoot, now = new Date(), fromVersion = null, toVersion = null }) {
  const bAgent = join(bundleRoot, "agent"), dAgent = join(installRoot, "agent");
  const nw = readTargets(bAgent), cur = readTargets(dAgent);
  const state = readState(dAgent);
  const legacy = state === null;
  const bundleHasSystem = nw.has("SYSTEM.md");
  const rels = [...new Set([...nw.keys(), ...cur.keys(), ...Object.keys(state?.shipped ?? {})])].filter(isTarget).sort();
  const plan = {};
  for (const rel of rels) {
    plan[rel] = classify({
      rel, cur: cur.get(rel) ?? null, nw: nw.get(rel) ?? null, rec: state?.shipped?.[rel],
      held: Boolean(state?.holds?.[rel]), legacy, frame: Boolean(state?.frame), bundleHasSystem,
    });
  }
  const worth = Object.values(plan).some((p) => ["replace", "remove", "keep-deleted"].includes(p.action) || p.incoming);
  let snapshotId = null;
  if (worth) {
    const incoming = new Map(rels.filter((r) => plan[r].incoming && nw.has(r)).map((r) => [r, nw.get(r)]));
    const actions = Object.fromEntries(rels.map((r) => [r, plan[r].action]));
    const notices = rels.filter((r) => plan[r].notice).map((r) => ({ file: r, notice: plan[r].notice }));
    snapshotId = writeSnapshot(dAgent, { reason: "update", now, cur, state, incoming, actions, notices, from: state?.bundleVersion ?? fromVersion, to: toVersion });
  }
  return { dAgent, plan, nw, cur, state, legacy, bundleHasSystem, snapshotId, toVersion };
}

/**
 * 복사가 끝난 뒤에 부른다: 정한 동작을 파일마다 임시 파일 + 이름 바꾸기로 적용하고, 배포본 해시를 기록한다 (기록은 맨 마지막).
 * 중간에 끊겨도 사용자 파일은 그대로이거나 완전한 새 파일이다. 다시 실행하면 이미 바뀐 파일은 `current` 로 넘어간다.
 * prepare 뒤에 사용자가 고친 파일은 덮어쓰지 않고(changed-meanwhile), 지우거나 정리하지 못한 것은 던지지 않고 알림(remove-failed · prune-failed)으로 남긴다.
 * → { snapshot, added, replaced, removed, kept: [{file, notice}], legacy }
 */
export function commit(job, { rm = rmRetry } = {}) {
  const { dAgent, plan, nw, state, snapshotId } = job;
  const shipped = { ...(state?.shipped ?? {}) };
  const out = { snapshot: snapshotId, added: [], replaced: [], removed: [], kept: [], legacy: job.legacy };
  for (const [rel, p] of Object.entries(plan)) {
    const file = join(dAgent, rel);
    const newHash = nw.has(rel) ? hashOf(rel, nw.get(rel)) : null;
    if (["add", "replace", "remove"].includes(p.action) && !sameBytes(readBytes(file), job.cur.get(rel) ?? null)) {
      out.kept.push({ file: rel, notice: "changed-meanwhile" });
      if (newHash) shipped[rel] = newHash; else delete shipped[rel];
      continue;
    }
    switch (p.action) {
      case "add": writeFileAtomic(file, nw.get(rel)); out.added.push(rel); shipped[rel] = newHash; break;
      case "replace": writeFileAtomic(file, nw.get(rel)); out.replaced.push(rel); shipped[rel] = newHash; if (p.notice) out.kept.push({ file: rel, notice: p.notice }); break;
      case "remove":
        try { rm(file); } catch { out.kept.push({ file: rel, notice: "remove-failed" }); break; }  // 기록은 남겨 다음 업데이트가 다시 시도한다
        out.removed.push(rel); delete shipped[rel]; break;
      case "current": shipped[rel] = newHash; break;
      case "keep": case "keep-deleted":
        if (p.notice) out.kept.push({ file: rel, notice: p.notice });
        if (p.dropRecord) delete shipped[rel]; else if (!p.held && newHash) shipped[rel] = newHash;
        break;
      default: if (p.dropRecord) delete shipped[rel];
    }
  }
  writeState(dAgent, { version: 1, bundleVersion: job.toVersion ?? state?.bundleVersion ?? null, frame: job.bundleHasSystem, shipped, holds: state?.holds ?? {} });
  if (prune(dAgent, KEEP, { rm }).length) out.kept.push({ file: SNAP_DIR, notice: "prune-failed" });
  return out;
}

/** 번들 폴더 자신에 설치한 경우 (복사 없음): 지금 파일을 배포본으로 기록만 한다. 이미 기록이 있으면 그대로 둔다 */
export function recordInPlace({ installRoot, version = null }) {
  const dAgent = join(installRoot, "agent");
  if (readState(dAgent)) return false;
  const cur = readTargets(dAgent);
  writeState(dAgent, { version: 1, bundleVersion: version, frame: cur.has("SYSTEM.md"), shipped: Object.fromEntries([...cur].map(([rel, t]) => [rel, hashOf(rel, t)])), holds: {} });
  return true;
}

// ------------------------------------------------------------------ 목록 · 비교 · 붙잡기 · 되돌리기
export function list(agentDir) {
  const holds = readState(agentDir)?.holds ?? {};
  return snapshotIds(agentDir).reverse().map((id) => {
    let s = {};
    try { s = readSnapshot(agentDir, id); } catch { /* 깨진 스냅숏도 이름은 보인다 */ }
    const act = Object.values(s.files ?? {}).map((f) => f.action);
    return {
      id, createdAt: s.createdAt ?? null, reason: s.reason ?? null, from: s.from ?? null, to: s.to ?? null,
      files: Object.keys(s.files ?? {}).length, replaced: act.filter((a) => a === "replace" || a === "remove").length,
      kept: (s.notices ?? []).filter((n) => n.notice.startsWith("kept")).length, incoming: s.incoming ?? [],
      held: Object.entries(holds).filter(([, v]) => v === id).map(([k]) => k),
    };
  });
}

/** 줄 단위 차이 (LCS). 같은 줄이 길게 이어지면 앞뒤 2줄만 보인다 */
export function lineDiff(a, b, labelA = "a", labelB = "b") {
  const x = a.replace(/\r\n/g, "\n").split("\n"), y = b.replace(/\r\n/g, "\n").split("\n");
  const dp = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const ops = [];
  let i = 0, j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { ops.push([" ", x[i]]); i++; j++; }
    else if (j < y.length && (i === x.length || dp[i][j + 1] >= dp[i + 1][j])) { ops.push(["+", y[j]]); j++; }
    else { ops.push(["-", x[i]]); i++; }
  }
  if (!ops.some(([k]) => k !== " ")) return "";
  const show = ops.map(([k], n) => k !== " " || ops.slice(Math.max(0, n - 2), n + 3).some(([q]) => q !== " "));
  const lines = [`--- ${labelA}`, `+++ ${labelB}`];
  let gap = false;
  ops.forEach(([k, t], n) => { if (show[n]) { if (gap) lines.push("…"); lines.push(`${k}${t}`); gap = false; } else gap = true; });
  return lines.join("\n");
}

/**
 * 스냅숏(없으면 가장 최근)과 지금 파일의 차이. incoming 이면 스냅숏에 들어 있는 새 버전과 견준다.
 * → [{ file, state: same|changed|missing|new, diff }]
 */
export function diffSnapshot(agentDir, { id, file = null, incoming = false } = {}) {
  const sid = id ?? snapshotIds(agentDir).at(-1);
  if (!sid) throw new Error("스냅숏이 없습니다");
  const snap = readSnapshot(agentDir, sid);
  const base = incoming ? join(snapRoot(agentDir), sid, "incoming") : join(snapRoot(agentDir), sid);
  const names = incoming ? snap.incoming ?? [] : Object.keys(snap.files ?? {});
  if (file !== null && !isTarget(file)) throw new Error(`대상 파일이 아닙니다: ${file} (SYSTEM.md · AGENTS.md · agents/<이름>.md)`);
  const rels = file === null ? names : [file];
  return rels.map((rel) => {
    const old = readBytes(join(base, rel)), now = readBytes(join(agentDir, rel));
    if (old === null) return { file: rel, state: "new", diff: "" };
    if (now === null) return { file: rel, state: "missing", diff: "" };
    if (sameBytes(old, now)) return { file: rel, state: "same", diff: "" };
    const [a, b] = [decode(old), decode(now)];
    if (a === null || b === null) return { file: rel, state: "changed", diff: `${rel}: UTF-8 이 아닌 파일이라 줄 단위 차이는 보이지 않습니다` };
    const d = lineDiff(a, b, `${incoming ? "새 버전" : "스냅숏"} ${sid}/${rel}`, `지금 ${rel}`);
    return { file: rel, state: d ? "changed" : "same", diff: d };
  });
}

/** 한 파일을 스냅숏의 내용으로 되돌려 붙잡는다 (hold). 바꾸기 전에 지금 상태를 스냅숏으로 남긴다. 그 스냅숏은 지우지 않는다 */
export function hold(agentDir, id, file, { now = new Date() } = {}) {
  if (!isTarget(file)) throw new Error(`대상 파일이 아닙니다: ${file} (SYSTEM.md · AGENTS.md · agents/<이름>.md)`);
  const snap = readSnapshot(agentDir, id);
  const text = readBytes(join(snapRoot(agentDir), id, file));
  if (!snap.files?.[file] || text === null) throw new Error(`스냅숏 ${id} 에 ${file} 파일이 없습니다`);
  const state = readState(agentDir) ?? { version: 1, bundleVersion: null, frame: false, shipped: {}, holds: {} };
  const before = writeSnapshot(agentDir, { reason: "hold", now, cur: readTargets(agentDir), state });
  writeFileAtomic(join(agentDir, file), text);
  if (snap.files[file].shipped) state.shipped[file] = snap.files[file].shipped; else delete state.shipped[file];
  state.holds[file] = id;
  writeState(agentDir, state);
  prune(agentDir);
  return { before };
}

/** 붙잡기를 놓는다. 파일은 그대로 두고, 다음 업데이트부터 해시로 판단한다 */
export function release(agentDir, file) {
  if (!isTarget(file)) throw new Error(`대상 파일이 아닙니다: ${file} (SYSTEM.md · AGENTS.md · agents/<이름>.md)`);
  const state = readState(agentDir);
  if (!state?.holds?.[file]) throw new Error(`붙잡은 파일이 아닙니다: ${file}`);
  delete state.holds[file];
  writeState(agentDir, state);
  prune(agentDir);
}

/**
 * 스냅숏의 모든 파일을 되돌린다. 먼저 지금 상태를 스냅숏으로 남긴다.
 * 스냅숏에 없는 파일(그 뒤에 더한 역할 파일)은 지우지 않는다. 되돌린 파일의 붙잡기는 놓는다.
 */
export function restore(agentDir, id, { now = new Date() } = {}) {
  const snap = readSnapshot(agentDir, id);
  const state = readState(agentDir) ?? { version: 1, bundleVersion: null, frame: false, shipped: {}, holds: {} };
  const cur = readTargets(agentDir);
  const before = writeSnapshot(agentDir, { reason: "restore", now, cur, state });
  const restored = [];
  for (const rel of Object.keys(snap.files ?? {})) {
    const text = readBytes(join(snapRoot(agentDir), id, rel));
    if (text === null || !isTarget(rel)) continue;
    if (!sameBytes(cur.get(rel) ?? null, text)) { writeFileAtomic(join(agentDir, rel), text); restored.push(rel); }
    if (snap.files[rel].shipped) state.shipped[rel] = snap.files[rel].shipped; else delete state.shipped[rel];
    delete state.holds[rel];
  }
  writeState(agentDir, state);
  prune(agentDir);
  return { before, restored };
}

// ------------------------------------------------------------------ 명령줄
const NOTICE_TEXT = {
  "legacy-replaced": "기록이 없는 예전 설치라 지금 파일을 스냅숏에 남기고 새 버전으로 바꿨습니다",
  "frame-replaced": "새 틀로 바꾸면서 고쳐 둔 파일을 스냅숏에 남겼습니다",
  "kept-edited": "고친 파일이라 그대로 두고 새 버전은 스냅숏에 넣었습니다",
  "kept-agents": "이 PC 의 파일이라 그대로 두고 새 버전은 스냅숏에 넣었습니다",
  "kept-deleted": "지운 파일이라 되살리지 않고 새 버전은 스냅숏에 넣었습니다",
  "kept-removed": "새 버전에서 빠졌지만 고친 파일이라 그대로 둡니다",
  held: "붙잡은 파일이라 그대로 두고 새 버전은 스냅숏에 넣었습니다",
  removed: "새 버전에서 빠져 지웠습니다",
  "changed-meanwhile": "복사하는 사이에 고친 파일이라 그대로 두었습니다",
  "remove-failed": "새 버전에서 빠졌지만 지우지 못해 그대로 둡니다 (다음 업데이트에서 다시 시도합니다)",
  "prune-failed": "오래된 스냅숏을 지우지 못했습니다 (다음 업데이트에서 다시 시도합니다)",
};
export const describeNotice = (n) => NOTICE_TEXT[n] ?? n;

/** network 명령의 결과가 실패(failed)면 종료 코드 1 과 오류 출력(stderr), 아니면 0 과 일반 출력 */
export const networkExit = (status) => (status === "failed" ? { code: 1, stream: "err" } : { code: 0, stream: "out" });

const NETWORK_TEXT = {
  applied: "AGENTS.md 의 네트워크 줄을 설정에 맞췄습니다",
  same: "AGENTS.md 의 네트워크 줄이 이미 설정과 같습니다",
  kept: "AGENTS.md 의 네트워크 줄을 고쳐 두었으므로 그대로 둡니다 (설정과 다를 수 있습니다)",
  none: "AGENTS.md 에 네트워크 줄이 없어 건드리지 않았습니다",
  failed: "AGENTS.md 의 네트워크 줄을 쓰지 못했습니다 (다른 프로그램이 파일을 잡고 있을 수 있습니다. 닫은 뒤 just configure 를 다시 실행하세요)",
};

/** agent 폴더의 oxy.env 에서 OXY_NETWORK (셸이 source 하는 것과 같이 export · 뒤의 주석 · 따옴표를 읽는다) */
function envNetwork(agentDir) {
  const bytes = readBytes(join(agentDir, "oxy.env"));
  return bytes === null ? undefined : parseEnv(bytes.toString("utf8")).OXY_NETWORK;
}

const USAGE = `usage: prompt-snapshots.mjs <명령> [인자] [--root <설치 폴더>] [--agent <agent 폴더>]
  list [--json]                       스냅숏 목록 (최근 것부터)
  diff [<id>] [<파일>] [--incoming]   스냅숏(기본: 가장 최근)과 지금 파일의 차이. --incoming 은 스냅숏에 넣어 둔 새 버전과 비교
  hold <id> <파일> [--yes]            한 파일을 그 스냅숏의 내용으로 되돌려 붙잡는다 (업데이트가 건드리지 않는다)
  release <파일> [--yes]              붙잡기를 놓는다
  restore <id> [--yes] [--dry-run]    스냅숏의 모든 파일로 되돌린다 (먼저 지금 상태를 스냅숏으로 남긴다)
  network [--value closed|open]       AGENTS.md 의 네트워크 줄을 OXY_NETWORK (agent/oxy.env) 에 맞춘다
  <파일> 은 SYSTEM.md · AGENTS.md · agents/<이름>.md 만 된다`;

async function confirm(question) {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const a = await new Promise((r) => rl.question(`${question} (y/N) `, r));
  rl.close();
  return /^y(es)?$/i.test(a.trim());
}

async function main(argv) {
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const flag = (k) => argv.includes(k);
  const valueFlags = new Set(["--root", "--agent", "--value"]);
  const pos = argv.filter((a, i) => !a.startsWith("--") && !valueFlags.has(argv[i - 1]));
  const [cmd, ...args] = pos;
  for (const k of valueFlags) {
    const i = argv.indexOf(k);
    if (i >= 0 && (argv[i + 1] === undefined || argv[i + 1].startsWith("--"))) { console.error(`[fail] ${k} 에 값이 필요합니다`); console.error(USAGE); return 2; }
  }
  const root = resolve(opt("--root") ?? join(dirname(fileURLToPath(import.meta.url)), ".."));
  const agent = resolve(opt("--agent") ?? join(root, "agent"));
  const out = (s) => process.stdout.write(`${s}\n`);
  const usage = () => { console.error(USAGE); return 2; };
  const need = async (what) => {
    if (flag("--yes")) return true;
    if (!process.stdin.isTTY) throw new Error(`${what}: 확인할 수 없는 환경입니다. 진행하려면 --yes 를 붙이세요`);
    return confirm(`${what} 계속할까요?`);
  };

  switch (cmd) {
    case "list": {
      const rows = list(agent);
      if (flag("--json")) { out(JSON.stringify(rows, null, 2)); return 0; }
      if (!rows.length) { out("스냅숏이 없습니다"); return 0; }
      for (const r of rows) {
        out([r.id, r.reason ?? "?", `${r.from ?? "?"} 에서 ${r.to ?? "?"}`, `교체 ${r.replaced}`, `유지 ${r.kept}`, r.held.length ? `붙잡음: ${r.held.join(", ")}` : ""].filter(Boolean).join("  "));
      }
      return 0;
    }
    case "diff": {
      if (args.length > 2) return usage();
      const [a, b] = args;
      const id = a && ID_RE.test(a) ? a : undefined;
      const file = id ? b : a;
      const res = diffSnapshot(agent, { id, file: file ?? null, incoming: flag("--incoming") });
      for (const r of res) out(r.state === "changed" ? r.diff : `${r.file}: ${{ same: "같음", missing: "지금 없음", new: "스냅숏에 없음" }[r.state]}`);
      return 0;
    }
    case "hold": {
      if (args.length !== 2) return usage();
      if (!(await need(`${args[1]} 파일을 스냅숏 ${args[0]} 의 내용으로 바꿔 붙잡습니다.`))) return 1;
      const r = hold(agent, args[0], args[1]);
      out(`붙잡았습니다: ${args[1]} ← ${args[0]} (이전 상태: 스냅숏 ${r.before})`);
      return 0;
    }
    case "release": {
      if (args.length !== 1) return usage();
      if (!(await need(`${args[0]} 의 붙잡기를 놓습니다.`))) return 1;
      release(agent, args[0]);
      out(`놓았습니다: ${args[0]} (파일은 그대로, 다음 업데이트부터 배포본과 비교합니다)`);
      return 0;
    }
    case "restore": {
      if (args.length !== 1) return usage();
      const snap = readSnapshot(agent, args[0]);
      if (flag("--dry-run")) {
        for (const rel of Object.keys(snap.files ?? {})) {
          const same = sameBytes(readBytes(join(snapRoot(agent), args[0], rel)), readBytes(join(agent, rel)));
          out(`${same ? "같음  " : "바뀜  "}${rel}`);
        }
        return 0;
      }
      if (!(await need(`스냅숏 ${args[0]} 의 파일로 되돌립니다. 지금 상태는 먼저 스냅숏으로 남깁니다.`))) return 1;
      const r = restore(agent, args[0]);
      const net = applyNetwork(agent, envNetwork(agent));
      out(`되돌렸습니다: ${r.restored.length ? r.restored.join(", ") : "바뀐 파일 없음"} (이전 상태: 스냅숏 ${r.before})`);
      if (net === "kept") out(NETWORK_TEXT.kept);
      if (net === "failed") console.error(`[fail] ${NETWORK_TEXT.failed}`);
      return 0;
    }
    case "network": {
      const value = opt("--value") ?? envNetwork(agent);
      const status = applyNetwork(agent, value);
      const msg = `${NETWORK_TEXT[status]} (OXY_NETWORK=${normNetwork(value)})`;
      const { code, stream } = networkExit(status);
      if (stream === "err") console.error(`[fail] ${msg}`); else out(msg);
      return code;
    }
    default: return usage();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try { process.exitCode = await main(process.argv.slice(2)); } catch (e) {
    console.error(`[fail] ${e.message}`);
    process.exitCode = 1;
  }
}
