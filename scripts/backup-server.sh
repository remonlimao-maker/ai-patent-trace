#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKUP_ROOT="${PATENT_TRACE_BACKUP_DIR:-$PROJECT_ROOT/backups}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
REASON="${1:-manual}"
MODE="${2:-full}"
CORE_KEEP="${PATENT_TRACE_CORE_BACKUPS:-3}"
FULL_KEEP="${PATENT_TRACE_FULL_BACKUPS:-7}"
WAS_RUNNING=0

if [[ ! "$REASON" =~ ^[A-Za-z0-9_-]+$ ]]; then
  echo "备份原因只能包含字母、数字、下划线或短横线。" >&2
  exit 1
fi
if [[ "$MODE" != "core" && "$MODE" != "full" ]]; then
  echo "用法：$0 [reason] [core|full]" >&2
  exit 1
fi
if [[ ! "$CORE_KEEP" =~ ^[1-9][0-9]*$ || ! "$FULL_KEEP" =~ ^[1-9][0-9]*$ ]]; then
  echo "备份保留数量必须是正整数。" >&2
  exit 1
fi

ARCHIVE="$BACKUP_ROOT/ai-patent-trace_${STAMP}_${REASON}_${MODE}.tar.gz"
TMP_ARCHIVE="$ARCHIVE.tmp"

mkdir -p "$PROJECT_ROOT/data" "$BACKUP_ROOT"
chmod 700 "$PROJECT_ROOT/data" "$BACKUP_ROOT"

exec 9>"$BACKUP_ROOT/.backup.lock"
if ! flock -w 1800 9; then
  echo "等待其他备份结束超时，本次备份未执行。" >&2
  exit 1
fi

cd "$PROJECT_ROOT"

# 夜间完整备份在低峰时段按小时重试。最近已有完整备份，或 AI 任务仍在
# 运行时直接跳过，避免重复占用磁盘或中断模型调用。
if [[ "$REASON" == "daily" && "$MODE" == "full" ]]; then
  if find "$BACKUP_ROOT" -maxdepth 1 -type f \( -name 'ai-patent-trace_*_full.tar.gz' -o -name 'ai-patent-trace_*_predeploy.tar.gz' \) -mmin -360 -print -quit | grep -q .; then
    echo "最近 6 小时已有完整备份，本轮无需重复创建。"
    exit 0
  fi
  if docker compose ps --status running --services 2>/dev/null | grep -qx app; then
    set +e
    docker compose exec -T app node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('/app/data/patent-trace.sqlite',{readOnly:true});const active=new Set(['queued','running','cancelling','rescreening']);let busy=false;for(const table of ['runs','scan_runs'])for(const row of db.prepare('SELECT body FROM '+table).iterate()){try{if(active.has(JSON.parse(row.body).status)){busy=true;break}}catch{}}process.exit(busy?3:0)" >/dev/null 2>&1
    BUSY_STATUS=$?
    set -e
    if [[ "$BUSY_STATUS" -eq 3 ]]; then
      echo "检测到扫描、拆解或分析任务正在运行，夜间完整备份已安全跳过，下一时段会自动重试。"
      exit 0
    elif [[ "$BUSY_STATUS" -ne 0 ]]; then
      echo "无法确认后台任务状态，为避免中断任务，本轮完整备份未执行。" >&2
      exit 1
    fi
  fi
fi

if docker compose ps --status running --services 2>/dev/null | grep -qx app; then
  WAS_RUNNING=1
  docker compose stop app >/dev/null
fi

restart_app() {
  if [[ "$WAS_RUNNING" -eq 1 ]]; then
    docker compose start app >/dev/null || true
  fi
}
cleanup_on_exit() {
  restart_app
  if [[ -f "$TMP_ARCHIVE" ]]; then rm -f -- "$TMP_ARCHIVE"; fi
}
trap cleanup_on_exit EXIT

STARTED_AT=$SECONDS
TAR_EXCLUDES=(--exclude='./swift-cache' --exclude='./settings.json')
if [[ "$MODE" == "core" ]]; then
  TAR_EXCLUDES+=(--exclude='./scan-archive')
fi
tar "${TAR_EXCLUDES[@]}" -C "$PROJECT_ROOT/data" -czf "$TMP_ARCHIVE" .
mv "$TMP_ARCHIVE" "$ARCHIVE"
chmod 600 "$ARCHIVE"

restart_app
WAS_RUNNING=0
trap - EXIT

prune_backups() {
  local keep="$1" kind="$2" index=0 file
  while IFS= read -r file; do
    ((index+=1))
    if (( index > keep )); then rm -f -- "$file"; fi
  done < <(
    if [[ "$kind" == "core" ]]; then
      find "$BACKUP_ROOT" -maxdepth 1 -type f -name 'ai-patent-trace_*_core.tar.gz' -print | sort -r
    else
      find "$BACKUP_ROOT" -maxdepth 1 -type f \( -name 'ai-patent-trace_*_full.tar.gz' -o -name 'ai-patent-trace_*_predeploy.tar.gz' \) -print | sort -r
    fi
  )
}

if [[ "$MODE" == "core" ]]; then prune_backups "$CORE_KEEP" core; else prune_backups "$FULL_KEEP" full; fi
SIZE="$(du -h "$ARCHIVE" | awk '{print $1}')"
echo "$ARCHIVE ($SIZE，耗时 $((SECONDS-STARTED_AT)) 秒)"
