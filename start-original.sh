#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
base="$HOME/.local/share/brit-lms-local"
nodebin="$(command -v node)"
[[ -s "$base/verified-copy.json" && -s "$base/mongodb/WiredTiger" ]] || exit 1
running() { ss -H -ltn "sport = :$1" | grep -q .; }
launch() {
  local unit="$1"
  shift
  systemd-run --user --quiet --collect --unit="$unit" --working-directory="$PWD"     -p UMask=0077 -p StandardOutput=null -p StandardError=null "$@"
}
if ! running 27028; then
  launch brit-original-mongo "$PWD/node_modules/.cache/mongodb-memory-server/mongod-x64-ubuntu-7.0.24"     --dbpath "$base/mongodb" --bind_ip 127.0.0.1 --port 27028 --storageEngine wiredTiger --auth
  for i in {1..50}; do running 27028 && break; sleep .2; done
fi
if ! running 5001; then
  [[ -f dist/app.js ]] || npm run build
  launch brit-original-api "$nodebin" "$PWD/scripts/safe-original.cjs"
fi
ready() { curl --noproxy '*' -fsS http://127.0.0.1:5001/local-status 2>/dev/null | grep -q '"mode":"original-local","connected":true'; }
for i in {1..30}; do ready && break; sleep .4; done
ready || { echo "Original local API unavailable. Check port 5001 and local MongoDB."; exit 1; }
if ! running 5173; then
  cd ../BritInstitute-LMS-Front
  launch brit-original-front /usr/bin/env VITE_API_URL=http://localhost:5001/api "$nodebin" "$PWD/node_modules/vite/bin/vite.js" --host localhost --port 5173 --strictPort
fi
echo 'Original local LMS · http://localhost:5173/login'
