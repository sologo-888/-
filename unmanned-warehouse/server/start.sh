#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [ ! -f .env ]; then cp .env.example .env; fi
export UW_ENV="${UW_ENV:-dev}"
if [ ! -f ../web/dist/index.html ]; then
  npm --prefix ../web run build
fi
exec node --import tsx src/index.ts
