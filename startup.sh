#!/bin/sh
set -eu
cd /workspace
node scripts/preview.mjs stop || true
if curl -sf -o /dev/null --max-time 2 http://127.0.0.1:8080/; then
  exit 0
fi
# First boot only. An existing admin hash is left alone.
export PLANT_ADMIN_PASSWORD="${PLANT_ADMIN_PASSWORD:-818088}"
npm run dev >>/tmp/app-startup.log 2>&1 &
