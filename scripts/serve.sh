#!/bin/bash
# Start the FGame API + web build on port 3000.
#
# 3000 is mandatory: the WorkBuddy publish proxy probes that port, and any
# other port makes the public URL return 504 ("service on port 3000 not
# ready"), which the app shows as an endless loading screen.
cd /workspace/FGame || exit 1
# supervisord / watchdog start us with a minimal PATH where `node` is the
# system Node 18; tsx (and sharp) need Node 20+ ("with { type: "json" }").
# Prefer the nvm-managed Node that interactive shells use.
NVM_BIN="$(ls -d /root/.nvm/versions/node/v22*/bin 2>/dev/null | tail -1)"
[ -n "$NVM_BIN" ] && export PATH="$NVM_BIN:$PATH"
exec env \
  PORT=3000 \
  FGAME_WEB_DIR=/workspace/FGame/client/dist \
  FGAME_PUBLIC_ORIGIN=https://a81bed224b123cc64.app.workbuddy.host \
  FGAME_SHARECODE=73QDIHJLBR \
  FGAME_AUTO_REFRESH=1 \
  FGAME_REFRESH_MS=21600000 \
  node node_modules/.bin/tsx server/src/index.ts
