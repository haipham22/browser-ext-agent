#!/bin/bash
# Local SonarQube scan, one project per package (D109). Needs a running SonarQube and sonar-scanner on PATH.
# A temporary analysis token is minted with the admin login and revoked on exit; neither is ever printed.
#   SONAR_HOST_URL=http://localhost:9000 SONAR_ADMIN_PASSWORD=... bash deployment/local/harness/sonar-scan.sh
set -uo pipefail
HOST=${SONAR_HOST_URL:-http://localhost:9000}
AUTH="${SONAR_ADMIN_USER:-admin}:${SONAR_ADMIN_PASSWORD:-admin}"
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
NAME="tmp-bea-$$"
TOKEN=$(curl -sf -u "$AUTH" -X POST "$HOST/api/user_tokens/generate" -d "name=$NAME" -d "type=GLOBAL_ANALYSIS_TOKEN" |
  python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])') || { echo "cannot mint a token on $HOST"; exit 1; }
trap 'curl -sf -u "$AUTH" -X POST "$HOST/api/user_tokens/revoke" -d "name=$NAME" >/dev/null; echo "token revoked"' EXIT
status=0
for pkg in shared server extension; do
  KEY="browser-ext-agent-$pkg"
  OUT="${TMPDIR:-/tmp}/sonar-$KEY"
  rm -rf "$OUT" && mkdir -p "$OUT"
  cd "$ROOT/packages/$pkg" || exit 1
  pnpm exec vitest run --coverage --coverage.reporter=lcov --coverage.reportsDirectory="$OUT/lcov" >"$OUT/vitest.log" 2>&1
  echo "$KEY vitest exit=$? $(grep -E 'Tests ' "$OUT/vitest.log" | tr -s ' ')"
  SRC=src
  [ "$pkg" = extension ] && SRC=src,popup,sidepanel,sandbox
  sonar-scanner -Dsonar.host.url="$HOST" -Dsonar.token="$TOKEN" -Dsonar.projectKey="$KEY" -Dsonar.projectName="$KEY" \
    -Dsonar.sources="$SRC" -Dsonar.tests=test -Dsonar.test.inclusions='**/*.test.ts' \
    -Dsonar.exclusions='**/release/**,**/dist/**,**/bin/**,**/node_modules/**,**/coverage/**' \
    -Dsonar.javascript.lcov.reportPaths="$OUT/lcov/lcov.info" \
    -Dsonar.scm.disabled=true -Dsonar.working.directory="$OUT/work" -Dsonar.qualitygate.wait=true >"$OUT/scan.log" 2>&1 || status=1
  echo "$KEY $(grep -oE 'QUALITY GATE STATUS: [A-Z]+' "$OUT/scan.log" || echo 'scan failed, see '"$OUT/scan.log")"
done
exit $status
