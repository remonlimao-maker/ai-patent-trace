#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UNIT_ROOT="$PROJECT_ROOT/deploy/systemd"

sudo install -m 0644 "$UNIT_ROOT/ai-patent-trace-backup.service" /etc/systemd/system/ai-patent-trace-backup.service
sudo install -m 0644 "$UNIT_ROOT/ai-patent-trace-backup.timer" /etc/systemd/system/ai-patent-trace-backup.timer
sudo systemctl daemon-reload
sudo systemctl enable --now ai-patent-trace-backup.timer >/dev/null

echo "每日完整备份计划已启用；如后台任务繁忙，会在下一个低峰时段重试。"
