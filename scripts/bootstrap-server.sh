#!/usr/bin/env bash
set -Eeuo pipefail

if [[ "$(id -u)" -eq 0 ]]; then
  echo "请使用 Ubuntu 默认用户运行本脚本，不要直接使用 root。" >&2
  exit 1
fi

if ! command -v apt-get >/dev/null 2>&1; then
  echo "本脚本仅适用于 Ubuntu/Debian 服务器。" >&2
  exit 1
fi

sudo apt-get update
sudo apt-get install -y ca-certificates docker.io docker-compose-v2 rsync
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"

sudo install -d -m 0750 -o "$USER" -g "$USER" /opt/ai-patent-trace
install -d -m 0700 /opt/ai-patent-trace/data /opt/ai-patent-trace/backups

echo
echo "服务器基础环境已安装。请退出 SSH 后重新登录，使 Docker 用户组权限生效。"
