#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."
read -rp 'Original Atlas database name: ' db
read -rp 'Dedicated Atlas read-only username: ' login
read -rsp 'Atlas read-only password (hidden): ' secret
echo
printf '%s\n' "$db" "$login" "$secret" | node -r ts-node/register/transpile-only .preview/server.cjs
