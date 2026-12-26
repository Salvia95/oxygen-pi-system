// bash 명령 글 → 그 안에서 실제로 실행되는 프로그램들. 도구 사용 · sleep · push 를 셀 때 쓴다 (recorder.mjs · task.mjs).
// 반복문 · 조건문 · ( ) · { } · $( ) · bash -c · timeout · env · npx · xargs · fd -x 로 감싼 것도 안의 프로그램으로 본다. 따옴표 안의 글과 heredoc 본문은 명령이 아니다.
// bash 를 완전히 해석하지는 않는다: 변수에 담은 명령($CMD) · 별칭 · 함수 안쪽 이름은 알 수 없다.

/** 낱말과 구분 기호로 나눈다. 큰따옴표 안의 $( ) · ` ` 는 그 안의 명령을 inner 로 따로 돌려준다 */
function lex(cmd) {
  const toks = [], inner = [];
  let cur = "", has = false;
  const flush = () => { if (has) toks.push({ w: cur }); cur = ""; has = false; };
  const op = (o) => { flush(); toks.push({ op: o }); };
  /** i 는 여는 괄호 다음. 짝이 되는 ) 의 자리 */
  const close = (s, i) => { let d = 1, q = null; for (; i < s.length; i++) { const c = s[i]; if (q) { if (c === "\\" && q === '"') i++; else if (c === q) q = null; } else if (c === "\\") i++; else if (c === "'" || c === '"') q = c; else if (c === "(") d++; else if (c === ")" && --d === 0) return i; } return s.length; };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i], two = cmd.slice(i, i + 2);
    if (c === "\\") { if (cmd[i + 1] === "\n") { i++; continue; } cur += cmd[++i] ?? ""; has = true; continue; }
    if (c === "'") { const e = cmd.indexOf("'", i + 1); cur += cmd.slice(i + 1, e < 0 ? undefined : e); has = true; i = e < 0 ? cmd.length : e; continue; }
    if (c === '"') {
      has = true;
      for (i++; i < cmd.length && cmd[i] !== '"'; i++) {
        if (cmd[i] === "\\") { cur += cmd[++i] ?? ""; continue; }
        if (cmd.startsWith("$(", i) && cmd[i + 2] !== "(") { const e = close(cmd, i + 2); inner.push(cmd.slice(i + 2, e)); i = e; continue; }
        if (cmd[i] === "`") { const e = cmd.indexOf("`", i + 1); inner.push(cmd.slice(i + 1, e < 0 ? undefined : e)); i = e < 0 ? cmd.length : e; continue; }
        cur += cmd[i];
      }
      continue;
    }
    if (two === "$(" || two === "<(" || two === ">(") { const e = close(cmd, i + 2); if (cmd[i + 2] !== "(") inner.push(cmd.slice(i + 2, e)); cur += "$"; has = true; i = e; continue; }
    if (c === "`") { const e = cmd.indexOf("`", i + 1); inner.push(cmd.slice(i + 1, e < 0 ? undefined : e)); cur += "$"; has = true; i = e < 0 ? cmd.length : e; continue; }
    if (c === "#" && !has) { const e = cmd.indexOf("\n", i); i = e < 0 ? cmd.length : e - 1; continue; }
    if (two === "&&" || two === "||" || two === ";;") { op(two); i++; continue; }
    if (two === "&>" || two === ">&" || two === "|&") { if (two === "|&") op("|"); else { cur += two; has = true; } i++; continue; }
    if (c === "&" && /[<>]$/.test(cur)) { cur += c; continue; }
    if (";|&\n()".includes(c)) { op(c === "\n" ? ";" : c); continue; }
    if (/\s/.test(c)) { flush(); continue; }
    cur += c; has = true;
  }
  flush();
  return { toks, inner };
}

