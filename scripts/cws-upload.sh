#!/usr/bin/env bash
# Upload (and optionally publish) the extension zip to the Chrome Web Store
# via the official Upload API — no browser needed, CI-able.
# Env: CWS_EXTENSION_ID, CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN
# (see deployment/.env.example + docs/cws-upload-api-setup.md)
# Usage: scripts/cws-upload.sh <path/to/zip> [publish]
set -euo pipefail

ZIP="${1:?usage: cws-upload.sh <zip> [publish]}"
ACTION="${2:-upload-only}"

: "${CWS_EXTENSION_ID:?set CWS_EXTENSION_ID}"
: "${CWS_CLIENT_ID:?set CWS_CLIENT_ID}"
: "${CWS_CLIENT_SECRET:?set CWS_CLIENT_SECRET}"
: "${CWS_REFRESH_TOKEN:?set CWS_REFRESH_TOKEN}"

ACCESS=$(curl -s https://oauth2.googleapis.com/token \
  -d client_id="$CWS_CLIENT_ID" \
  -d client_secret="$CWS_CLIENT_SECRET" \
  -d refresh_token="$CWS_REFRESH_TOKEN" \
  -d grant_type=refresh_token \
  | python3 -c "import json,sys; print(json.load(sys.stdin)['access_token'])")

echo "uploading $(basename "$ZIP") → item $CWS_EXTENSION_ID …"
HTTP=$(curl -s -o /tmp/cws-upload-resp.json -w "%{http_code}" \
  -X PUT \
  -H "Authorization: Bearer $ACCESS" \
  -H "x-goog-api-version: 2" \
  -T "$ZIP" \
  "https://www.googleapis.com/upload/chromewebstore/v1.1/items/$CWS_EXTENSION_ID")
echo "upload http $HTTP"; cat /tmp/cws-upload-resp.json; echo

if [ "$HTTP" != "200" ] && [ "$HTTP" != "204" ]; then exit 1; fi

if [ "$ACTION" = "publish" ]; then
  echo "publishing (public) …"
  curl -s -X POST \
    -H "Authorization: Bearer $ACCESS" \
    -H "x-goog-api-version: 2" \
    -H "Content-Length: 0" \
    "https://www.googleapis.com/chromewebstore/v1.1/items/$CWS_EXTENSION_ID/publish"
  echo
fi
