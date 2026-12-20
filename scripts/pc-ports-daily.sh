#!/bin/bash
# 每天凌晨 04:30 在后台重新抓取「PC 移植 iOS」名录：
#   - --refresh=1 让 iTunes 搜索/榜单缓存按 20 小时过期，每天真正重新拉一遍，
#     才能发现 App Store 新上架 / 新收录的移植；同日重跑仍命中缓存。
#   - 覆盖写入 data/pc-ports.json；服务端按 mtime 热加载并作废旧价格缓存。
# 由 watchdog.sh 保活；日志 /tmp/pcports-daily.log。
cd /workspace/FGame || exit 1
NVM_BIN="$(ls -d /root/.nvm/versions/node/v22*/bin 2>/dev/null | tail -1)"
[ -n "$NVM_BIN" ] && export PATH="$NVM_BIN:$PATH"
export FGAME_PCPORT_CACHE=/workspace/FGame/data/pcport-cache
LOG=/tmp/pcports-daily.log
LOCK=/tmp/pcports-daily.lock
STAMP="$FGAME_PCPORT_CACHE/daily-state.txt"
mkdir -p "$FGAME_PCPORT_CACHE"

run_once() {
  local day rc n
  day=$(date +%F)
  echo "[pcports-daily] $day $(date +%T) start" >> "$LOG"
  flock -n "$LOCK" node scripts/build-pc-ports.mjs --stage=all --refresh=1 >> "$LOG" 2>&1
  rc=$?
  if [ "$rc" -eq 0 ]; then
    echo "$day" > "$STAMP"
    n=$(node -e 'try{console.log(require("/workspace/FGame/data/pc-ports.json").games.length)}catch{console.log("?")}' 2>/dev/null)
    echo "[pcports-daily] $day $(date +%T) done games=$n" >> "$LOG"
  else
    echo "[pcports-daily] $day $(date +%T) failed rc=$rc" >> "$LOG"
  fi
  return "$rc"
}

while true; do
  now=$(date +%s)
  target=$(date -d "today 04:30" +%s 2>/dev/null || echo 0)
  last=$(cat "$STAMP" 2>/dev/null || echo "")
  if [ "$now" -ge "$target" ] && [ "$last" != "$(date +%F)" ]; then
    run_once
    if [ $? -ne 0 ]; then
      sleep 7200   # 失败 2 小时后再试
      continue
    fi
  fi
  sleep 600
done
