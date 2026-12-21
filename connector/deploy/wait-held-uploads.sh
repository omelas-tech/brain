#!/usr/bin/env bash
# Wait until the connector holds no write whose upload the store put off.
#
#   wait-held-uploads.sh [health-url] [max-seconds]
#
# Exit 0: nothing is held (also when the connector is not running, or is a
# version that does not report it). Exit 3: still held after max-seconds.
# Run on the machine the connector runs on: /health gives the count only to a
# caller that did not come through the proxy.
set -euo pipefail
URL="${1:-http://127.0.0.1:8788/health}"
MAX="${2:-90}"
start=$(date +%s)
said=0
while :; do
  body="$(curl -s --max-time 3 "$URL" || true)"
  read -r copies writes wait_s <<<"$(printf '%s' "$body" | node -e '
    let s = "";
    process.stdin.on("data", (d) => { s += d; }).on("end", () => {
      let h = {};
      try { h = JSON.parse(s).uploads_held || {}; } catch {}
      const n = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.trunc(Number(v))) : 0);
      console.log([n(h.copies), n(h.writes), Math.ceil(n(h.wait_ms) / 1000)].join(" "));
    });')"
  if [ "$copies" -eq 0 ]; then
    if [ "$said" -eq 1 ]; then echo "  the held uploads went through"; fi
    exit 0
  fi
  elapsed=$(( $(date +%s) - start ))
  if [ "$elapsed" -ge "$MAX" ]; then
    echo "  still held after ${elapsed}s: $writes write(s) in $copies working copy/copies" >&2
    exit 3
  fi
  if [ "$said" -eq 0 ]; then
    echo "  $writes write(s) in $copies working copy/copies wait for an upload the store put off (next try in ${wait_s}s): waiting, at most ${MAX}s"
    said=1
  fi
  nap=$(( wait_s + 1 ))
  if [ "$nap" -gt 10 ]; then nap=10; fi
  if [ "$nap" -gt $(( MAX - elapsed )) ]; then nap=$(( MAX - elapsed )); fi
  if [ "$nap" -lt 1 ]; then nap=1; fi
  sleep "$nap"
done
