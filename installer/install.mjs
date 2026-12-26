// oxygen-pi-system 설치 TUI. 번들에 포함된 Node 로 실행한다 (install.cmd / install.sh).
//   node installer/install.mjs [--sandbox <dir>]
//   --sandbox: 레지스트리(PATH)·바탕화면·AppData 대신 지정 폴더에만 기록 (테스트용)
// 화면 문구·배치 규칙: docs/tui-spec.md
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BACK, UI, c, errorBlock, padDisplay, rail, wrapText } from "./tui.mjs";
import {
  bundleKind, bundleProblem, checkZipSha, cleanupOldUpdates, extractBundle, latestBundleZip, readPatchNotes, versionNote, writeHandoff,
} from "./update-bundle.mjs";
import { SHELL_NAMES, WT_PROFILE_NAME, createSystem, normShell } from "./system.mjs";
import { loadConnections } from "./connections.mjs";
import { deleteSecret, getSecret, hasSecret, setSecret } from "./secrets.mjs";
import { RATE_LIMITED_TPM, closestThinking, endpointPreset, mergeConnection, needsWorkspace, normalizeBaseUrl, sortWorkspaces } from "./llm-edit.mjs";
import {
  ID_RE, LLM_KINDS, MODEL_FAMILIES, VLLM_EXTRA_PARAMS, WORKSPACE_RE, catalogModels, detectFamily, findConnection, listModels, listWorkspaces, loadLlm,
  migrateAgentDir, saveLlm, secretKey, thinkingChoices,
} from "../scripts/llm-connections.mjs";
import {
  CATALOG, GROUPS, MULTIPLEXERS, OPTIONAL, browserChoices, checkArchive, findArchives, hasComponent, installOptional, isInstalled, readLock, syncSkills,
} from "./components.mjs";
import * as prompts from "./prompt-snapshots.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argSandbox = (() => { const i = process.argv.indexOf("--sandbox"); return i > 0 ? resolve(process.argv[i + 1]) : null; })();
const sys = createSystem({ root: ROOT, sandbox: argSandbox ?? process.env.OXY_INSTALLER_SANDBOX ?? null });
const VERSION = sys.version();
const ui = new UI();
ui.version = VERSION;
ui.setFrame({ right: sys.sandbox ? "[sandbox]" : "" });
const { parseEnv, mergeEnv, renderConfig } = await import(pathToFileURL(join(ROOT, "scripts", "render-config.mjs")).href);

const ok = (s) => `${c.green("✓")} ${s}`;
const warnMark = (s) => `${c.yellow("!")} ${s}`;
const num = (n) => Number(n).toLocaleString("en-US");
const INTEGRATION_NAMES = { path: "PATH", wt: "Windows Terminal 프로필", shortcut: "바탕화면 바로가기" };

// ------------------------------------------------------------------ 단계 표시
// 단계 줄에는 짧은 이름, 헤더·좁은 폭·줄 입력 모드에는 긴 이름 (§11.2)
const STEP_SHORT = ["점검", "폴더", "구성요소", "LLM", "모델", "GitLab", "바로가기", "확인"];
const STEP_LONG = ["환경 점검", "설치 폴더", "구성요소", "LLM 연결", "모델", "GitLab 연결", "PATH·바로가기", "확인"];
const RECONF_SHORT = ["구성요소", "LLM", "모델", "GitLab", "바로가기", "확인"];
const RECONF_LONG = ["구성요소", "LLM 연결", "모델", "GitLab 연결", "PATH·바로가기", "확인"];

function setFrame(stepIndex = null, names = STEP_SHORT, longNames = STEP_LONG, title = "설치") {
  ui.setFrame(stepIndex === null ? { path: [title].flat() } : { steps: names, longSteps: longNames, current: stepIndex, title });
}
/** 단계를 모두 지난 뒤의 위치 표시: 작업하는 중(`설치 중`)과 마친 뒤(`설치 완료`) */
function setStage(names, longNames, title, stage, finished = false) {
  ui.setFrame({ steps: names, longSteps: longNames, current: names.length, title, stage, finished });
}
const NOTHING_CHANGED = "중단되었습니다. 변경된 내용은 없습니다.";

/** 단계 배열을 순서대로 실행. 단계가 BACK 을 돌려주면 이전 단계로 */
/** backExits: 첫 단계에서 Esc(이전)를 누르면 흐름을 빠져나간다 (다시 설정에서 메뉴로 돌아가기) */
async function runSteps(steps, state, frame, { backExits = false } = {}) {
  let i = 0;
  ui.interruptNote = () => NOTHING_CHANGED;
  // 단계 흐름 안에서 Enter 는 "다음" (행동을 선택하는 화면은 화면마다 "선택" 으로 지정한다)
  ui.enterLabel = "다음";
  try {
    while (i < steps.length) {
      setFrame(i, ...frame);
      const r = await steps[i](state);
      if (r === BACK && i === 0 && backExits) return false;
      if (r === BACK) i = Math.max(0, i - 1);
      else if (r === "cancel") return false;
      else i++;
    }
    return true;
  } finally { ui.enterLabel = null; }
}

// ------------------------------------------------------------------ 단계: 환경 점검
async function stepCheck(state) {
  ui.screen(`  ${c.bold("환경을 점검하는 중입니다")}\n`);
  let java;
  let missing;
  await ui.task("환경 점검", async () => {
    state.gitBash = sys.findGitBash();
    java = sys.checkJava();
    missing = sys.missingBundleFiles();
  });
  state.javaOk = java.ok;
  const row = (mark, name, value) => `  ${mark} ${padDisplay(name, 13)}  ${value}`;
  const rows = [];
  let fatal = null;
  if (state.gitBash) rows.push(row(c.green("✓"), "Git Bash", c.gray(state.gitBash)));
  else {
    rows.push(row(c.red("×"), "Git Bash", "찾을 수 없음 (필수)"));
    fatal = { cause: "Git for Windows를 찾을 수 없습니다. pi는 Git Bash로 명령을 실행합니다", fix: "Git for Windows를 설치한 뒤 install.cmd를 다시 실행하세요" };
  }
  rows.push(java.ok ? row(c.green("✓"), `Java ${java.major}`, c.gray(java.detail))
    : row(c.yellow("!"), "Java", `${java.detail} (SQLcl만 사용할 수 없습니다)`));
  const required = readLock(ROOT).filter((e) => e.required).length;
  if (missing.length === 0) rows.push(row(c.green("✓"), "번들 구성요소", `필수 ${required}개 확인 · ${c.gray(ROOT)}`));
  else {
    rows.push(row(c.red("×"), "번들 구성요소", `${missing.length}개 없음: ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? " …" : ""}`));
    fatal ??= { cause: "번들에 필수 파일이 없습니다", fix: "인터넷 PC에서 번들을 다시 만들어 반입하세요" };
  }
  if (process.platform !== "win32") fatal ??= { cause: "Windows에서만 설치할 수 있습니다", fix: "Windows 11 PC에서 install.cmd를 실행하세요" };

  if (fatal) {
    ui.screen([`  ${c.bold("설치를 계속할 수 없습니다")}`, ...rows.map((l) => "  " + l), "", ...errorBlock("필수 항목이 없습니다", fatal)].join("\n"));
    await ui.pause("종료");
    return "cancel";
  }
  return ui.select("설치를 계속할까요?", [
    { label: "설치 계속", value: "next", detail: "다음 화면에서 설치 폴더를 선택합니다. 아직 변경된 내용은 없습니다." },
    { label: "설치 취소", value: "cancel", detail: "아무것도 변경하지 않고 종료합니다." },
  ], { back: false, initial: 0, note: rows, result: true, enter: "선택" });
}

// ------------------------------------------------------------------ 단계: 설치 폴더
async function stepLocation(state) {
  const inPlace = sys.isSameDir(ROOT, sys.defaultInstallDir);
  const options = [
    { label: "기본 위치에 설치", value: "default", recommended: true, hint: sys.defaultInstallDir,
      detail: ["이 폴더에 번들 파일(약 1GB)을 복사합니다.", "나중에 install.cmd의 제거로 삭제할 수 있습니다."] },
    { label: "현재 폴더 그대로 사용", value: "inplace", hint: ROOT, disabled: inPlace ? "이미 기본 위치" : false,
      why: "이 번들이 이미 기본 위치에 있습니다.", fix: "기본 위치에 설치를 선택하세요. 복사 없이 그대로 사용합니다.",
      detail: ["복사하지 않고 이 번들 폴더를 설치 폴더로 사용합니다.", "제거하면 폴더는 남고 등록만 해제됩니다."] },
    { label: "다른 폴더 직접 입력…", value: "custom", detail: "다음 화면에서 폴더 경로를 입력합니다." },
  ];
  const k = options.findIndex((o) => o.value === state.locationChoice);
  const choice = await ui.select("어디에 설치할까요?", options, {
    ...(k >= 0 ? { initial: k } : {}),
    note: "번들(약 1GB)을 설치 폴더로 복사합니다. 이미 설치된 폴더를 선택하면 설정을 유지한 채 업데이트합니다.",
  });
  if (choice === BACK) return BACK;
  state.locationChoice = choice;

  let dir = choice === "default" ? sys.defaultInstallDir : choice === "inplace" ? ROOT : null;
  for (;;) {
    if (choice === "custom") {
      const v = await ui.input("설치 폴더", {
        initial: state.installDir ?? "C:\\oxygen-pi", note: "폴더가 없으면 새로 만듭니다. 예: C:\\oxygen-pi",
        validate: (p) => (!p ? "값을 입력하세요" : !isAbsolute(p) ? "드라이브 문자부터 전체 경로를 입력하세요. 예: C:\\oxygen-pi" : null),
      });
      if (v === BACK) return stepLocation(state);
      dir = resolve(v);
    }
    const inside = (resolve(dir) + sep).toLowerCase().startsWith((ROOT + sep).toLowerCase()) && !sys.isSameDir(dir, ROOT);
    const kind = sys.isSameDir(dir, ROOT) ? "inplace" : sys.inspectTarget(dir);
    let problem = null;
    if (inside) problem = ["설치 폴더가 번들 폴더 안에 있습니다", "번들 폴더 밖의 폴더를 선택하세요 (예: 기본 위치)"];
    else if (kind === "file") problem = ["같은 이름의 파일이 이미 있습니다", "다른 폴더 이름을 입력하세요"];
    else if (kind === "foreign") problem = ["다른 파일이 들어 있는 폴더입니다", "빈 폴더나 새 폴더를 지정하세요. 기존 파일은 변경되지 않습니다"];
    if (problem) {
      await ui.notice("warn", `${problem[0]}\n${dir}`, { fix: problem[1] });
      if (choice === "custom") continue;
      return stepLocation(state);
    }
    state.installDir = dir;
    state.copy = kind !== "inplace";
    state.resume = kind === "ours" && Boolean(sys.readMarker(dir)?.partial);
    state.update = kind === "ours" && !state.resume;
    if (dir.length > 100) {
      const go = await ui.confirm(`긴 경로(${dir.length}자)에 그대로 설치할까요?`, {
        yes: "이 경로에 설치", no: "다른 폴더 선택", level: "medium", danger: false,
        note: ["일부 Windows 도구는 긴 경로에서 문제가 생길 수 있습니다.", c.gray(dir)],
      });
      if (!go) { if (choice === "custom") continue; return stepLocation(state); }
    }
    return "next";
  }
}

// ------------------------------------------------------------------ 단계: 구성요소 · 런타임 선택
// 재배포하지 않는 바이너리(manifest dist=optional)는 사용자가 공식 배포처에서 직접 받은 압축 파일로만 설치한다.
const downloadsDir = process.env.USERPROFILE ? join(process.env.USERPROFILE, "Downloads") : null;
const ARCHIVE_SUBJECT = { sqlcl: "SQLcl을", chrome: "Chrome for Testing을" };
const ARCHIVE_UNDO = { sqlcl: "나중에 tweak.cmd의 DB 연결에서 교체할 수 있습니다.", chrome: "나중에 tweak.cmd의 브라우저에서 변경할 수 있습니다." };

/** 선택 구성요소의 압축 파일 선택 → 경로 | "skip" | BACK */
async function pickArchive(name, { skipLabel = "설치하지 않음", later = true } = {}) {
  const comp = OPTIONAL[name];
  const found = [...new Set([...findArchives(join(ROOT, "optional"), name), ...findArchives(downloadsDir, name)])];
  const note = [
    ...rail([["라이선스", `${comp.license} (오픈소스가 아니라 번들에 없습니다)`], ["다운로드 주소", comp.downloadPage]]),
    ...(found.length ? [] : [`Downloads와 번들의 optional 폴더에서 ${comp.zipRoot}*.zip을 찾을 수 없습니다.`]),
  ];
  for (;;) {
    const v = await ui.select(`${ARCHIVE_SUBJECT[name]} 어느 파일로 설치할까요?`, [
      ...found.map((f) => ({ label: "이 파일로 설치", value: f, hint: f,
        detail: [`sha256을 확인한 뒤 ${comp.installDir}에 압축을 풉니다.`, later ? ARCHIVE_UNDO[name] : ""] })),
      { label: "다른 파일 직접 입력…", value: "custom", detail: "다음 화면에서 압축 파일 경로를 입력합니다." },
      { label: skipLabel, value: "skip" },
    ], { note, result: true, enter: "선택" });
    if (v === BACK || v === "skip") return v;
    let file = v;
    if (v === "custom") {
      const p = await ui.input(`${comp.title} 압축 파일 경로`, {
        initial: downloadsDir ? join(downloadsDir, comp.zipRoot === "sqlcl" ? "sqlcl-latest.zip" : "chrome-win64.zip") : "",
        note: `공식 배포처에서 받은 ${comp.zipRoot}*.zip의 전체 경로를 입력하세요.`,
        validate: (s) => (!s ? "값을 입력하세요" : !existsSync(s) ? "파일을 찾을 수 없습니다. 탐색기의 \"경로로 복사\"로 복사해 붙여넣으세요" : null),
      });
      if (p === BACK) continue;
      file = resolve(p);
    }
    const r = await ui.task("파일 확인 (sha256)", async () => checkArchive(ROOT, name, file), { target: file });
    if (r.match) return file;
    const go = await ui.confirm("고정된 버전과 다른 파일로 설치할까요?", {
      yes: "이 파일로 설치 (버전이 다를 수 있음)", no: "다른 파일 선택", level: "medium", danger: false,
      note: `manifest에 고정된 ${comp.title} ${r.version} 파일과 sha256이 다릅니다.`, summary: [["예상 sha256", r.expected ?? "-"], ["파일 sha256", r.actual]],
    });
    if (go) return file;
  }
}

