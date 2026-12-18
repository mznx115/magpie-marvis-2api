#!/bin/bash
# 由 marvis-sync-served.service（systemd timer）触发：
# 探测上游返回的 model 名并同步 SERVED_BY_SLOT；有变化就重启 magpie。
#
# 不用改路径：插件目录从脚本位置推出来（<插件目录>/scripts/这个文件）。
# 可选环境变量：
#   MAGPIE_CONFIG    magpie 配置目录（默认自动找 $HOME/.config/magpie 或 /opt/magpie/.config/magpie）
#   MARVIS_USKEY_URL 出票服务地址（默认 http://127.0.0.1:4617/uskey）
#   MARVIS_SYNC_LOG  日志文件（默认 /var/log/marvis-sync-served.log；非 root 时可换成 $HOME/…）
set -u
DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$DIR" || exit 1
LOG="${MARVIS_SYNC_LOG:-/var/log/marvis-sync-served.log}"

if [ -z "${MAGPIE_CONFIG:-}" ]; then
  for d in "${HOME:-}/.config/magpie" /opt/magpie/.config/magpie /root/.config/magpie /home/*/.config/magpie; do
    if [ -f "$d/plugin-auth.json" ]; then export MAGPIE_CONFIG="$d"; break; fi
  done
fi

OUT=$(node scripts/sync-served.mjs --write 2>&1)
echo "=== $(date '+%F %T') ===" >> "$LOG" 2>/dev/null || echo "=== $(date '+%F %T') ==="
echo "$OUT" >> "$LOG" 2>/dev/null || echo "$OUT"
if echo "$OUT" | grep -q "SYNC_WRITTEN"; then
  systemctl restart magpie
  echo "$(date '+%F %T') changed → restarted magpie" >> "$LOG" 2>/dev/null
else
  echo "$(date '+%F %T') nochange" >> "$LOG" 2>/dev/null
fi
