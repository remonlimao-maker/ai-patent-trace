#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKUP_ROOT="${PATENT_TRACE_BACKUP_DIR:-$PROJECT_ROOT/backups}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
REASON="${1:-scheduled}"
ARCHIVE="$BACKUP_ROOT/ai-patent-trace_${STAMP}_${REASON}.tar.gz"
TMP_ARCHIVE="$ARCHIVE.tmp"
WAS_RUNNING=0

mkdir -p "$PROJECT_ROOT/data" "$BACKUP_ROOT"
chmod 700 "$PROJECT_ROOT/data" "$BACKUP_ROOT"

cd "$PROJECT_ROOT"
if docker compose ps --status running --services 2>/dev/null | grep -qx app; then
  WAS_RUNNING=1
  docker compose stop app >/dev/null
fi

restart_app() {
  if [[ "$WAS_RUNNING" -eq 1 ]]; then
    docker compose start app >/dev/null || true
  fi
}
trap restart_app EXIT

tar --exclude='./swift-cache' --exclude='./settings.json' -C "$PROJECT_ROOT/data" -czf "$TMP_ARCHIVE" .
mv "$TMP_ARCHIVE" "$ARCHIVE"
chmod 600 "$ARCHIVE"

restart_app
WAS_RUNNING=0
trap - EXIT

find "$BACKUP_ROOT" -maxdepth 1 -type f -name 'ai-patent-trace_*.tar.gz' -mtime +14 -delete
echo "$ARCHIVE"