const FETCH_FIX = "인터넷 PC에서 fetch로 받아 번들을 다시 만드세요";
const techName = (n) => (n === "sqlcl" ? "SQLcl" : n);

/**
 * 구성요소 다중 선택 행 (설치 TUI 3단계). 필수(core)는 잠금 행 하나로 묶고, 브라우저(engine)는 다음 화면에서 선택한다.
 * 번들에 없고 zip 으로도 설치할 수 없는 것은 비활성(반입 안 됨). 업데이트면 이미 설치된 것은 잠금(설치됨).
 */
function componentRows(state) {
  const lock = readLock(ROOT);
  const target = state.update || state.resume ? state.installDir : null;
  const rows = [];
  for (const [group, g] of Object.entries(GROUPS)) {
    const names = [...lock.filter((e) => e.group === group).map((e) => e.name),
      ...Object.entries(CATALOG).filter(([, x]) => x.external && x.group === group).map(([n]) => n)]
      .filter((n) => CATALOG[n] && CATALOG[n].kind !== "engine");
    if (!names.length) continue;
    rows.push({ header: g.title, desc: g.desc });
    const required = names.filter((n) => lock.find((e) => e.name === n)?.required);
    if (required.length) {
      rows.push({ label: `기본 도구 ${required.length}개`, value: "__core", locked: true, hint: required.join(", "),
        detail: "실행에 필요한 도구라서 항상 설치됩니다." });
    }
    for (const n of names.filter((x) => !required.includes(x))) {
      const cat = CATALOG[n];
      const inBundle = hasComponent(n, ROOT);
      const installed = Boolean(target && hasComponent(n, target));
      const row = {
        // 레이블은 도구 이름, 값 열은 하는 일 한 줄, 설명은 포커스했을 때의 문장
        label: techName(n), value: n, hint: cat.brief ?? cat.purpose, recommended: Boolean(cat.recommended), checked: inBundle || installed,
        detail: [...[cat.about ?? []].flat(), cat.skills ? `함께 켜지는 스킬: ${cat.skills.join(", ")}` : ""].filter(Boolean),
      };
      if (installed) Object.assign(row, { locked: true, status: "설치됨" });
      else if (!inBundle && !OPTIONAL[n]) {
        Object.assign(row, { checked: false, disabled: "반입 안 됨",
          why: "번들에 포함되지 않아 선택할 수 없습니다.",
          fix: cat.external ? `${n}.exe를 vendor/${n}/에 넣고 번들을 다시 만드세요.` : `${FETCH_FIX}.` });
      } else if (!inBundle) Object.assign(row, { checked: false, status: "zip 파일 필요" });
      if (n === "sqlcl" && state.javaOk === false) row.status = [row.status, "Java 17 없음"].filter(Boolean).join(" · ");
      rows.push(row);
    }
  }
  return rows;
}

/** 구성요소 단계 = 다중 선택 → (agent-browser 를 선택했으면) 브라우저 → (SQLcl 을 선택했고 번들에 없으면) 압축 파일 */
async function stepComponents(state) {
  for (;;) {
    const rows = componentRows(state);
    const items = rows.filter((r) => !r.header);
    const picked = await ui.multiselect("어떤 구성요소를 설치할까요?", rows, {
      initial: Math.max(0, items.findIndex((o) => !o.locked && !o.disabled)),
      note: "번들에 포함된 구성요소만 선택할 수 있습니다. 선택한 구성요소의 스킬이 함께 켜집니다.",
    });
    if (picked === BACK) return BACK;
    const required = readLock(ROOT).filter((e) => e.required).map((e) => e.name);
    state.components = [...required, ...picked.filter((n) => n !== "__core")];
    if ((await stepBrowser(state)) === BACK) continue;
    if (state.components.includes("sqlcl")) {
      if (state.installDir && isInstalled("sqlcl", state.installDir)) state.sqlcl = { action: "keep" };
      else if (hasComponent("sqlcl", ROOT)) state.sqlcl = { action: "bundle" };
      else {
        const a = await pickArchive("sqlcl");
        if (a === BACK) continue;
        state.sqlcl = a === "skip" ? { action: "skip" } : { action: "install", archive: a };
        if (a === "skip") state.components = state.components.filter((n) => n !== "sqlcl");
      }
    } else state.sqlcl = { action: "skip" };
    return "next";
  }
}

/** 다시 설정의 선택 단계 = SQLcl → 브라우저 (파일을 복사하지 않으므로 구성요소 화면은 쓰지 않는다) */
async function stepOptional(state) {
  for (;;) {
    if ((await stepSqlcl(state)) === BACK) return BACK;
    if ((await stepBrowser(state)) === BACK) continue;
    return "next";
  }
}

async function stepSqlcl(state) {
  const target = state.installDir;
  const note = [OPTIONAL.sqlcl.purpose, c.gray(`라이선스 ${OPTIONAL.sqlcl.license}`)];
  if (target && isInstalled("sqlcl", target)) {
    const v = await ui.select("설치된 SQLcl을 교체할까요?", [
      { label: "설치된 SQLcl 유지", value: "keep", current: true, detail: "변경되는 내용이 없습니다." },
      { label: "다른 파일로 교체…", value: "replace", detail: "다음 화면에서 압축 파일을 선택하면 설치된 SQLcl을 교체합니다." },
    ], { note, initial: 0, enter: "선택" });
    if (v === BACK) return BACK;
    if (v === "keep") state.sqlcl = { action: "keep" };
    else {
      const a = await pickArchive("sqlcl", { skipLabel: "교체하지 않음 (유지)", later: !state.tweak });
      if (a === BACK) return stepSqlcl(state);
      state.sqlcl = a === "skip" ? { action: "keep" } : { action: "install", archive: a };
    }
  } else if (hasComponent("sqlcl", ROOT)) {
    // 사용자가 fetch 로 받아 번들에 넣어 온 SQLcl
    const v = await ui.select("SQLcl을 설치할까요?", [
      { label: "번들의 SQLcl 설치", value: "bundle", detail: "번들에 포함된 SQLcl을 설치 폴더로 복사합니다." },
      { label: "다른 zip 파일로 설치…", value: "zip", detail: "다음 화면에서 직접 받은 압축 파일을 선택합니다." },
      { label: "설치하지 않음", value: "skip", detail: state.tweak ? "변경되는 내용이 없습니다." : "나중에 tweak.cmd의 DB 연결에서 설치할 수 있습니다." },
    ], { note, initial: 0, enter: "선택" });
    if (v === BACK) return BACK;
    if (v === "zip") {
      const a = await pickArchive("sqlcl", { later: !state.tweak });
      if (a === BACK) return stepSqlcl(state);
      state.sqlcl = a === "skip" ? { action: "skip" } : { action: "install", archive: a };
    } else state.sqlcl = { action: v };
  } else {
    const a = await pickArchive("sqlcl", { later: !state.tweak });
    if (a === BACK) return BACK;
    state.sqlcl = a === "skip" ? { action: "skip" } : { action: "install", archive: a };
  }
  return "next";
}

let browserList = null;
async function stepBrowser(state) {
  const target = state.installDir;
  // agent-browser 를 반입(또는 선택)하지 않았으면 브라우저 선택은 의미가 없다
  const wanted = state.components ? state.components.includes("agent-browser") : true;
  if (!wanted || (!hasComponent("agent-browser", ROOT) && !(target && hasComponent("agent-browser", target)))) {
    state.browser = { id: "none", label: "사용 안 함 (agent-browser 없음)" };
    return "next";
  }

  for (;;) {
    // PC 에 설치된 Edge·Chrome 의 버전을 읽느라 느릴 수 있어 먼저 알린다 (한 실행에서 한 번)
    if (!browserList) {
      ui.screen(`  ${c.bold("PC에 설치된 브라우저를 찾는 중입니다")}\n`);
      browserList = await ui.task("PC에 설치된 브라우저 찾기", async () => browserChoices(ROOT));
    }
    const choices = browserList;
    const cftReady = Boolean(target && isInstalled("chrome", target));
    const opts = choices.map((b) => ({
      label: b.label, value: b.id, recommended: b.recommended, current: Boolean(state.tweak && state.browser?.id === b.id),
      hint: b.id === "chrome-for-testing" && cftReady ? "설치됨" : b.hint,
      detail: [...[b.why ?? []].flat(), !state.tweak && "나중에 tweak.cmd의 브라우저에서 변경할 수 있습니다."].filter(Boolean),
    }));
    const k = opts.findIndex((o) => o.value === state.browser?.id);
    const id = await ui.select("agent-browser가 사용할 브라우저를 선택하세요", opts, {
      ...(k >= 0 ? { initial: k } : {}), enter: state.tweak ? "저장" : undefined,
      note: "web-page-automation 스킬이 이 브라우저로 사내 웹 페이지를 엽니다.",
    });
    if (id === BACK) return BACK;
    const pick = choices.find((b) => b.id === id);
    state.browser = { id, path: pick.path ?? "", label: pick.label };
    if (pick.needs && !cftReady) {
      const a = await pickArchive(pick.needs, { skipLabel: "다른 브라우저 선택", later: !state.tweak });
      if (a === BACK || a === "skip") continue;
      state.browser.archive = a;
    }
    return "next";
  }
}

/** 번들에 들어 있지만 사용자가 선택하지 않은 구성요소는 설치 폴더로 복사하지 않는다 */
function copyExcludes(state) {
  const ex = [];
  if (state.components) {
    for (const [name, cat] of Object.entries(CATALOG)) {
      if (cat.paths && cat.kind !== "engine" && !state.components.includes(name)) ex.push(...cat.paths);
    }
  }
  if (state.sqlcl?.action !== "bundle" && !ex.includes("runtime/sqlcl")) ex.push("runtime/sqlcl");
  if (state.browser?.id !== "chrome-for-testing" || state.browser?.archive) ex.push("vendor/browsers/chrome-win64");
  if (state.browser?.id !== "chromium") ex.push("vendor/browsers/chromium");
  return ex;
}

async function applyOptional(state) {
  if (state.sqlcl?.action === "install") {
    await ui.task("SQLcl 설치", async () => { installOptional("sqlcl", state.sqlcl.archive, state.installDir); });
  }
  if (state.browser?.archive) {
    await ui.task("Chrome for Testing 설치", async () => { installOptional("chrome", state.browser.archive, state.installDir); });
  }
}

// ------------------------------------------------------------------ 단계: LLM 연결 (docs/tui-spec.md §11)
// 상태: state.conn (편집 중인 연결 초안) · state.origId (편집 전 id) · state.key (undefined = 저장된 키 그대로, "" = 삭제, 문자열 = 새 키)
//       state.keyStored (저장된 키가 있음) · state.fetched ({models, rateLimit} | 직접 입력이면 manual) · state.preset · state.main
// 화면 플래그: connFixed (종류 · 이름을 묻지 않음, Tweak 편집) · noMain (기본 모델 · thinking 을 묻지 않음, Tweak)
//              editRequest (요청 설정을 묻는다, Tweak 편집) · saveLast (마지막 화면의 Enter 가 `저장`, Tweak)
const THINKING_HINT = { off: "추론하지 않음", minimal: "아주 짧게 추론", low: "짧게 추론", medium: "보통으로 추론", high: "깊게 추론", xhigh: "더 깊게 추론", max: "가장 깊게 추론" };
const kOf = (n) => (n ? `${Math.round(n / 1024)}K` : "");
const agentOf = (state) => join(state.installDir ?? ROOT, "agent");
const saveEnter = (state, last) => (state.saveLast && last ? "저장" : undefined);
/** compaction 여유분 (응답 최대 길이는 이보다 작아야 상태 점검이 통과한다) */
const RESERVE_TOKENS = (() => {
  try { return JSON.parse(readFileSync(join(ROOT, "agent", "templates", "settings.json"), "utf8")).compaction?.reserveTokens ?? 16384; } catch { return 16384; }
})();
const DEFAULT_MAX_OUTPUT = 16384;

/**
 * 화면을 차례로 실행한다. build() 가 지금 상태로 화면 목록을 만든다 (앞 화면의 답에 따라 뒤 화면이 바뀐다).
 * 화면이 BACK 이면 이전 화면으로 (auto = 진행 화면은 건너뛴다), {goto} 면 그 화면으로. 첫 화면에서 BACK 이면 BACK
 */
async function runScreens(build) {
  let i = 0;
  for (;;) {
    const list = build().filter(Boolean);
    if (i >= list.length) return "next";
    const r = await list[i].run({ last: i === list.length - 1 });
    if (r === BACK) {
      do i--; while (i >= 0 && list[i].auto);
      if (i < 0) return BACK;
    } else if (r?.goto) i = Math.max(0, list.findIndex((x) => x.name === r.goto));
    else i++;
  }
}

/** 기존 연결을 편집할 준비 (다시 설정 · Tweak 편집) */
function editTarget(state, id) {
  const conn = findConnection(state.llm, id);
  state.conn = structuredClone(conn);
  state.origId = conn.id;
  state.key = undefined;
  state.keyStored = hasSecret(agentOf(state), secretKey(conn.id));
  state.fetched = null;
  state.preset = null;
  if (state.llm.main?.connection === conn.id) state.main = { ...state.llm.main };
}

