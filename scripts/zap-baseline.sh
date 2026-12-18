#!/usr/bin/env bash
# Passive ZAP baseline scan of a local production build. Run it inside the
# Firebase emulators after `npm run build` (the ZAP workflow does both):
#
#   ZAP_IMAGE=ghcr.io/zaproxy/zaproxy@sha256:... \
#     npx firebase-tools emulators:exec --only auth,firestore --project demo-wsm \
#     "bash scripts/zap-baseline.sh"
#
# ZAP only crawls and reads responses (no active attacks), and only the local
# server at 127.0.0.1: it never contacts production. Rule levels live in
# .zap/rules.tsv: a FAIL rule that fires fails the scan; WARN rules are
# reported but don't.
set -euo pipefail

: "${ZAP_IMAGE:?set ZAP_IMAGE to a pinned ZAP image}"
PORT="${PORT:-9020}"
TARGET="http://127.0.0.1:${PORT}"
OUT="${OUT:-zap-report}"

mkdir -p "$OUT"
chmod a+rwx "$OUT" # the ZAP container runs as its own user
cp .zap/rules.tsv "$OUT/rules.tsv"

GCLOUD_PROJECT=demo-wsm NEXT_TELEMETRY_DISABLED=1 ZOHO_SMTP_PASS=test-placeholder GEMINI_API_KEY='' \
  node node_modules/next/dist/bin/next start -H 127.0.0.1 -p "$PORT" >"$OUT/next.log" 2>&1 &
SERVER=$!
trap 'kill "$SERVER" 2>/dev/null || true' EXIT

for _ in $(seq 1 60); do
  curl -sf -o /dev/null "$TARGET/terms" && break
  sleep 1
done
curl -sf -o /dev/null "$TARGET/terms" || { echo "Server did not start"; cat "$OUT/next.log"; exit 1; }

# ZAP's CSP rule also fires on our intentional report-only header, so it can't
# gate a missing policy. Check the enforced header directly.
MISSING=0
for page in / /login /book /quote /careers/apply; do
  csp=$(curl -s -D - -o /dev/null "$TARGET$page" | tr -d '\r' | grep -i '^content-security-policy:' || true)
  for directive in "frame-ancestors 'none'" "object-src 'none'" "base-uri 'self'" "form-action 'self'" "script-src "; do
    if [[ "$csp" != *"$directive"* ]]; then
      echo "::error::$page: enforced Content-Security-Policy lacks \"$directive\""
      MISSING=1
    fi
  done
done
[ "$MISSING" -eq 0 ] || exit 1

# -I: warnings don't fail the scan, only FAIL rules do. -m: spider minutes.
set +e
docker run --rm --network host -v "$PWD/$OUT:/zap/wrk:rw" "$ZAP_IMAGE" \
  zap-baseline.py -t "$TARGET" -c rules.tsv -I -m 3 \
  -r report.html -J report.json -w report.md
STATUS=$?
set -e

if grep -qiE 'unhandled|uncaught|TypeError|ReferenceError' "$OUT/next.log"; then
  echo "::warning::The server logged errors during the scan (see next.log in the report artifact)"
fi
exit "$STATUS"
