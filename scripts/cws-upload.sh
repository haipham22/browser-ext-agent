#!/usr/bin/env bash
# Upload (and optionally publish) the extension zip to the Chrome Web Store
# via the official Chrome Web Store API v2 — no browser needed, CI-ready.
# Env: CWS_PUBLISHER_ID, CWS_EXTENSION_ID, CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN
# Optional env: CWS_ALLOW_PENDING=1 (exit 0 with warning if an earlier submission is pending review)
# Usage: scripts/cws-upload.sh <path/to/zip> [upload-only | publish | staged]
set -euo pipefail

ZIP="${1:?usage: cws-upload.sh <zip> [upload-only | publish | staged]}"
ACTION="${2:-upload-only}"

: "${CWS_PUBLISHER_ID:?set CWS_PUBLISHER_ID}"
: "${CWS_EXTENSION_ID:?set CWS_EXTENSION_ID}"
: "${CWS_CLIENT_ID:?set CWS_CLIENT_ID}"
: "${CWS_CLIENT_SECRET:?set CWS_CLIENT_SECRET}"
: "${CWS_REFRESH_TOKEN:?set CWS_REFRESH_TOKEN}"

if [ ! -f "$ZIP" ]; then
  echo "error: zip file not found: $ZIP" >&2
  exit 1
fi

RESP_FILE="$(mktemp -t cws-resp.XXXXXX)"
trap 'rm -f "$RESP_FILE"' EXIT

TOKEN_HTTP=$(curl -sS -o "$RESP_FILE" -w "%{http_code}" https://oauth2.googleapis.com/token \
  -d client_id="$CWS_CLIENT_ID" \
  -d client_secret="$CWS_CLIENT_SECRET" \
  -d refresh_token="$CWS_REFRESH_TOKEN" \
  -d grant_type=refresh_token)

if [ "$TOKEN_HTTP" != "200" ]; then
  echo "oauth token exchange failed (http $TOKEN_HTTP):" >&2
  cat "$RESP_FILE" >&2; echo >&2
  exit 1
fi

ACCESS=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["access_token"])' "$RESP_FILE")
ITEM_PATH="publishers/${CWS_PUBLISHER_ID}/items/${CWS_EXTENSION_ID}"

check_pending_or_fail() {
  local step="$1" http="$2"
  if [ "${CWS_ALLOW_PENDING:-0}" = "1" ] && python3 -c '
import sys
body = open(sys.argv[1], encoding="utf-8", errors="replace").read().lower()
sys.exit(0 if ("pending review" in body or "in_review" in body or "pending_review" in body or "already being reviewed" in body) else 1)
' "$RESP_FILE"; then
    echo "WARN: $step skipped (http $http) — an earlier submission is still pending review on Chrome Web Store:"
    cat "$RESP_FILE"; echo
    exit 0
  fi
  echo "error: $step failed (http $http):" >&2
  cat "$RESP_FILE" >&2; echo >&2
  exit 1
}

echo "uploading $(basename "$ZIP") → $ITEM_PATH …"
HTTP=$(curl -sS -o "$RESP_FILE" -w "%{http_code}" \
  -X POST \
  -H "Authorization: Bearer $ACCESS" \
  -H "Content-Type: application/zip" \
  --data-binary "@$ZIP" \
  "https://chromewebstore.googleapis.com/upload/v2/${ITEM_PATH}:upload")
echo "upload http $HTTP"; cat "$RESP_FILE"; echo

if [ "$HTTP" != "200" ]; then
  check_pending_or_fail "upload" "$HTTP"
fi

STATE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("uploadState",""))' "$RESP_FILE")
for _ in $(seq 1 12); do
  if [ "$STATE" = "SUCCEEDED" ]; then break; fi
  if [ "$STATE" != "IN_PROGRESS" ]; then
    echo "error: unexpected uploadState=$STATE" >&2
    exit 1
  fi
  sleep 5
  HTTP=$(curl -sS -o "$RESP_FILE" -w "%{http_code}" \
    -H "Authorization: Bearer $ACCESS" \
    "https://chromewebstore.googleapis.com/v2/${ITEM_PATH}:fetchStatus")
  STATE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("lastAsyncUploadState",""))' "$RESP_FILE")
  echo "poll uploadState=$STATE (http $HTTP)"
done

if [ "$STATE" != "SUCCEEDED" ]; then
  echo "error: upload did not finish in time (uploadState=$STATE)" >&2
  exit 1
fi

if [ "$ACTION" = "publish" ] || [ "$ACTION" = "staged" ]; then
  PUB_TYPE="DEFAULT_PUBLISH"
  [ "$ACTION" = "staged" ] && PUB_TYPE="STAGED_PUBLISH"
  echo "submitting for review ($PUB_TYPE) …"
  HTTP=$(curl -sS -o "$RESP_FILE" -w "%{http_code}" \
    -X POST \
    -H "Authorization: Bearer $ACCESS" \
    -H "Content-Type: application/json" \
    -d "{\"publishType\":\"${PUB_TYPE}\"}" \
    "https://chromewebstore.googleapis.com/v2/${ITEM_PATH}:publish")
  echo "publish http $HTTP"; cat "$RESP_FILE"; echo
  if [ "$HTTP" != "200" ]; then
    check_pending_or_fail "publish" "$HTTP"
  fi
fi