const LEAD = new Set(["if", "then", "else", "elif", "while", "until", "do", "!", "{", "time"]);   // 이 낱말 뒤가 명령이다
const NOT_CMD = new Set(["for", "select", "case", "function", "fi", "done", "esac", "}", "in"]);     // 이 조각은 명령이 아니다
/** 앞에 붙어 다른 명령을 실행하는 프로그램 → 값을 따로 받는 옵션 · 명령 앞에 오는 자기 인자 수 */
const WRAP = {
  env: { val: ["-u", "--unset", "-C", "--chdir", "-S"] }, timeout: { val: ["-k", "--kill-after", "-s", "--signal"], args: 1 }, nice: { val: ["-n", "--adjustment"] }, nohup: {}, command: {}, builtin: {}, exec: { val: ["-a"] },
  sudo: { val: ["-u", "-g"] }, winpty: {}, stdbuf: { val: ["-i", "-o", "-e"] }, setsid: {}, npx: { val: ["-p", "--package", "-c"] }, bunx: {}, time: { val: ["-o", "-f"] }, watch: { val: ["-n", "--interval"] },
  xargs: { val: ["-n", "-P", "-I", "-L", "-s", "-d", "-E", "-a", "--max-args", "--max-procs", "--replace", "--delimiter", "--arg-file", "--max-lines"] },
};
const base = (w) => w.replace(/^.*[\\/]/, "").replace(/\.exe$/i, "").replace(/^fdfind$/, "fd");
const EXEC = new Set(["-exec", "-execdir", "-ok", "-okdir", "-x", "-X", "--exec", "--exec-batch"]);

/** 낱말들 → 감싼 것을 벗긴 명령들 (감싼 프로그램 자신은 넣지 않는다) */
function unwrap(words, piped, out) {
  let w = [...words], x = false;
  for (let guard = 0; guard < 20 && w.length; guard++) {
    if (/^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(w[0]) || /^\d*[<>]/.test(w[0])) { w = w.slice(/^\d*(<|>>?|&>)$/.test(w[0]) ? 2 : 1); continue; }
    if (NOT_CMD.has(w[0])) return;
    if (LEAD.has(w[0]) && !(w[0] === "time" && w[1]?.startsWith("-"))) { w = w.slice(1); continue; }
    const h = base(w[0]), k = Object.hasOwn(WRAP, h) ? WRAP[h] : null;
    if (/^(ba|z|da)?sh$/.test(h)) {
      const c = w.findIndex((o, i) => i > 0 && /^-[a-z]*c$/.test(o));
      if (c > 0 && w[c + 1]) { out.push(...commands(w[c + 1])); return; }
      break;
    }
    if (h === "command" && /^-[vV]+$/.test(w[1] ?? "")) break;   // 있는지 묻기만 한다: command 자신이 명령이다
    if (/^(pnpm|yarn|npm|bun)$/.test(h) && /^(exec|dlx|x)$/.test(w[1] ?? "")) { w = w.slice(w[2] === "--" ? 3 : 2); continue; }
    if (!k) break;
    if (h === "xargs") x = true;
    let i = 1;
    for (; i < w.length && w[i].startsWith("-") && w[i] !== "-"; i++) { if (w[i] === "--") { i++; break; } if ((k.val ?? []).includes(w[i])) i++; }
    w = w.slice(i + (k.args ?? 0));
  }
  if (!w.length) return;
  const words2 = [base(w[0]), ...w.slice(1)];
  out.push({ words: words2, piped: piped && !x });
  if (words2[0] === "fd" || words2[0] === "find") { const e = words2.findIndex((o, i) => i > 0 && EXEC.has(o)); if (e > 0 && words2[e + 1]) unwrap(words2.slice(e + 1), false, out); }
}

/** 명령 글 → [{ words: [프로그램, 인자…], piped: 앞 명령의 출력을 받는가 }] */
export function commands(cmd) {
  // heredoc 본문을 뺀다 (cat > a.sh <<'EOF' … EOF). bash <<EOF 로 실행하는 것은 드물어 세지 않는다
  const text = String(cmd ?? "").replace(/(<<-?\s*(['"]?)([A-Za-z_]\w*)\2[^\n]*\n)[\s\S]*?\n\s*\3(?=\s|\)|$)/g, "$1");
  const { toks, inner } = lex(text);
  const out = [];
  let words = [], piped = false, pat = 0;   // pat: case … in 안에서 "값)" 을 명령으로 보지 않는다
  const end = (next) => { if (words[0] === "case") pat = 1; unwrap(words, piped, out); words = []; piped = next === "|"; };
  for (const t of toks) {
    if (t.op === ")" && pat) { words = []; piped = false; continue; }
    if (t.op) { if (t.op === ";;") pat = 1; end(t.op); continue; }
    if (t.w === "esac") pat = 0;
    words.push(t.w);
  }
  end("");
  for (const i of inner) out.push(...commands(i));
  return out;
}
