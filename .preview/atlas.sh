#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."
exec node -r ts-node/register/transpile-only .preview/atlas.cjs
