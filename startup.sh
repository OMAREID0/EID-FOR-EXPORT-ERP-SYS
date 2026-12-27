#!/bin/sh
set -eu
cd /workspace
node scripts/preview.mjs stop || true
if curl -sf -o /dev/null --max-time 2 http://127.0.0.1:8080/; then
  exit 0
fi
# The first time, the sign-in page asks for a password. PLANT_ADMIN_PASSWORD sets it beforehand.
npm run dev >>/tmp/app-startup.log 2>&1 &
