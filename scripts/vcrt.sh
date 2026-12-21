# shellcheck shell=bash
# VC++ 2015-2022 런타임 DLL 점검 함수 (함수만 정의한다. verify.sh 가 source 하고 tests/unit-verify-vcrt.test.mjs 가 단독으로 source 한다).
# 필요한 DLL 표: PE import 표로 잰 값 (manifest/tools.lock.tsv: ast-grep 0.51.3, hurl 8.1.0, obscura 0.2.6). 버전을 올리면 다시 잰다.
vcrt_needs() { case "$1" in ast-grep|hurl) echo VCRUNTIME140.dll ;; obscura) echo VCRUNTIME140.dll VCRUNTIME140_1.dll ;; esac; }

# vcrt_missing <label> → 번들 bin/ 과 시스템 폴더 어디에도 없는 DLL 을 ", " 로 이은 문자열 (모두 있으면 빈 문자열)
# 32비트 bash 는 System32 가 SysWOW64 로 바뀌어 보이므로 Sysnative 도 본다.
vcrt_missing() {
  local root dir dll found miss="" dirs=()
  root="${SYSTEMROOT:-C:/Windows}"
  if command -v cygpath >/dev/null 2>&1; then root=$(cygpath -u "$root"); fi
  dirs=("$OXY_HOME/bin" "$root/System32" "$root/Sysnative")
  for dll in $(vcrt_needs "$1"); do
    found=0
    for dir in "${dirs[@]}"; do [[ -f "$dir/$dll" ]] && found=1; done
    (( found )) || miss="${miss:+$miss, }$dll"
  done
  printf '%s' "$miss"
}
