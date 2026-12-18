#!/bin/bash
# 由 marvis-sync-served.timer 触发：探测上游返回的 model 名并同步 SERVED_BY_SLOT。
# 有变化（SERVED_BY_SLOT 被改写）就重启 magpie 让新名单生效。
set -u
cd /opt/magpie-marvis-2api || exit 1
export HOME=/opt/magpie
export MARVIS_USKEY_URL=http://127.0.0.1:4617/uskey
LOG=/var/log/marvis-sync-served.log
OUT=$(node scripts/sync-served.mjs --write 2>&1)
echo "=== $(date '+%F %T') ===" >> "$LOG"
echo "$OUT" >> "$LOG"
if echo "$OUT" | grep -q "已写入"; then
  systemctl restart magpie
  echo "$(date '+%F %T') changed → restarted magpie" >> "$LOG"
else
  echo "$(date '+%F %T') nochange" >> "$LOG"
fi
