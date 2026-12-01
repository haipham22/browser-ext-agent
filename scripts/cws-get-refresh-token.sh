#!/usr/bin/env bash
# One-time OAuth helper: obtain a Google refresh token with the
# chromewebstore scope, for scripts/cws-upload.sh (Chrome Web Store Upload API).
# Needs CWS_CLIENT_ID + CWS_CLIENT_SECRET from a Google Cloud OAuth "Desktop"
# client (see docs/cws-upload-api-setup.md).
set -euo pipefail

: "${CWS_CLIENT_ID:?set CWS_CLIENT_ID}"
: "${CWS_CLIENT_SECRET:?set CWS_CLIENT_SECRET}"

PORT=8899
SCOPE="https://www.googleapis.com/auth/chromewebstore"

echo "1) Open this URL in a browser, approve, and it will redirect back here:"
echo
echo "https://accounts.google.com/o/oauth2/v2/auth?client_id=${CWS_CLIENT_ID}&redirect_uri=http://localhost:${PORT}&response_type=code&scope=${SCOPE}&access_type=offline&prompt=consent"
echo

# single-request loopback catcher
CODE=$(timeout 180 python3 - "$PORT" <<'PY'
import http.server, sys, urllib.parse
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        self.server.code = q.get("code", [""])[0]
        self.send_response(200); self.end_headers()
        self.wfile.write(b"<h1>OK — you can close this tab.</h1>")
    def log_message(self, *a): pass
srv = http.server.HTTPServer(("127.0.0.1", int(sys.argv[1])), H)
print("waiting for OAuth redirect on localhost:" + sys.argv[1] + " …", file=sys.stderr)
srv.handle_request()
print(srv.code if hasattr(srv, "code") else "", file=sys.stdout)
PY
)

[ -n "$CODE" ] || { echo "no code received"; exit 1; }

curl -s https://oauth2.googleapis.com/token \
  -d client_id="$CWS_CLIENT_ID" \
  -d client_secret="$CWS_CLIENT_SECRET" \
  -d code="$CODE" \
  -d grant_type=authorization_code \
  -d redirect_uri="http://localhost:${PORT}" \
  | python3 -c "import json,sys; d=json.load(sys.stdin); print('refresh_token:', d.get('refresh_token','MISSING — see docs/cws-upload-api-setup.md')); print('access ok:', 'access_token' in d)"
