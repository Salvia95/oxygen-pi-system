#!/usr/bin/env bash
# 커밋 직전 테스트 진입점 (salvia.json scm.pre_commit.harness 가 `bash tests/precommit.sh` 로 부른다. 저장소 루트에서 실행).
#   종료코드: 0 통과 / 1 테스트 실패 / 2 판정 불가 (선행 조건 없음)
# 1. Windows 런타임(./runtime/node/node.exe + just)이 있으면 `just test` 그대로.
# 2. 없으면(Linux 클라우드 세션) 이식 가능한 부분만 Linux node 로 돌린다. 단위 테스트 파일 목록은 justfile 의 `unit` 과 맞춘다.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 2

# 1. Windows 런타임
if [[ -x ./runtime/node/node.exe ]]; then
  if command -v just >/dev/null 2>&1; then exec just test; fi
  if [[ -x ./bin/just.exe ]]; then exec ./bin/just.exe test; fi
fi

# 2. Linux 부분 집합
echo "NOTE: Windows runtime absent — running the Linux subset; not run here: e2e (tests/e2e-mock.sh), unit tests '설치 폴더에서 업데이트 (tui-spec §13)' (needs Windows tar.exe) and 'oxy-jobs 중지 요청' (relies on Windows directory-listing order)"

missing=0
if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: node 가 PATH 에 없음 → Node 22 이상을 설치하고 PATH 에 추가하세요 (예: /opt/node22/bin)" >&2
  missing=1
fi
if [[ ! -d vendor/pi/node_modules/@earendil-works/pi-coding-agent ]]; then
  echo "ERROR: vendor/pi/node_modules/@earendil-works/pi-coding-agent 없음 → manifest/pi-package-lock.json 으로 vendor/pi 에 npm ci (scripts/fetch-bundle.sh 의 install_npm 과 같게: package.json 을 쓰고 lock 을 package-lock.json 으로 복사한 뒤 npm ci --ignore-scripts --omit=dev --no-audit --no-fund)" >&2
  missing=1
fi
if [[ "$(git rev-parse --is-shallow-repository 2>/dev/null)" != "false" ]]; then
  echo "ERROR: 얕은 클론이거나 git 저장소가 아님 → git fetch --unshallow" >&2
  missing=1
fi
[[ $missing -eq 0 ]] || exit 2

bash tests/repo-hygiene.sh || exit 1
node tests/board-check.mjs || exit 1
TZ=Asia/Seoul node --experimental-strip-types --no-warnings --test \
  --test-skip-pattern='^설치 폴더에서 업데이트 \(tui-spec §13\)' \
  --test-skip-pattern='^oxy-jobs 중지 요청:' \
  tests/unit-extensions.test.ts tests/unit-tui.test.mjs tests/unit-upgrade.test.mjs tests/unit-verify-vcrt.test.mjs tests/unit-fs-retry.test.mjs tests/unit-scenario-eval.test.mjs tests/unit-prompt-snapshots.test.mjs tests/unit-env-sh.test.mjs || exit 1