/** 서버 요청에 쓸 키 (새로 입력한 키, 없으면 저장된 키. 화면 · 로그에는 쓰지 않는다) */
function keyFor(state) {
  if (state.key !== undefined) return state.key;
  if (!state.keyStored) return "";
  if (state.storedKey === undefined) {
    try { state.storedKey = getSecret(agentOf(state), secretKey(state.origId ?? state.conn.id)) ?? ""; } catch { state.storedKey = ""; }
  }
  return state.storedKey;
}

/** LLM 단계 = 연결 종류 → 연결 이름 → 서버 주소 → API 키 → 모델 목록(→ 워크스페이스) → 확장 파라미터 테스트 → 사용량 제한 맞춤 설정 */
async function stepLlm(state) {
  return runScreens(() => {
    const kind = state.conn ? LLM_KINDS[state.conn.kind] : null;
    const models = state.fetched?.models ?? [];
    return [
      !state.connFixed && { name: "kind", run: () => screenKind(state) },
      !state.connFixed && { name: "id", run: () => screenConnId(state) },
      { name: "url", run: () => screenUrl(state) },
      { name: "key", run: () => screenKey(state) },
      { name: "fetch", auto: true, run: () => screenFetch(state) },
      kind?.probe.length && models.length ? { name: "probe", run: () => screenProbe(state) } : null,
      kind?.rateLimitHeader && state.fetched?.rateLimit && state.fetched.rateLimit <= RATE_LIMITED_TPM ? { name: "rate", run: () => screenRate(state) } : null,
    ];
  });
}

async function screenKind(state) {
  const cur = state.conn?.kind;
  const rows = Object.entries(LLM_KINDS).map(([id, k], i) => ({
    label: k.label, value: id, hint: k.hint, detail: k.detail, recommended: i === 0, current: Boolean(cur && hasCurrent(state) && id === cur),
  }));
  const k = rows.findIndex((r) => r.value === cur);
  const v = await ui.select("연결 종류를 선택하세요", rows, {
    ...(k >= 0 ? { initial: k } : {}),
    note: state.tweak ? "연결마다 주소, API 키, 모델을 따로 정합니다."
      : ["설치에서는 연결 하나를 등록합니다.", "다른 연결은 나중에 tweak.cmd의 LLM 연결에서 추가합니다."],
  });
  if (v === BACK) return BACK;
  if (v === cur) return "next";
  const kind = LLM_KINDS[v];
  // 종류가 바뀌면 주소 · 모델 · 요청 설정은 새 종류의 기본값으로. 이름은 직접 바꾸지 않았을 때만 새 종류 id 로
  const id = !state.conn?.id || state.conn.id === cur ? v : state.conn.id;
  state.conn = { id, kind: v, name: kind.label, baseUrl: kind.baseUrl ?? "", maxConcurrent: kind.maxConcurrent, request: {}, models: [] };
  state.fetched = null;
  state.preset = null;
  return "next";
}

async function screenConnId(state) {
  const others = (state.llm?.connections ?? []).filter((x) => x.id !== state.origId);
  const v = await ui.input("연결 이름", {
    initial: state.conn.id,
    note: ["영문 소문자로 시작하고 소문자, 숫자, -, _ 만 사용할 수 있습니다 (31자 이내).", "pi의 /model 목록에는 oxy-<이름>으로 표시됩니다."],
    validate: (s) => (!ID_RE.test(s) ? "소문자로 시작하고 소문자, 숫자, -, _ 만 사용할 수 있습니다 (31자 이내)"
      : others.some((x) => x.id === s) ? "이미 사용 중인 이름입니다. 다른 이름을 입력하세요" : null),
  });
  if (v === BACK) return BACK;
  state.conn.id = v;
  return "next";
}

async function screenUrl(state) {
  const kind = LLM_KINDS[state.conn.kind];
  const v = await ui.input("LLM 서버 주소", {
    initial: state.conn.baseUrl || kind.baseUrl || "http://",
    note: kind.baseUrl ? `기본 주소는 ${kind.baseUrl}입니다. 프록시를 거칠 때만 바꾸세요.`
      : ["OpenAI 호환 API의 주소입니다. /v1이 없으면 자동으로 붙입니다.", `예: ${kind.urlExample}`],
    validate: (s) => {
      const msg = "http:// 또는 https://로 시작하는 주소를 입력하세요.";
      try { const u = new URL(s.trim()); return /^https?:$/.test(u.protocol) && u.hostname ? null : msg; } catch { return msg; }
    },
  });
  if (v === BACK) return BACK;
  const url = normalizeBaseUrl(state.conn.kind, v);
  if (url !== state.conn.baseUrl) { state.fetched = null; resetWorkspace(state); }
  state.conn.baseUrl = url;
  return "next";
}

/** API 키: 저장된 키가 있으면 유지 · 새 키 · 삭제 (DB 연결의 비밀번호와 같은 구성), 없으면 바로 입력 */
async function screenKey(state) {
  const kind = LLM_KINDS[state.conn.kind];
  for (;;) {
    if (state.keyStored) {
      const action = await ui.select("저장된 API 키를 유지할까요?", [
        { label: "저장된 키 유지", value: "keep", current: true },
        { label: "새 키 입력…", value: "set" },
        { label: "저장된 키 삭제", value: "delete", detail: "이 연결의 저장된 API 키를 삭제합니다. 다음 화면에서 한 번 더 확인합니다." },
      ], { initial: 0, enter: "선택" });
      if (action === BACK) return BACK;
      if (action === "keep") { state.key = undefined; return "next"; }
      if (action === "delete") {
        const yes = await ui.confirm("저장된 API 키를 삭제할까요?", {
          title: "API 키 삭제", yes: "API 키 삭제", no: "삭제 취소", level: "medium",
          warning: kind.keyRequired ? `${state.conn.id} 연결은 새 키를 입력할 때까지 사용할 수 없습니다.` : `${state.conn.id} 연결은 키 없이 요청합니다.`,
        });
        if (!yes) continue;
        state.key = "";
        resetWorkspace(state);
        return "next";
      }
    }
    const v = await ui.input("API 키", {
      mask: true, initial: state.key || "",
      note: [kind.keyRequired ? "이 서비스에서 발급한 API 키를 입력하세요." : "키 없이 실행한 서버라면 비워 두세요.",
        "키는 DPAPI로 암호화해 저장하고 화면과 로그에 다시 표시하지 않습니다."],
      validate: (s) => (kind.keyRequired && !s ? "API 키를 입력하세요. 이 서비스는 키가 있어야 연결됩니다" : null),
    });
    if (v === BACK) { if (state.keyStored) continue; return BACK; }
    if (v !== state.key) resetWorkspace(state);
    state.key = v;
    return "next";
  }
}

/**
 * 모델 목록 가져오기. 워크스페이스를 쓰는 종류(Anthropic 조직 키)는 지금 워크스페이스 ID(편집이면 저장된 값)로 먼저 요청하고,
 * 미지정 · 없는 워크스페이스로 실패하면 워크스페이스를 선택받아 다시 요청한다 (docs/tui-spec.md §11 Anthropic 워크스페이스)
 */
async function screenFetch(state) {
  const conn = state.conn;
  const kind = LLM_KINDS[conn.kind];
  let workspaces = null;   // 이 키로 볼 수 있는 워크스페이스 (처음 필요할 때 한 번만 가져온다. 가져오지 못하면 [])
  for (;;) {
    ui.screen(`  ${c.bold("LLM 서버에 연결하는 중입니다")}\n  ${c.gray(conn.baseUrl || kind.baseUrl)}\n`);
    let res;
    try {
      await ui.task("모델 목록 가져오기", async () => {
        try { res = await listModels(conn, keyFor(state)); } catch (e) { throw needsWorkspace(conn.kind, e) ? Object.assign(e, { why: WORKSPACE_WHY[e.workspace] }) : e; }
        if (!res.models.length) throw Object.assign(new Error("모델 목록이 비어 있음"), { why: "서버에 등록된 모델이 없습니다", fix: kind.hints.models });
        return `${res.models.length}개`;
      });
      state.fetched = res;
      state.afterFetch = true;
      return "next";
    } catch (e) {
      if (needsWorkspace(conn.kind, e)) {
        workspaces ??= await fetchWorkspaces(state);
        const id = await pickWorkspace(state, workspaces, conn.workspaceId && e.workspace !== "unscoped" ? WORKSPACE_UNUSABLE : "");
        if (id === BACK) { resetWorkspace(state); return BACK; }   // 확인하지 못한 ID 는 남기지 않는다
        if (id) conn.workspaceId = id; else delete conn.workspaceId;
        continue;
      }
      const choice = await ui.select("LLM 서버에 연결하지 못했습니다. 어떻게 할까요?", [
        { label: "주소와 키 다시 입력", value: "retry" },
        { label: "연결 확인 없이 계속 (모델 이름 직접 입력)", value: "skip", detail: "모델 목록 없이 다음 화면에서 모델 이름을 직접 입력합니다." },
      ], { back: false, initial: 0, result: true, enter: "선택",
        note: [c.gray(conn.baseUrl || kind.baseUrl), ...errorBlock("모델 목록을 가져오지 못했습니다", e).map((l) => l.slice(2))] });
      if (choice === "skip") { state.fetched = { models: [], rateLimit: null, manual: true }; return "next"; }
      return { goto: "url" };
    }
  }
}

// ---- Anthropic 워크스페이스 (워크스페이스가 지정되지 않은 조직 API 키)
const WORKSPACE_WHY = {
  unscoped: "이 API 키는 워크스페이스가 지정되지 않았습니다",
  invalid: "이 키로 사용할 수 없는 워크스페이스입니다",
  "not-found": "이 키로 사용할 수 없는 워크스페이스입니다",
};
const WORKSPACE_UNUSABLE = "이 키로 사용할 수 없는 워크스페이스입니다.";
/** 편집 전 연결에 저장된 워크스페이스 ID (새 연결이면 없음) */
const savedWorkspace = (state) => (state.origId ? findConnection(state.llm, state.origId)?.workspaceId : undefined);
/** 키나 주소를 바꾸면 워크스페이스는 저장된 값으로 되돌린다 (새 연결이면 없음. 다음 요청이 성공하면 화면이 나오지 않는다) */
function resetWorkspace(state) {
  const saved = savedWorkspace(state);
  if (saved) state.conn.workspaceId = saved; else delete state.conn.workspaceId;
}

async function fetchWorkspaces(state) {
  try {
    let list = [];
    await ui.task("워크스페이스 목록 가져오기", async () => {
      try { list = sortWorkspaces(await listWorkspaces(state.conn, keyFor(state))); } catch (e) {
        throw Object.assign(e, { why: `이 키로는 워크스페이스 목록을 조회할 수 없습니다${e.status ? ` (HTTP ${e.status})` : ""}`, fix: "다음 화면에서 워크스페이스 ID를 입력하세요" });
      }
      return `${list.length}개`;
    });
    return list;
  } catch { return []; }
}

/** 워크스페이스 선택 → ID · null(사용 안 함) · BACK. 목록이 없으면 바로 ID 입력. message: 직전 시도의 결과 (사용할 수 없는 워크스페이스) */
async function pickWorkspace(state, list, message) {
  const tried = state.conn.workspaceId;
  const saved = savedWorkspace(state);
  for (;;) {
    let v = "__input";
    if (list.length) {
      const rows = [
        ...list.map((w) => ({ label: w.isDefault ? "기본 워크스페이스" : w.name, value: w.id, hint: w.id, current: w.id === saved,
          detail: w.isDefault ? "조직의 기본 워크스페이스로 요청합니다." : "이 워크스페이스로 요청합니다." })),
        { label: "직접 입력…", value: "__input", gap: true, detail: "목록에 없는 워크스페이스의 ID를 입력합니다." },
        saved && { label: "사용 안 함", value: "__none", detail: "요청에 워크스페이스 ID를 보내지 않습니다." },
      ].filter(Boolean);
      const k = rows.findIndex((r) => r.value === saved);
      v = await ui.select("워크스페이스를 선택하세요", rows, {
        ...(k >= 0 ? { initial: k } : {}), enter: "선택",
        note: ["이 API 키는 워크스페이스가 지정되지 않았습니다.", "요청마다 워크스페이스 ID를 보내야 합니다."],
        message: message ? `${c.red("×")} ${message}` : "",
      });
      if (v === BACK) return BACK;
      if (v === "__none") return null;
      if (v !== "__input") return v;
    }
    // 목록에 없는 ID 를 입력했다가 실패했으면 그 값을 고쳐 쓰게 한다
    const typed = tried && !list.some((w) => w.id === tried) ? tried : "";
    const id = await ui.input("워크스페이스 ID", {
      initial: typed, error: !list.length ? message : "",
      note: ["Claude Console의 Settings → Workspaces 화면 ID 열에서 확인할 수 있습니다.", "예: wrkspc_01Jw…"],
      validate: (s) => (!s.trim().startsWith("wrkspc_") ? "워크스페이스 ID는 wrkspc_로 시작합니다."
        : !WORKSPACE_RE.test(s.trim()) ? "워크스페이스 ID는 wrkspc_ 뒤에 영문과 숫자만 올 수 있습니다." : null),
    });
    if (id !== BACK) return id.trim();
    if (!list.length) return BACK;
    message = "";
  }
}

/** 확장 파라미터마다 테스트에 쓸 값 */
const PROBE_VALUES = { top_k: 20, repetition_penalty: 1.05, min_p: 0, chat_template_kwargs: { enable_thinking: false }, reasoning_effort: "low" };

/**
 * 서버(또는 앞단 게이트웨이)가 확장 파라미터(params)를 받는지 1토큰 요청으로 하나씩 테스트한다.
 * → { results: {param: true|false}, drop: [거부된 것], detail } · 기본 요청부터 실패하면 results 가 null (판단 못 함)
 */
async function probeParams(baseUrl, apiKey, model, params) {
  const call = async (extra) => {
    const r = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST", signal: AbortSignal.timeout(30000),
      headers: { Authorization: `Bearer ${apiKey || "EMPTY"}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }], max_tokens: 1, ...extra }),
    });
    return { status: r.status, text: r.ok ? "" : (await r.text()).slice(0, 200) };
  };
  try {
    const base = await call({});
    if (base.status >= 300) return { results: null, drop: [], detail: `기본 요청 HTTP ${base.status} ${base.text}` };
    const results = {};
    const errors = [];
    for (const k of params) {
      const r = await call({ [k]: PROBE_VALUES[k] });
      results[k] = r.status < 300;
      if (!results[k]) errors.push(r.text);
    }
    return { results, drop: params.filter((k) => !results[k]), detail: errors[0] ?? "" };
  } catch (e) {
    return { results: null, drop: [], detail: e.cause?.code ?? e.message };
  }
}

async function screenProbe(state) {
  const conn = state.conn;
  const kind = LLM_KINDS[conn.kind];
  const ids = state.fetched.models.map((m) => m.id);
  if (!state.afterFetch) ui.screen(`  ${c.bold("확장 파라미터를 테스트하는 중입니다")}\n  ${c.gray(conn.baseUrl)}\n`);
  state.afterFetch = false;
  const model = conn.models.find((m) => ids.includes(m.id))?.id ?? ids[0];
  const p = await ui.task(`확장 파라미터 테스트 (${model})`, async () => probeParams(conn.baseUrl, keyFor(state), model, kind.probe));
  const lines = [ok(`모델 ${ids.length}개  ${ids.join(", ")}`)];
  if (p.results) {
    const yes = Object.keys(p.results).filter((k) => p.results[k]);
    // 이름을 늘어놓으면 80칸에서 잘린다. 지원하지 않는 것만 이름을 보인다
    if (yes.length) lines.push(ok(p.drop.length ? `확장 파라미터 ${yes.length}개 지원` : `확장 파라미터 ${yes.length}개 모두 지원`));
    for (const k of p.drop) lines.push(warnMark(`${k}: 서버에서 지원하지 않아 요청에서 제외합니다`));
    if (p.detail) lines.push(c.gray(`    ${p.detail}`));
  } else lines.push(warnMark(`확장 파라미터를 테스트하지 못했습니다 (기존 설정 유지) ${c.gray(p.detail)}`));
  const later = state.tweak ? "LLM 연결의 편집에서 변경할 수 있습니다." : "나중에 tweak.cmd의 LLM 연결에서 변경할 수 있습니다.";
  const go = await ui.select("이 결과대로 계속할까요?", [
    { label: "모델 선택으로 계속", value: "next",
      detail: p.results && p.drop.length ? [`서버가 지원하지 않는 파라미터 ${p.drop.length}개를 요청에서 제외합니다.`, later]
        : p.results ? "확장 파라미터를 모두 보냅니다." : "확장 파라미터 설정은 그대로 유지합니다." },
    { label: "주소와 키 다시 입력", value: "retry" },
  ], { initial: 0, note: lines.map((l) => "  " + l), result: true, enter: "선택" });
  if (go === BACK) return BACK;
  if (go !== "next") return { goto: "url" };
  // 판단할 수 없으면 이전 값 유지. 테스트하지 않은 파라미터의 기존 설정은 그대로 둔다
  if (p.results) conn.request = { ...conn.request, dropParams: [...(conn.request?.dropParams ?? []).filter((k) => !kind.probe.includes(k)), ...p.drop] };
  return "next";
}

/** 분당 토큰 한도를 알려 주는 연결 → 재시도 · 응답 최대 길이 · 동시 요청 수를 한도에 맞춘다 */
async function screenRate(state) {
  const conn = state.conn;
  const tpm = state.fetched.rateLimit;
  const preset = endpointPreset(tpm);
  const v = await ui.select("사용량 제한에 맞춰 설정을 변경할까요?", [
    { label: "제한에 맞춘 설정 적용", value: "apply", recommended: true,
      detail: [`재시도 ${preset.retries}회, 응답 최대 ${num(preset.maxOut)} 토큰, 동시 요청 ${preset.concurrency}개로 설정합니다.`,
        state.tweak ? "LLM 연결의 편집에서 값을 변경할 수 있습니다." : "나중에 tweak.cmd의 LLM 연결에서 값을 변경할 수 있습니다."] },
    { label: "현재 설정 유지", value: "keep", detail: "변경되는 내용이 없습니다. 제한을 넘으면 요청이 거부됩니다." },
  ], { initial: state.preset === null && state.rateAnswered ? 1 : 0, enter: "선택",
    note: `이 연결은 분당 ${num(tpm)} 토큰으로 제한됩니다. 넘으면 요청이 거부됩니다.` });
  if (v === BACK) return BACK;
  state.rateAnswered = true;
  if (v === "apply") {
    state.preset = preset;
    conn.request = { ...conn.request, retries: preset.retries };
    conn.maxConcurrent = preset.concurrency;
    for (const m of conn.models) m.maxOutput = Math.min(m.maxOutput ?? preset.maxOut, preset.maxOut);
  } else state.preset = null;
  return "next";
}

// ------------------------------------------------------------------ 단계: 모델
/** 모델 단계 = 사용할 모델(여러 개) → 모델마다 컨텍스트 길이 · 응답 최대 길이 → 모델 계열 → 기본 모델 → thinking (→ 요청 설정, Tweak 편집) */
async function stepModel(state) {
  const r = await runScreens(() => {
    const conn = state.conn;
    const kind = LLM_KINDS[conn.kind];
    const picked = conn.models ?? [];
    syncMain(state);
    return [
      { name: "models", run: (o) => screenModels(state, o) },
      ...picked.flatMap((m) => [
        { name: `ctx:${m.id}`, run: (o) => screenContext(state, m, o) },
        { name: `out:${m.id}`, run: (o) => screenMaxOut(state, m, o) },
      ]),
      ...(kind.families.length ? picked.map((m) => ({ name: `family:${m.id}`, run: (o) => screenFamily(state, m, o) })) : []),
      !state.noMain && picked.length > 1 && { name: "main", run: () => screenMain(state) },
      !state.noMain && picked.length && thinkingChoices(ROOT, conn, state.main.model).length > 1 && { name: "thinking", run: () => screenMainThinking(state) },
      state.editRequest && kind.request.includes("retries") && { name: "retries", run: (o) => screenRetries(state, o) },
      state.editRequest && kind.request.includes("dropParams") && { name: "drop", run: (o) => screenDrop(state, o) },
      state.editRequest && { name: "concurrency", run: (o) => screenConcurrency(state, o) },
    ];
  });
  if (r !== BACK) syncMain(state);
  return r;
}

/** 기본 모델이 이 연결의 모델과 그 모델이 지원하는 thinking 을 가리키게 맞춘다 */
function syncMain(state) {
  if (state.noMain || !state.conn?.models?.length) return;
  const conn = state.conn;
  state.main ??= {};
  if (!conn.models.some((m) => m.id === state.main.model)) state.main.model = conn.models[0].id;
  state.main.thinking = closestThinking(thinkingChoices(ROOT, conn, state.main.model), state.main.thinking ?? LLM_KINDS[conn.kind].thinkingDefault);
}

const serverInfo = (state, id) => state.fetched?.models?.find((m) => m.id === id);

async function screenModels(state, { last }) {
  const conn = state.conn;
  const kind = LLM_KINDS[conn.kind];
  if (!state.fetched || state.fetched.manual || !state.fetched.models.length) return manualModels(state, { last });
  // pi 내장 카탈로그를 쓰는 종류는 카탈로그에 있는 모델만 선택할 수 있다 (없는 모델도 목록에는 남긴다)
  const cat = kind.catalog === "families" ? null : new Set(catalogModels(ROOT, kind.catalog).map((m) => m.id));
  const have = new Set(conn.models.map((m) => m.id));
  const rows = state.fetched.models.map((m) => {
    const row = { label: m.id, value: m.id, hint: m.maxInput ? `컨텍스트 ${kOf(m.maxInput)}` : "", checked: have.has(m.id) };
    if (cat && !cat.has(m.id)) {
      Object.assign(row, { checked: false, disabled: "사용 불가", why: "pi 내장 모델 목록에 없어 사용할 수 없습니다.",
        fix: "이 모델을 지원하는 pi가 들어 있는 번들로 업데이트하세요." });
    }
    return row;
  });
  if (!rows.some((r) => !r.disabled)) {
    await ui.notice("warn", "이 연결에서 사용할 수 있는 모델이 없습니다", { fix: kind.hints.models });
    return BACK;
  }
  // 처음에는 첫 모델만 선택해 둔다 (다시 설정 · 편집은 등록된 모델)
  if (!rows.some((r) => r.checked && !r.disabled)) rows.find((r) => !r.disabled).checked = true;
  for (;;) {
    const v = await ui.multiselect("이 연결에서 사용할 모델을 선택하세요", rows, {
      initial: Math.max(0, rows.findIndex((r) => !r.disabled)), enter: saveEnter(state, last),
      note: [cat ? "pi 내장 모델 목록에 있는 모델만 선택할 수 있습니다." : null, "선택한 모델은 pi의 /model 명령으로 전환해 사용할 수 있습니다."].filter(Boolean),
    });
    if (v === BACK) return BACK;
    if (!v.length) { await ui.notice("warn", "모델을 하나 이상 선택하세요"); continue; }
    rows.forEach((r) => { r.checked = v.includes(r.value); });
    conn.models = v.map((id) => conn.models.find((m) => m.id === id) ?? { id });
    return "next";
  }
}

/** 모델 목록을 가져오지 못했을 때: 모델 이름을 직접 입력 (쉼표로 여러 개) */
async function manualModels(state, { last }) {
  const conn = state.conn;
  const kind = LLM_KINDS[conn.kind];
  const cat = kind.catalog === "families" ? null : new Set(catalogModels(ROOT, kind.catalog).map((m) => m.id));
  const v = await ui.input("모델 이름", {
    initial: conn.models.map((m) => m.id).join(", "), enter: saveEnter(state, last),
    note: [`${kind.hints.models}.`, "여러 개면 쉼표로 구분해 입력하세요.", cat ? "pi 내장 모델 목록에 있는 모델만 사용할 수 있습니다." : null].filter(Boolean),
    validate: (s) => {
      const ids = s.split(/[\s,]+/).filter(Boolean);
      if (!ids.length) return "모델 이름을 입력하세요";
      const bad = cat && ids.find((id) => !cat.has(id));
      return bad ? `pi 내장 모델 목록에 없는 모델입니다: ${bad}` : null;
    },
  });
  if (v === BACK) return BACK;
  const ids = [...new Set(v.split(/[\s,]+/).filter(Boolean))];
  conn.models = ids.map((id) => conn.models.find((m) => m.id === id) ?? { id });
  return "next";
}

async function screenContext(state, m, { last }) {
  const kind = LLM_KINDS[state.conn.kind];
  const s = serverInfo(state, m.id);
  const v = await ui.input(`${m.id} 컨텍스트 길이`, {
    initial: String(m.contextWindow ?? s?.maxInput ?? 131072), enter: saveEnter(state, last),
    note: [s?.maxInput ? `서버가 알려 준 최대 입력 길이는 ${num(s.maxInput)} 토큰입니다.` : null, kind.contextNote].filter(Boolean),
    validate: (x) => (/^\d+$/.test(x) && Number(x) >= 8192 ? null : "8192 이상의 숫자를 입력하세요 (토큰)"),
  });
  if (v === BACK) return BACK;
  m.contextWindow = Number(v);
  return "next";
}

async function screenMaxOut(state, m, { last }) {
  const s = serverInfo(state, m.id);
  const initial = m.maxOutput ?? state.preset?.maxOut ?? Math.min(s?.maxOutput ?? DEFAULT_MAX_OUTPUT, DEFAULT_MAX_OUTPUT);
  const v = await ui.input(`${m.id} 응답 최대 길이`, {
    initial: String(initial), enter: saveEnter(state, last),
    note: [s?.maxOutput ? `서버가 알려 준 최대 응답 길이는 ${num(s.maxOutput)} 토큰입니다.` : null,
      `compaction 여유분(${num(RESERVE_TOKENS)} 토큰)보다 작게 설정하세요.`].filter(Boolean),
    validate: (x) => {
      const n = Number(x);
      if (!/^\d+$/.test(x) || n < 256 || n >= m.contextWindow) return "256 이상이고 컨텍스트 길이보다 작은 숫자를 입력하세요";
      return s?.maxOutput && n > s.maxOutput ? `서버의 최대 응답 길이(${num(s.maxOutput)})보다 작게 입력하세요` : null;
    },
  });
  if (v === BACK) return BACK;
  m.maxOutput = Number(v);
  return "next";
}

/** 모델 계열: thinking 제어 방식과 권장 샘플링 값이 정해진다 (id 로 추정한 값이 (추천)) */
async function screenFamily(state, m, { last }) {
  const kind = LLM_KINDS[state.conn.kind];
  const detected = detectFamily(m.id);
  const guess = kind.families.includes(detected) ? detected : kind.families[0];
  const opts = kind.families.map((k) => ({
    label: MODEL_FAMILIES[k].label, value: k, recommended: k === guess, current: Boolean(hasCurrent(state) && m.family === k),
    detail: k === guess ? `모델 이름(${m.id})으로 추정한 값입니다.` : "",
  }));
  const fam = await ui.select(`${m.id}의 모델 계열을 선택하세요`, opts, {
    initial: Math.max(0, opts.findIndex((o) => o.value === (m.family ?? guess))), enter: saveEnter(state, last),
    note: "thinking(추론)을 켜고 끄는 방식과 권장 샘플링 값이 계열마다 다릅니다.",
  });
  if (fam === BACK) return BACK;
  m.family = fam;
  return "next";
}

async function screenMain(state) {
  const opts = state.conn.models.map((m) => ({ label: m.id, value: m.id, hint: kOf(m.contextWindow),
    current: Boolean(hasCurrent(state) && state.orig?.mainModel === m.id) }));
  const v = await ui.select("기본 모델을 선택하세요", opts, {
    initial: Math.max(0, opts.findIndex((o) => o.value === state.main.model)),
    note: ["pi가 대화에 사용하는 모델입니다. 작업 수준 세 개도 이 모델로 만듭니다.", "작업 수준은 나중에 tweak.cmd의 LLM 연결에서 바꿀 수 있습니다."],
  });
  if (v === BACK) return BACK;
  state.main.model = v;
  return "next";
}

/** thinking 수준 선택 (그 모델이 지원하는 수준만). current: (현재) 표시 · focus: 처음 포커스 (없으면 지금 값, 그것도 없으면 표의 thinkingDefault) */
async function pickThinking(header, conn, modelId, { current, focus, enter, note } = {}) {
  const kind = LLM_KINDS[conn.kind];
  const choices = thinkingChoices(ROOT, conn, modelId);
  const rows = choices.map((lv) => ({ label: lv, value: lv, hint: THINKING_HINT[lv] ?? "",
    recommended: lv === kind.thinkingDefault, current: lv === current }));
  const k = rows.findIndex((r) => r.value === (focus ?? current ?? kind.thinkingDefault));
  return ui.select(header, rows, { ...(k >= 0 ? { initial: k } : {}), enter,
    note: note ?? "thinking 수준이 높을수록 응답이 느려지고 토큰을 더 사용합니다." });
}

async function screenMainThinking(state) {
  const v = await pickThinking("기본 모델의 thinking 수준을 선택하세요", state.conn, state.main.model,
    { current: hasCurrent(state) && state.orig?.mainModel === state.main.model ? state.orig.mainThinking : undefined, focus: state.main.thinking });
  if (v === BACK) return BACK;
  state.main.thinking = v;
  return "next";
}

// 요청 설정 (Tweak 의 연결 편집)
async function screenRetries(state, { last }) {
  const v = await ui.input("재시도 횟수", {
    initial: String(state.conn.request?.retries ?? 0), enter: saveEnter(state, last),
    note: "HTTP 429 등에서 서버가 알려 준 시간만큼 기다렸다가 다시 보냅니다. 사내 vLLM은 보통 0입니다.",
    validate: (s) => (/^\d{1,2}$/.test(s) ? null : "0~99 사이의 숫자를 입력하세요"),
  });
  if (v === BACK) return BACK;
  state.conn.request = { ...state.conn.request, retries: Number(v) };
  return "next";
}

async function screenDrop(state, { last }) {
  const drop = state.conn.request?.dropParams ?? [];
  const v = await ui.multiselect("요청에서 제외할 파라미터를 선택하세요", VLLM_EXTRA_PARAMS.map((p) => ({ label: p, value: p, checked: drop.includes(p),
    hint: p === "chat_template_kwargs" ? "Qwen thinking 켜고 끄기" : p === "reasoning_effort" ? "gpt-oss 추론 강도" : "vLLM 샘플링 확장" })),
  { enter: saveEnter(state, last), note: ["서버가 거부하는 파라미터만 선택하세요.", "처음 값은 연결할 때 테스트한 결과입니다."] });
  if (v === BACK) return BACK;
  state.conn.request = { ...state.conn.request, dropParams: v };
  return "next";
}

async function screenConcurrency(state, { last }) {
  const kind = LLM_KINDS[state.conn.kind];
  const v = await ui.input("동시 요청 수", {
    initial: String(state.conn.maxConcurrent ?? kind.maxConcurrent), enter: saveEnter(state, last),
    note: ["이 연결에 동시에 보내는 subagent 요청 수입니다.", "vLLM의 KV 캐시나 서비스의 사용량 한도를 고려해 정합니다."],
    validate: (s) => (/^\d{1,2}$/.test(s) && Number(s) >= 1 ? null : "1~99 사이의 숫자를 입력하세요"),
  });
  if (v === BACK) return BACK;
  state.conn.maxConcurrent = Number(v);
  return "next";
}

/** 지금 입력한 연결을 합친 llm.json (확인 단계 요약 · 저장) */
function draftLlm(state, base = loadLlm(agentOf(state)) ?? state.llm) {
  return mergeConnection(ROOT, base, state.conn, { origId: state.origId ?? state.conn.id, main: state.noMain ? null : state.main });
}

/**
 * 연결 하나를 agent 폴더에 저장한다: 키(secrets.json) → llm.json. 이름을 바꿨으면 저장된 키도 새 이름으로 옮긴다.
 * 키는 화면 · 로그 · llm.json 에 쓰지 않는다
 */
function saveConnection(agent, state) {
  const conn = state.conn;
  const old = state.origId ?? conn.id;
  const oldKey = secretKey(old);
  const newKey = secretKey(conn.id);
  if (state.key) setSecret(agent, newKey, state.key);
  else if (state.key === "") { if (hasSecret(agent, newKey)) deleteSecret(agent, newKey); }
  else if (old !== conn.id && hasSecret(agent, oldKey)) setSecret(agent, newKey, getSecret(agent, oldKey));
  if (old !== conn.id && hasSecret(agent, oldKey)) deleteSecret(agent, oldKey);
  const llm = draftLlm(state, loadLlm(agent) ?? state.llm);
  saveLlm(agent, llm);
  Object.assign(state, { llm, origId: conn.id, key: undefined, keyStored: hasSecret(agent, newKey), storedKey: undefined });
}

/** 예전 설치의 oxy.env 에 남은 vLLM 값을 llm.json · secrets.json 으로 옮긴다 (configure 와 같은 일. 처음 한 번만) */
function migrateInstalled(agent) {
  const f = join(agent, "oxy.env");
  if (existsSync(f)) migrateAgentDir(agent, parseEnv(readFileSync(f, "utf8")), { setSecret, deleteSecret });
}

// ------------------------------------------------------------------ 단계: GitLab 연결
async function stepGitlab(state) {
  const host = await ui.input("GitLab 호스트", {
    initial: state.gitlabHost ?? "", enter: state.tweak ? "저장" : undefined,
    note: ["선택 사항입니다. 비워 두면 사용하지 않습니다. 토큰은 설치 후 glab auth login으로 등록합니다.", "예: gitlab.example.internal"],
    validate: (v) => (v === "" || /^[a-z0-9.-]+(:\d+)?$/i.test(v.replace(/^https?:\/\//, "").replace(/\/+$/, ""))
      ? null : "호스트 이름만 입력하세요 (경로 제외). 예: gitlab.example.internal"),
  });
  if (host === BACK) return BACK;
  state.gitlabHost = host.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return "next";
}

// ------------------------------------------------------------------ 단계: PATH·바로가기
const INTEGRATION_UNDO = "나중에 tweak.cmd의 PATH·바로가기에서 해제할 수 있습니다.";
const INTEGRATIONS = [
  { label: "PATH에 추가", value: "path", hint: "cmd, PowerShell, Git Bash에서 oxy 실행",
    detail: ["사용자 환경 변수 PATH에 설치 폴더를 추가합니다.", INTEGRATION_UNDO] },
  { label: "Windows Terminal 프로필", value: "wt", hint: `새 탭 목록에 ${WT_PROFILE_NAME} 추가`,
    detail: ["Windows Terminal 설정 파일은 수정하지 않고 별도 파일을 만듭니다.", INTEGRATION_UNDO] },
  { label: "바탕화면 바로가기", value: "shortcut", hint: "Oxygen Pi.lnk",
    detail: ["바탕화면에 Oxygen Pi.lnk를 만듭니다.", INTEGRATION_UNDO] },
];
/** PATH·바로가기 단계 = 등록 항목 → 터미널 셸 → 멀티플렉서 (세 화면은 항상 나온다. docs/tui-spec.md §10) */
async function stepIntegrate(state) {
  for (;;) {
    if ((await stepRegister(state)) === BACK) return BACK;
    for (;;) {
      if ((await stepShell(state)) === BACK) break;
      if ((await stepMux(state)) === BACK) continue;
      return "next";
    }
  }
}

async function stepRegister(state) {
  const prev = state.integrations;
  const has = (k) => (prev ? prev.includes(k) : true);
  // 설정(Tweak) 안에서는 "나중에 tweak.cmd 에서" 안내를 보이지 않는다
  const rows = INTEGRATIONS.map((x) => ({ ...x, checked: has(x.value), detail: state.tweak ? x.detail.slice(0, 1) : x.detail }));
  const v = await ui.multiselect("oxy를 어디에서 실행할 수 있게 할까요?", rows, { enter: state.tweak ? "저장" : undefined });
  if (v === BACK) return BACK;
  state.integrations = v;
  return "next";
}

/** 다시 설정과 Tweak 은 지금 값에 (현재), 신규 설치는 권장값에 (추천) */
const hasCurrent = (state) => Boolean(state.orig || state.tweak);

async function stepShell(state) {
  const ps = sys.findPowerShell();
  const later = state.tweak ? null : "나중에 tweak.cmd의 PATH·바로가기에서 변경할 수 있습니다.";
  const viaOxyCmd = "oxy를 실행하면 oxy.cmd가 Git Bash로 하네스 환경을 적용합니다.";
  const cur = normShell(state.terminalShell);
  const rows = [
    { label: "Git Bash", value: "git-bash", hint: "oxy와 번들 도구(rg, fd, jq 등)를 바로 사용", recommended: !hasCurrent(state),
      detail: ["env.sh를 적용한 Git Bash를 홈 폴더에서 엽니다.", later ?? "번들 도구(rg, fd, jq 등)와 oxy를 바로 사용할 수 있습니다."],
      info: [["실행 파일", state.gitBash ?? "찾을 수 없음"]] },
    { label: "명령 프롬프트", value: "cmd", hint: "cmd.exe에서 oxy 실행",
      detail: ["명령 프롬프트를 홈 폴더에서 열고 PATH 앞에 설치 폴더를 추가합니다.", viaOxyCmd], info: [["실행 파일", sys.cmdExe()]] },
    { label: "PowerShell", value: "powershell", hint: `${basename(ps ?? "powershell.exe")}에서 oxy 실행`,
      disabled: ps ? false : "찾을 수 없음", why: "PowerShell을 찾을 수 없어 선택할 수 없습니다.", fix: "Git Bash나 명령 프롬프트를 선택하세요.",
      detail: ["PowerShell을 홈 폴더에서 열고 PATH 앞에 설치 폴더를 추가합니다.", viaOxyCmd], info: [["실행 파일", ps ?? "찾을 수 없음"]] },
  ].map((r) => ({ ...r, current: hasCurrent(state) && r.value === cur }));
  const k = rows.findIndex((r) => r.value === state.terminalShell && !r.disabled);
  const opens = (state.integrations ?? []).some((x) => x === "wt" || x === "shortcut");
  const v = await ui.select("프로필과 바로가기에서 사용할 셸을 선택하세요", rows, {
    ...(k >= 0 ? { initial: k } : {}), enter: state.tweak ? "저장" : undefined,
    note: ["pi의 명령 실행(bash 도구)은 어떤 셸을 선택해도 Git Bash를 사용합니다.",
      opens ? null : "! 프로필과 바로가기를 선택하지 않아 지금은 적용되지 않습니다."].filter(Boolean),
  });
  if (v === BACK) return BACK;
  state.terminalShell = v;
  return "next";
}

/** 멀티플렉서를 선택할 수 없는 이유 (선택할 수 있으면 {}) */
function muxBlocked(state, m) {
  const name = m.component;
  const notInstalled = `${m.label}가 설치되지 않아 선택할 수 없습니다.`;
  if (state.components) { // 설치 단계: 구성요소 단계의 선택이 기준
    if (!hasComponent(name, ROOT)) return { disabled: "반입 안 됨", why: `${m.label}가 번들에 없어 선택할 수 없습니다.`, fix: `${FETCH_FIX}.` };
    if (!state.components.includes(name)) return { disabled: "설치 안 됨", why: notInstalled, fix: `구성요소 단계에서 ${m.label}를 선택하면 사용할 수 있습니다.` };
    return {};
  }
  if (state.installDir && hasComponent(name, state.installDir)) return {};
  return { disabled: "설치 안 됨", why: notInstalled, fix: `${m.label}를 포함한 번들로 install.cmd의 업데이트를 실행하세요.` };
}

async function stepMux(state) {
  const cur = state.mux || "none";
  // 선택할 수 없는 행은 이유와 할 일만 보인다 (관련 정보는 선택할 수 있을 때만)
  const muxRows = MULTIPLEXERS.map((m) => {
    const blocked = muxBlocked(state, m);
    return { label: m.label, value: m.id, hint: m.hint, detail: m.detail, ...(blocked.disabled ? blocked : { info: m.info }) };
  });
  const usable = muxRows.find((r) => !r.disabled);
  const rows = [
    { label: "사용 안 함", value: "none", hint: "oxy가 지금 창에서 pi를 실행",
      detail: ["oxy가 지금 창에서 바로 pi를 실행합니다.", usable ? `${usable.label} 세션이 필요할 때만 oxy mux로 실행합니다.` : null].filter(Boolean) },
    ...muxRows,
  ].map((r) => ({ ...r, current: hasCurrent(state) && r.value === cur }));
  const k = rows.findIndex((r) => r.value === cur && !r.disabled);
  const v = await ui.select("터미널 멀티플렉서를 선택하세요", rows, {
    initial: Math.max(0, k), enter: state.tweak ? "저장" : undefined,
    note: "멀티플렉서를 사용하면 oxy가 폴더별 세션 안에서 pi를 실행합니다.",
  });
  if (v === BACK) return BACK;
  state.mux = v;
  return "next";
}

const muxName = (id) => (!id || id === "none" ? "사용 안 함" : MULTIPLEXERS.find((m) => m.id === id)?.label ?? id);
const terminalText = (state) => `${SHELL_NAMES[normShell(state.terminalShell)]} · 멀티플렉서 ${muxName(state.mux)}`;

// ------------------------------------------------------------------ 단계: 확인
/** 확인 단계 요약의 LLM 행: LLM 연결 · 워크스페이스(값이 있을 때만) · 모델 · 작업 수준 (+ 사용량 제한에 맞춘 요청 설정) → { llm, workspace, model, levels, request } */
function llmSummary(state) {
  if (!state.conn?.models?.length) return null;
  const conn = state.conn;
  const kind = LLM_KINDS[conn.kind];
  const llm = draftLlm(state);
  const key = state.key ? true : state.key === "" ? false : Boolean(state.keyStored);
  const main = conn.models.find((m) => m.id === llm.main?.model) ?? conn.models[0];
  const more = conn.models.length > 1 ? ` 외 ${conn.models.length - 1}개` : "";
  const onMain = llm.levels.filter((l) => l.connection === llm.main.connection && l.model === llm.main.model).length;
  const n = llm.levels.length;
  return {
    llm: `${kind.label} · ${conn.id} · ${key ? "API 키 저장됨" : "API 키 없음"}`,
    workspace: kind.workspace && conn.workspaceId ? conn.workspaceId : null,
    model: `${main.id}${more} · ${kOf(main.contextWindow)} · thinking ${llm.main.thinking ?? "off"}`,
    levels: onMain === n ? (n === 3 ? "세 수준 모두 기본 모델" : `작업 수준 ${n}개 모두 기본 모델`) : `작업 수준 ${n}개 중 ${onMain}개 기본 모델`,
    request: state.preset ? `재시도 ${conn.request?.retries ?? 0}회 · 동시 요청 ${conn.maxConcurrent}개` : null,
  };
}

function summary(state) {
  const o = state.orig;
  const changed = (k, v) => (o && o[k] !== undefined && JSON.stringify(o[k]) !== JSON.stringify(v) ? " " + c.gray("(변경됨)") : "");
  const llm = llmSummary(state);
  const required = new Set(readLock(ROOT).filter((e) => e.required).map((e) => e.name));
  const comps = state.components ? `기본 도구 ${required.size}개 + 선택 ${state.components.filter((n) => !required.has(n)).length}개` : "";
  const sqlcl = state.sqlcl ? { keep: "SQLcl 유지", bundle: "SQLcl 번들에서 설치", skip: c.gray("SQLcl 설치 안 함"), install: `SQLcl 설치 (${state.sqlcl.archive ?? ""})` }[state.sqlcl.action] : "";
  const removed = o?.integrations ? o.integrations.filter((k) => !(state.integrations ?? []).includes(k)) : [];
  const where = state.copy ? (state.resume ? c.yellow(" (중단된 설치를 이어서 진행)") : state.update ? c.yellow(" (기존 설치 업데이트, 설정 유지)") : "") : c.gray(" (복사 안 함)");
  // 이름–값 쌍으로 돌려준다 (값의 줄바꿈은 화면 폭을 아는 쪽이 한다)
  return [
    ["설치 폴더", `${state.installDir}${where}`],
    llm ? ["LLM 연결", llm.llm + changed("llm", llm.llm)] : null,
    llm?.workspace ? ["워크스페이스", llm.workspace + changed("workspace", llm.workspace)] : null,
    llm ? ["모델", llm.model + changed("model", llm.model)] : null,
    llm?.request ? ["요청 설정", llm.request] : null,
    llm ? ["작업 수준", llm.levels + changed("levels", llm.levels)] : null,
    ["GitLab", (state.gitlabHost || c.gray("사용 안 함")) + changed("gitlabHost", state.gitlabHost ?? "")],
    comps || sqlcl ? ["구성요소", [comps, sqlcl].filter(Boolean).join(" · ")] : null,
    state.browser ? ["브라우저", `${state.browser.label ?? state.browser.id}${state.browser.archive ? c.gray(" " + state.browser.archive) : ""}${changed("browserId", state.browser.id)}`] : null,
    state.integrations ? ["PATH·바로가기", (state.integrations.length ? state.integrations.map((k) => INTEGRATION_NAMES[k]).join(", ") : c.gray("없음")) +
      (removed.length ? " " + c.gray(`(해제: ${removed.map((k) => INTEGRATION_NAMES[k]).join(", ")})`) : "")] : null,
    state.terminalShell || state.mux ? ["터미널", terminalText(state) + changed("terminal", terminalText(state))] : null,
  ].filter(Boolean);
}

async function stepReview(state) {
  const reconf = Boolean(state.orig);
  return ui.select(reconf ? "이대로 설정을 적용할까요?" : "이대로 설치할까요?", [
    { label: reconf ? "설정 적용" : "설치 시작", value: "next", hint: !reconf && state.copy ? "약 1GB 복사" : "" },
    { label: "← 이전 단계", value: BACK, lineOnly: true },
    { label: reconf ? "변경 취소" : "설치 취소", value: "cancel" },
  ], { back: true, initial: 0, summary: summary(state), enter: "선택" });
}

// ------------------------------------------------------------------ 실행
/**
 * 설정 파일 쓰기: (예전 vLLM 값 옮기기) → LLM 연결(state.conn 이 있을 때만, llm.json · secrets.json) → oxy.env → agent/*.json 생성
 * LLM 연결 값은 oxy.env 에 쓰지 않는다 (docs/tui-spec.md §11 저장 위치)
 */
function writeSiteConfig(installDir, state) {
  const agent = join(installDir, "agent");
  const envFile = join(agent, "oxy.env");
  migrateInstalled(agent);
  if (state.conn) saveConnection(agent, state);
  const base = existsSync(envFile) ? readFileSync(envFile, "utf8") : readFileSync(join(agent, "oxy.env.example"), "utf8");
  const updates = {
    ...(state.gitlabHost ? { GITLAB_HOST: state.gitlabHost } : {}),
    // 번들 안의 브라우저(chrome-for-testing, chromium)는 env.sh 가 OXY_HOME 기준으로 경로를 계산한다
    ...(state.browser ? { OXY_BROWSER: state.browser.id, OXY_BROWSER_PATH: (state.browser.path ?? "").replace(/\\/g, "/") } : {}),
    ...(state.skillsOff ? { OXY_SKILLS_OFF: state.skillsOff.join(",") } : {}),
    // 터미널 셸 · 멀티플렉서 (docs/tui-spec.md §10). oxy.cmd 는 OXY_GIT_BASH 로 Git Bash 를 찾는다
    ...(state.terminalShell ? { OXY_TERMINAL_SHELL: normShell(state.terminalShell) } : {}),
    ...(state.mux ? { OXY_MUX: state.mux } : {}),
    ...(state.gitBash ? { OXY_GIT_BASH: state.gitBash } : {}),
  };
  writeFileSync(envFile, mergeEnv(base, updates));
  const vars = { ...parseEnv(readFileSync(envFile, "utf8")), OXY_SHELL_PATH: state.gitBash.replace(/\\/g, "/") };
  const n = renderConfig(agent, vars).length;
  // 설치된 구성요소에 해당하는 skill 만 켠다 (사용자가 끈 OXY_SKILLS_OFF 는 제외)
  state.skills = syncSkills(installDir, agent, { browser: vars.OXY_BROWSER, off: vars.OXY_SKILLS_OFF });
  // AGENTS.md 의 네트워크 줄을 OXY_NETWORK 에 맞춘다 (배포한 문구 그대로인 줄만. 결과: state.networkLine)
  state.networkLine = prompts.applyNetwork(agent, vars.OXY_NETWORK);
  return n;
}

/** 터미널 글꼴 D2Coding (docs/tui-spec.md §12). 실패해도 설치를 멈추지 않는다: `!` 줄을 남기고 다음 작업으로 간다 */
const FONT_TASK = "글꼴 설치 (D2Coding)";
const FONT_WARN = "글꼴을 등록하지 못했습니다";
async function installFontTask(reg) {
  await ui.task(FONT_TASK, async () => { const r = sys.installFont(reg.font ?? null); reg.font = r.record ?? null; return r.text; }, { warn: FONT_WARN });
}

/** font: 설치 · 다시 설정만 글꼴 작업 줄을 둔다. Tweak 은 글꼴을 설치하지 않는다 (등록 항목만 바꾼다) */
async function applyIntegrations(state, reg, { font = false } = {}) {
  const want = new Set(state.integrations ?? []);
  const dir = state.installDir;
  // Windows Terminal 프로필 · 바로가기가 글꼴 이름을 가리키므로 등록 항목보다 앞에 둔다
  if (font) await installFontTask(reg);
  if (want.has("path")) await ui.task("PATH 등록", async () => { sys.addUserPath(dir); reg.path = true; });
  else if (reg.path) await ui.task("PATH 등록 해제", async () => { sys.removeUserPath(dir); reg.path = false; });
  const shell = normShell(state.terminalShell);
  if (want.has("wt")) await ui.task("Windows Terminal 프로필 등록", async () => { reg.terminalProfile = sys.addTerminalProfile(dir, state.gitBash, shell); });
  else if (reg.terminalProfile) await ui.task("Windows Terminal 프로필 해제", async () => { sys.removeTerminalProfile(reg.terminalProfile); reg.terminalProfile = null; });
  if (want.has("shortcut")) await ui.task("바탕화면 바로가기 등록", async () => { reg.shortcut = sys.addShortcut(dir, state.gitBash, want.has("wt"), shell); });
  else if (reg.shortcut) await ui.task("바탕화면 바로가기 해제", async () => { sys.removeShortcut(reg.shortcut); reg.shortcut = null; });
}

/** 설치·업데이트 중 Ctrl+C: 반쯤 된 상태를 한 줄로 */
function setInstallInterrupt() {
  ui.interruptNote = () => {
    const t = ui.current;
    if (!t) return "중단되었습니다. install.cmd를 다시 실행하면 이어서 설치합니다.";
    if (t.label === "파일 복사") return `중단되었습니다 (파일 복사 ${t.extra.replace(/ \(.*$/, "") || "도중"}). install.cmd를 다시 실행하면 이어서 설치합니다.`;
    return `중단되었습니다. 완료하지 못한 작업: ${t.label}. install.cmd를 다시 실행하세요.`;
  };
}

/** 번들 → 설치 폴더 복사 (진행률 숫자). 복사 전에 설치 표시(partial)를 쓴다 */
async function copyFiles(state) {
  // 모델이 읽는 글은 복사가 덮어쓰지 않는다 (COPY_EXCLUDE). 복사하기 전에 스냅숏을 남기고, 복사가 끝난 뒤에 파일마다 놓는다
  const fromVersion = sys.readMarker(state.installDir)?.version ?? null;
  await ui.task("설치 정보 기록", async () => { mkdirSync(state.installDir, { recursive: true }); sys.writeMarker(state.installDir, { partial: true }); });
  await ui.task("파일 복사", async (update) => {
    let at = "";
    try {
      const job = prompts.prepare({ bundleRoot: ROOT, installRoot: state.installDir, fromVersion, toVersion: VERSION });
      const n = await sys.copyBundle(state.installDir, (d, t) => {
        const pct = Math.floor((d / t) * 100);
        at = `${num(d)}/${num(t)}`;
        update(`${at} (${pct}%)`, pct);
      }, copyExcludes(state));
      state.promptResult = prompts.commit(job);
      return `${num(n)}개`;
    } catch (e) { e.stoppedAt = at ? `${at}에서 중단` : ""; throw e; }
  });
}

async function finishWithVerify(state, lead = "설치를 마쳤습니다.") {
  const run = await ui.confirm("상태 점검(verify)을 실행할까요?", {
    yes: "상태 점검 실행", no: "건너뛰기", recommended: true,
    note: `${lead} 번들 도구, pi 설정, LLM 서버 연결과 tool calling을 실제로 확인합니다 (약 30초).`,
    detail: { yes: "설정은 변경되지 않습니다.", no: "나중에 install.cmd나 tweak.cmd의 상태 점검에서 실행할 수 있습니다." },
  });
  // verify 는 출력이 길어 본 화면에서 실행한다 (원격 모드에서는 화면을 잠시 나갔다 돌아온다. 줄 입력 모드에서는 기다리지 않는다)
  return run ? ui.outside(() => sys.runVerify(state.installDir, state.gitBash), { title: "상태 점검 (verify)", lineWait: false }) : null;
}

async function install(state) {
  if (!(await runSteps([stepCheck, stepLocation, stepComponents, stepLlm, stepModel, stepGitlab, stepIntegrate, stepReview], state, [STEP_SHORT, STEP_LONG]))) {
    ui.print("\n  설치를 취소했습니다. 변경된 내용은 없습니다.");
    return 1;
  }
  state.stage = (finished) => setStage(STEP_SHORT, STEP_LONG, "설치", finished ? "설치 완료" : "설치 중", finished);
  state.stage(false);
  setInstallInterrupt();
  ui.screen(`  ${c.bold("설치하는 중입니다")}\n  ${c.gray(state.installDir)}\n`);
  const reg = sys.loadRegistry() ?? {};
  try {
    if (state.copy) await copyFiles(state);
    else await ui.task("설치 정보 기록", async () => { sys.writeMarker(state.installDir); prompts.recordInPlace({ installRoot: state.installDir, version: VERSION }); });
    await applyOptional(state);
    await ui.task("설정 파일 생성", async () => `${writeSiteConfig(state.installDir, state)}개 파일`);
    await applyIntegrations(state, reg, { font: true });
    sys.saveRegistry({ ...reg, version: VERSION, installDir: state.installDir, copied: state.copy, gitBash: state.gitBash,
      integrations: state.integrations, installedAt: new Date().toISOString() });
  } catch (e) {
    if (!e?.reported) errorBlock("설치하지 못했습니다", e).forEach((l) => ui.print(l));
    await ui.pause("종료");
    return 1;
  }
  const passed = await finishWithVerify(state);
  await done(state, passed);
  return 0;
}

async function done(state, passed) {
  state.stage?.(true);
  const lines = [
    `  ${c.green("✓")} ${c.bold(state.doneTitle ?? "설치를 마쳤습니다")}`,
    `  ${c.gray(state.installDir)}`,
    ...(passed === false ? ["", `  ${c.yellow("!")} 상태 점검에서 문제가 발견되었습니다 (FAIL 또는 WARN).`, "    종료한 뒤 터미널에 남은 점검 결과를 확인하세요."] : []),
    "", `  ${c.bold("시작하기")}`,
    ...rail([
      state.integrations?.includes("path") ? ["새 터미널에서", "cd <프로젝트 폴더> 후 oxy 실행"] : ["실행", `${state.installDir}\\oxy.cmd`],
      state.integrations?.includes("wt") ? ["Windows Terminal", `새 탭 목록의 ${WT_PROFILE_NAME} 프로필`] : null,
      state.mux && state.mux !== "none" ? ["멀티플렉서", `oxy가 ${muxName(state.mux)} 세션에서 pi 실행 (바로 실행: oxy --no-mux)`] : null,
      state.gitlabHost ? ["GitLab 토큰", `glab auth login --hostname ${state.gitlabHost}`] : null,
    ], { indent: 4, width: 16 }),
    "", `  ${c.bold("다음에 할 일")}`,
    ...rail([
      // 업데이트로 들어온 새 버전의 패치 노트 (설치 폴더에 있을 때만, docs/tui-spec.md §13)
      state.update && existsSync(join(state.installDir, "PATCH_NOTES.md")) ? ["패치 노트", `${state.installDir}\\PATCH_NOTES.md`] : null,
      ["설정 변경", "설치 폴더의 tweak.cmd"],
      state.sqlcl?.action === "skip" ? ["SQLcl 설치", "tweak.cmd의 DB 연결에서 zip 파일로 설치"] : null,
      ["업데이트, 제거", "install.cmd"],
    ], { indent: 4, width: 16 }),
  ];
  ui.screen(lines.join("\n"));
  await ui.pause("종료");
}

// ------------------------------------------------------------------ 설치 후 관리 메뉴
/** 설치된 폴더의 설정 → 상태. LLM 연결은 agent/llm.json (예전 설치는 oxy.env 의 vLLM 값을 먼저 옮긴다) */
function stateFromInstall(reg) {
  const agent = join(reg.installDir, "agent");
  migrateInstalled(agent);
  const envFile = join(agent, "oxy.env");
  const env = existsSync(envFile) ? parseEnv(readFileSync(envFile, "utf8")) : {};
  return {
    installDir: reg.installDir, copy: reg.copied, gitBash: reg.gitBash && existsSync(reg.gitBash) ? reg.gitBash : sys.findGitBash(),
    gitlabHost: env.GITLAB_HOST, llm: loadLlm(agent),
    integrations: reg.integrations ?? [],
    ...(env.OXY_BROWSER ? { browser: { id: env.OXY_BROWSER, path: env.OXY_BROWSER_PATH ?? "" } } : {}),
    // 키가 없는 예전 설치는 지금 동작(Git Bash, 멀티플렉서 사용 안 함)과 같다
    terminalShell: normShell(env.OXY_TERMINAL_SHELL), mux: env.OXY_MUX || "none",
  };
}

async function reconfigure(reg, { saveRegistry = true } = {}) {
  const state = { ...stateFromInstall(reg), doneTitle: "설정을 적용했습니다" };
  // 설치에서 등록하는 연결은 하나다. 다시 설정은 기본 모델의 연결을 편집한다 (다른 연결은 그대로 둔다)
  const target = state.llm?.main?.connection ?? state.llm?.connections[0]?.id;
  if (target && findConnection(state.llm, target)) editTarget(state, target);
  const llm = llmSummary(state);
  state.orig = { llm: llm?.llm, workspace: llm?.workspace ?? undefined, model: llm?.model, levels: llm?.levels, mainModel: state.main?.model, mainThinking: state.main?.thinking,
    gitlabHost: state.gitlabHost ?? "", browserId: state.browser?.id, integrations: [...(state.integrations ?? [])], terminal: terminalText(state) };
  const ok2 = await runSteps([stepOptional, stepLlm, stepModel, stepGitlab, stepIntegrate, stepReview], state,
    [RECONF_SHORT, RECONF_LONG, "다시 설정"], { backExits: true });
  if (!ok2) return 1;
  state.stage = (finished) => setStage(RECONF_SHORT, RECONF_LONG, "다시 설정", finished ? "설정 적용 완료" : "설정 적용 중", finished);
  state.stage(false);
  setInstallInterrupt();
  ui.screen(`  ${c.bold("설정을 적용하는 중입니다")}\n`);
  await applyOptional(state);
  await ui.task("설정 파일 생성", async () => `${writeSiteConfig(state.installDir, state)}개 파일`);
  await applyIntegrations(state, reg, { font: true });
  if (saveRegistry) sys.saveRegistry({ ...reg, integrations: state.integrations, updatedAt: new Date().toISOString() });
  const passed = await finishWithVerify(state, "설정을 적용했습니다.");
  await done(state, passed);
  return 0;
}

const bytesText = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)}GB` : `${Math.max(1, Math.round(b / 1e6))}MB`);

/**
 * 제거 (무거움, §4.6). ① 대상·수량·함께 사라지는 것·백업을 보이고 초기 포커스는 '제거 취소'
 * ② 복사 설치(폴더 삭제)일 때만 폴더 이름을 입력해야 진행. 복사 설치가 아니면 ① 의 중간 확인으로 끝난다
 */
async function uninstall(reg) {
  setFrame(null, undefined, undefined, "설치 관리");
  const backup = sys.registryFile.replace(/install\.json$/, "oxy.env.bak");
  const agent = join(reg.installDir, "agent");
  let stats = null;
  if (reg.copied) {
    // 설치 관리 메뉴를 그대로 둔 채 알린다 (확인 팝업 아래에 메뉴가 깔리게)
    await ui.busy("삭제할 파일을 세는 중입니다");
    stats = sys.dirStats(reg.installDir);
  }
  const conns = loadConnections(agent).length;
  const llmConns = loadLlm(agent)?.connections.length ?? 0;
  const secrets = existsSync(join(agent, "secrets.json"));
  const registered = [reg.path && "PATH", reg.terminalProfile && "Windows Terminal 프로필", reg.shortcut && "바탕화면 바로가기"].filter(Boolean);
  // 위험 확인 (원격 모드에서는 팝업). 1 = 제거 · 2 = 취소, 처음 포커스는 취소
  const go = await ui.confirm("oxygen-pi-system을 이 PC에서 제거할까요?", {
    title: "제거", level: "heavy",
    yes: reg.copied ? "설치 폴더 삭제" : "등록 해제", no: "제거 취소",
    summary: [
      reg.copied ? ["삭제", reg.installDir] : ["유지", `${reg.installDir} (번들 폴더를 그대로 사용 중이라 삭제하지 않습니다)`],
      reg.copied ? ["", `${num(stats.files)}개 파일 · ${bytesText(stats.bytes)}`] : null,
      reg.copied && (conns || llmConns || secrets) ? ["함께 삭제", `${[conns && `DB 연결 ${conns}개`, llmConns && `LLM 연결 ${llmConns}개`].filter(Boolean).join(", ")}${
        secrets ? `${conns || llmConns ? "와 " : ""}저장된 비밀번호, API 키` : ""} (백업하지 않음)`] : null,
      ["등록 해제", registered.join(", ") || "없음"],
      ["설정 백업", backup],
    ].filter(Boolean),
    warning: reg.copied ? "삭제하면 복구할 수 없습니다." : "",
  });
  if (go !== true) return 1;
  if (reg.copied) {
    const name = basename(reg.installDir);
    const word = /^[A-Za-z0-9._-]+$/.test(name) ? name : "delete";
    const yes = await ui.confirmTyped("삭제할 폴더 이름 확인", {
      word, note: [`삭제하려면 ${word === name ? "폴더 이름 " : ""}${word} 입력 후 Enter를 누르세요. 삭제하면 복구할 수 없습니다.`, c.gray(reg.installDir)],
    });
    if (!yes) return 1;
    if (!(await stopPsmuxFirst(reg.installDir, "제거"))) return 1;
  }
  return removeNow(reg, backup);
}

/**
 * 업데이트 · 제거 전: 설치 폴더의 psmux 가 실행 중이면 그 파일을 덮어쓰거나 지울 수 없다 (EBUSY).
 * 하네스 서버(-L oxy)의 세션을 보이고 확인을 받아 종료한다. 처음 포커스는 취소. 취소하면 false
 */
async function stopPsmuxFirst(dir, what) {
  const run = sys.psmuxRunning(dir);
  // 세션이 끝난 뒤 남은 브라우저 대기 프로세스(agent-browser · chrome)도 닫는다. 남아 있으면 파일 복사가 EPERM 으로 멈췄다.
  // 이 폴더의 pi 가 아직 돌고 있으면 쓰는 중일 수 있어 건드리지 않는다 (system.mjs stopBrowser). 확인 창 없이: 주인 없는 보조 프로세스다
  if (!run) { sys.stopBrowser?.(dir); return true; }
  const n = run.sessions.length;
  const go = await ui.confirm("실행 중인 psmux 세션을 종료할까요?", {
    title: "psmux 세션 종료", level: "medium", yes: "세션 종료", no: `${what} 취소`,
    note: `psmux가 실행 중이면 ${what}에 필요한 파일을 바꿀 수 없습니다.`,
    summary: [["세션", n ? `${n}개 (${run.sessions.join(", ")})` : "없음 (psmux 프로그램만 실행 중)"], ["설치 폴더", dir]],
    warning: "종료하면 세션 안에서 실행 중인 pi와 명령도 함께 종료됩니다.",
  });
  if (go !== true) return false;
  await ui.task("psmux 세션 종료", async () => { sys.stopPsmux(dir, run.pids); sys.stopBrowser?.(dir); });
  return true;
}

async function removeNow(reg, backup) {
  setFrame(null, undefined, undefined, ["설치 관리", "제거 중"]);
  ui.screen(`  ${c.bold("제거하는 중입니다")}\n`);
  ui.interruptNote = () => `중단되었습니다. 완료하지 못한 작업: ${ui.current?.label ?? "제거"}. install.cmd의 제거를 다시 실행하세요.`;
  const envFile = join(reg.installDir, "agent", "oxy.env");
  const backupText = existsSync(envFile) ? readFileSync(envFile, "utf8") : null;
  if (reg.path) await ui.task("PATH 등록 해제", async () => sys.removeUserPath(reg.installDir));
  if (reg.terminalProfile) await ui.task("Windows Terminal 프로필 해제", async () => sys.removeTerminalProfile(reg.terminalProfile));
  if (reg.shortcut) await ui.task("바탕화면 바로가기 해제", async () => sys.removeShortcut(reg.shortcut));
  // 우리가 깐 글꼴만 (reg.font 가 있을 때). 이미 있던 글꼴은 건드리지 않는다
  if (reg.font) await ui.task("글꼴 제거 (D2Coding)", async () => { const text = sys.removeFont(reg.font); reg.font = null; return text; });
  await ui.task("설치 기록 삭제", async () => sys.removeRegistry());
  if (backupText) {
    mkdirSync(dirname(backup), { recursive: true });
    writeFileSync(backup, backupText);
    ui.print(`  ${c.green("✓")} 설정 백업  ${c.gray(backup)}`);
  }
  if (reg.copied) {
    await ui.task("설치 폴더 삭제", async () => {
      const r = sys.removeInstallDir(reg.installDir);
      return r === "scheduled" ? "이 창을 닫으면 삭제됩니다" : "";
    }, { target: reg.installDir });
  }
  setFrame(null, undefined, undefined, ["설치 관리", "제거 완료"]);
  ui.print(`\n  ${c.green("✓")} ${c.bold("제거를 마쳤습니다")}  다시 사용하려면 번들의 install.cmd로 설치하세요`);
  await ui.pause("종료");
  return 0;
}

// ------------------------------------------------------------------ 업데이트: 새 번들 고르기 · 패치 노트 · 넘기기 (docs/tui-spec.md §13)
/** 압축 풀기 · 정리가 쓰는 임시 폴더. sandbox 에서는 sandbox 안에 둔다 */
const updateTmpRoot = () => (sys.sandbox ? join(sys.sandbox, "tmp") : tmpdir());
const bundleDownloadsDir = () => join(sys.sandbox ?? homedir(), "Downloads");
/** 경로 입력: 탐색기에서 복사한 따옴표 붙은 경로도 받는다 */
const bundlePathOf = (v) => String(v ?? "").trim().replace(/^(["'])(.*)\1$/, "$2").trim();
const bundlePathProblem = (installDir) => (v) => {
  const p = bundlePathOf(v);
  const kind = bundleKind(p);
  return !kind ? "폴더 또는 zip 파일을 찾을 수 없습니다" : kind === "dir" ? bundleProblem(p, installDir) : null;
};

/** 압축 파일 → 번들 폴더. 무결성 확인과 압축 풀기를 작업 줄로 보인다 (실패하면 던진다: 호출한 쪽이 입력 화면으로 돌아간다) */
async function prepareBundleZip(zip) {
  ui.screen(`  ${c.bold("새 번들을 준비하는 중입니다")}\n  ${c.gray(zip)}\n`);
  const saved = ui.interruptNote;
  ui.interruptNote = () => `중단되었습니다. 완료하지 못한 작업: ${ui.current?.label ?? "새 번들 준비"}. 설치 폴더는 바뀌지 않았습니다. install.cmd를 다시 실행하세요.`;
  try { return await unpackZip(zip); } finally { ui.interruptNote = saved; }
}

async function unpackZip(zip) {
  if (existsSync(`${zip}.sha256`)) {
    await ui.task("무결성 확인", async () => {
      if ((await checkZipSha(zip)).status === "mismatch") {
        throw Object.assign(new Error("sha256 mismatch"), { why: ".sha256 파일의 값과 다릅니다", fix: "zip 파일을 다시 복사하거나 내려받으세요" });
      }
    });
  } else {
    // 직접 옮긴 zip 만 따로 다니는 경우가 흔하다: 경고 줄을 남기고 계속한다 (D1)
    await ui.task("무결성 확인", async () => { throw new Error("무결성 파일(.sha256)이 없습니다"); }, { warn: "확인을 건너뜁니다" });
  }
  let dir = "";
  await ui.task("번들 압축 풀기", async () => {
    dir = await extractBundle(zip, updateTmpRoot());
  });
  return dir;
}

/** 입력 화면: 새 번들의 위치 → { dir, source }. Esc 는 null (메뉴로 돌아간다) */
async function askBundle(reg) {
  let value = latestBundleZip(bundleDownloadsDir()) ?? "";
  let error = "";
  for (;;) {
    const v = await ui.input("업데이트할 새 번들의 위치를 입력하세요", {
      note: "압축을 푼 번들 폴더 또는 oxygen-pi-YYYYMMDD.zip 파일 경로", initial: value, validate: bundlePathProblem(reg.installDir), error,
    });
    if (v === BACK) return null;
    value = v;
    const source = resolve(bundlePathOf(v));
    if (bundleKind(source) === "dir") return { dir: source, source };
    try {
      return { dir: await prepareBundleZip(source), source };
    } catch (e) {
      // 작업 줄이 보인 원인과 같은 말을 입력 화면의 오류 줄로 다시 보이고 입력 화면으로 돌아간다
      error = e?.why ? `무결성 확인에 실패했습니다: ${e.why}` : String(e?.message ?? e);
    }
  }
}

/** 새 번들의 패치 노트를 본 화면에 보인다 (상태 점검 출력과 같은 방식: 화면 밖 출력 + 계속) */
async function showPatchNotes(notes) {
  const wrap = (l) => {
    const ind = l.match(/^ */)[0];
    return wrapText(l.slice(ind.length), 76 - ind.length - (ind ? 2 : 0)).map((x, i) => (ind ? ind + (i ? "  " : "") : "") + (ind ? x : c.bold(x)));
  };
  await ui.outside(() => {
    for (const l of notes.lines) for (const x of l.trim() ? wrap(l) : [""]) ui.out.write(x ? `  ${x}\n` : "\n");
  }, { title: notes.title });
}

/**
 * 업데이트 확인 (중간 위험: 덮어쓰기). 패치 노트가 있으면 확인 바로 앞에 보인다.
 * source: 설치 폴더에서 입력한 새 번들의 위치 (이 번들로 직접 실행했으면 null). 방금 메뉴에서 선택했고 설정이 유지되며
 * 이전 번들로 되돌릴 수 있어 초기 포커스는 '업데이트 시작' (§7.8)
 */
async function confirmUpdate(reg, bundle, source) {
  const next = bundle === ROOT ? VERSION : readFileSync(join(bundle, "VERSION"), "utf8").trim();
  const notes = readPatchNotes(bundle);
  if (notes) await showPatchNotes(notes);
  const same = versionNote(reg.version, next);
  return ui.confirm(`${source ? "새" : "이"} 번들(v${next})로 설치 폴더를 업데이트할까요?`, {
    yes: "업데이트 시작", no: "업데이트 취소", level: "medium", danger: false, initial: true,
    summary: [
      ["설치 폴더", reg.installDir],
      source ? ["새 번들", source] : null,
      ["교체", "프로그램 파일"], ["유지", "oxy.env, LLM 연결, DB 연결, 비밀번호와 API 키, 스킬 설정, 세션"],
      ["버전", `v${reg.version ?? "?"}에서 v${next}으로${same ? ` · ${same}` : ""}`],
      notes ? ["패치 노트", `v${notes.version ?? next} (${notes.items}개 항목)`] : null,
    ].filter(Boolean),
    detail: { yes: "이전 버전으로 돌아가려면 이전 번들의 install.cmd로 업데이트하세요.",
      no: "변경 없이 설치 관리 메뉴로 돌아갑니다." },
  });
}

/**
 * 설치 폴더에서 실행한 업데이트: 새 번들을 고르고 확인한 뒤 새 번들의 설치 화면으로 넘긴다.
 * 이 설치 화면이 실행되는 동안에는 설치 폴더의 node.exe · oxy-tui.exe 가 잠겨 있어 여기서는 복사하지 않는다.
 * 넘김 스크립트(install.cmd · install.sh 가 정한 OXY_UPDATE_HANDOFF)를 쓰고 끝나면, 런처가 새 번들의 `install.cmd --update` 로 넘긴다.
 * 돌려주는 값: 종료 코드 (넘겼을 때) · null (취소: 메뉴로 돌아간다)
 */
async function updateFromInstallFolder(reg) {
  setFrame(null, undefined, undefined, ["설치 관리", "업데이트"]);
  const picked = await askBundle(reg);
  if (!picked) return null;
  setFrame(null, undefined, undefined, ["설치 관리", "업데이트"]);
  if (!(await confirmUpdate(reg, picked.dir, picked.source))) return null;
  const handoff = process.env.OXY_UPDATE_HANDOFF;
  if (handoff) {
    writeHandoff(handoff, picked.dir);
    ui.screen(`  ${c.bold("새 번들의 설치 화면으로 넘어갑니다")}\n`);
  } else {
    // node 로 직접 실행해서 런처가 없다: 넘기지 않고 할 일을 알린다
    ui.screen(`  ${c.bold("새 번들 폴더에서 install.cmd --update 를 실행하세요:")}\n  ${picked.dir}\n`);
  }
  return 0;
}

async function manage(reg, { autoUpdate = false } = {}) {
  for (;;) {
    setFrame(null, undefined, undefined, "설치 관리");
    const sameBundle = sys.isSameDir(ROOT, reg.installDir);
    // 새 번들의 `install.cmd --update`: 메뉴와 확인은 설치 폴더에서 이미 거쳤다. 한 번만 쓰고, 취소하면 평소 메뉴로 돌아간다
    const handedOver = autoUpdate;
    autoUpdate = false;
    // 줄 입력 모드의 번호는 항상 1~5. `종료` 는 줄 입력 모드에만 있다 (화면에서는 Esc)
    const choice = handedOver ? "update" : await ui.select("어떤 작업을 할까요?", [
      { label: "다시 설정", value: "reconfigure",
        detail: ["LLM 연결, 모델, GitLab, PATH·바로가기를 순서대로 다시 설정합니다.", "한 항목만 변경하려면 tweak.cmd를 사용하세요."] },
      { label: "상태 점검", value: "verify", detail: ["도구, 설정, LLM 연결이 정상인지 확인합니다.", "설정은 변경되지 않습니다."] },
      { label: "업데이트", value: "update", hint: sameBundle ? "새 번들 위치 입력" : `v${reg.version ?? "?"}에서 v${VERSION}으로`,
        detail: ["프로그램 파일만 교체합니다. 설정과 DB 연결은 유지됩니다."] },
      { label: "제거", value: "uninstall",
        detail: reg.copied
          ? ["! 설치 폴더와 PATH·바로가기 등록을 삭제합니다.", "삭제하면 복구할 수 없습니다. 다음 화면에서 삭제 대상을 확인합니다."]
          : ["PATH·바로가기 등록과 설치 기록을 삭제합니다. 폴더는 그대로 둡니다.", "다음 화면에서 삭제 대상을 확인합니다."] },
      { label: "종료", value: "exit", lineOnly: true },
    ], { back: true, esc: "종료", initial: 0, summary: [
      ["설치 폴더", reg.installDir],
      ["설치 버전", `v${reg.version ?? "?"} (${(reg.updatedAt ?? reg.installedAt ?? "").slice(0, 10)})`],
    ] });
    if (choice === "exit" || choice === BACK) return 0;
    if (choice === "reconfigure") return reconfigure(reg);
    if (choice === "uninstall") { const r = await uninstall(reg); if (r === 0) return 0; continue; }
    if (choice === "verify") {
      const gitBash = reg.gitBash && existsSync(reg.gitBash) ? reg.gitBash : sys.findGitBash();
      await ui.outside(() => sys.runVerify(reg.installDir, gitBash), { title: "상태 점검 (verify)" });
      continue;
    }
    if (choice === "update") {
      // 설치 폴더에서 실행했으면 새 번들을 고르고 그 번들의 설치 화면으로 넘긴다 (복사는 새 번들 쪽에서)
      if (sameBundle) {
        const r = await updateFromInstallFolder(reg);
        if (r === null) continue;
        return r;
      }
      const state = { ...stateFromInstall(reg), copy: true, update: true, doneTitle: "업데이트를 마쳤습니다" };
      setFrame(null, undefined, undefined, ["설치 관리", "업데이트"]);
      if (!handedOver && !(await confirmUpdate(reg, ROOT, null))) continue;
      // 번들에 새로 들어온 선택 구성요소가 있을 때만 선택 화면을 보인다 (설치된 것은 잠금 '설치됨', 새것은 해제 상태)
      const rows = componentRows(state);
      const fresh = rows.filter((r) => !r.header && !r.locked && !r.disabled && hasComponent(r.value, ROOT));
      if (fresh.length) {
        const picked = await ui.multiselect("새로 추가된 구성요소 중 설치할 것을 선택하세요",
          rows.map((r) => (r.header || r.locked ? r : { ...r, checked: false })),
          { note: "이미 설치된 구성요소는 그대로 업데이트됩니다. 새 구성요소만 선택하세요." });
        if (picked === BACK) continue;
        state.components = [...readLock(ROOT).filter((e) => e.required).map((e) => e.name), ...picked.filter((n) => n !== "__core")];
        if (picked.includes("sqlcl") && !isInstalled("sqlcl", state.installDir)) state.sqlcl = { action: "bundle" };
      }
      if (!(await stopPsmuxFirst(state.installDir, "업데이트"))) continue;
      state.stage = (finished) => setFrame(null, undefined, undefined, ["설치 관리", finished ? "업데이트 완료" : "업데이트 중"]);
      state.stage(false);
      setInstallInterrupt();
      ui.screen(`  ${c.bold("업데이트하는 중입니다")}\n  ${c.gray(state.installDir)}\n`);
      try {
        await copyFiles(state);
        await ui.task("설정 파일 다시 생성", async () => `${writeSiteConfig(state.installDir, state)}개 파일`);
        await installFontTask(reg);
        // 등록해 둔 Windows Terminal 프로필 · 바탕화면 바로가기는 이 번들의 내용으로 다시 쓴다 (등록하지 않은 것은 만들지 않는다)
        const shell = normShell(state.terminalShell);
        if (reg.terminalProfile) await ui.task("Windows Terminal 프로필 갱신", async () => { reg.terminalProfile = sys.addTerminalProfile(state.installDir, state.gitBash, shell); });
        if (reg.shortcut) await ui.task("바탕화면 바로가기 갱신", async () => { reg.shortcut = sys.addShortcut(state.installDir, state.gitBash, Boolean(reg.terminalProfile), shell); });
        reg.version = VERSION;
        sys.saveRegistry({ ...reg, updatedAt: new Date().toISOString() });
      } catch (e) {
        if (!e?.reported) errorBlock("업데이트하지 못했습니다", e).forEach((l) => ui.print(l));
        await ui.pause();
        continue;
      }
      const passed = await finishWithVerify(state, "업데이트를 마쳤습니다.");
      await done(state, passed);
      return 0;
    }
  }
}

// ------------------------------------------------------------------ main
async function main() {
  ui.intro();
  // 설치 폴더에서 업데이트하며 풀어 둔 하루 넘은 임시 폴더를 지운다 (docs/tui-spec.md §13 D3). 지우지 못해도 설치에는 영향이 없다
  try { cleanupOldUpdates(updateTmpRoot()); } catch { /* 다음에 */ }
  // 넘김으로 시작했다면 런처가 정한 넘김 스크립트 경로가 앞 설치 화면의 것과 같을 수 있다 (install.sh 는 exec 로 넘겨 프로세스 번호가 같다).
  // 남겨 두면 이 설치 화면이 끝난 뒤 런처가 같은 스크립트로 다시 넘기므로 시작할 때 지운다
  if (process.env.OXY_UPDATE_HANDOFF) { try { rmSync(process.env.OXY_UPDATE_HANDOFF, { force: true }); } catch { /* 쓰는 중이면 그대로 */ } }
  const reg = sys.loadRegistry();
  if (reg?.installDir && existsSync(reg.installDir)) {
    // `--update`: 설치 폴더의 install.cmd 가 넘겨 준 새 번들일 때만 쓴다 (등록된 설치가 있고 그 폴더가 이 번들과 다를 때). 아니면 무시한다
    const autoUpdate = process.argv.includes("--update") && !sys.isSameDir(ROOT, reg.installDir);
    return manage(reg, { autoUpdate });
  }
  return install({});
}

// Tweak TUI(installer/tweak.mjs) 가 import 해서 쓸 수 있도록, 직접 실행할 때만 main 을 돈다
export {
  ui, sys, ROOT, VERSION, setFrame, finishWithVerify, reconfigure, stateFromInstall, writeSiteConfig, INTEGRATIONS, INTEGRATION_NAMES,
  stepSqlcl, stepBrowser, stepLlm, stepModel, stepGitlab, stepIntegrate, stepRegister, stepShell, stepMux, muxName,
  applyOptional, applyIntegrations, editTarget, migrateInstalled, pickThinking, kOf, THINKING_HINT, componentRows, copyExcludes,
};

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  // 원격 모드에서는 위치 줄 오른쪽의 [sandbox] 표시가 같은 일을 한다
  if (sys.sandbox && ui.mode === "line") ui.print(c.yellow(`[sandbox] 시스템을 변경하지 않고 다음 폴더에만 기록합니다: ${sys.sandbox}`));
  await ui.run(main);
}
