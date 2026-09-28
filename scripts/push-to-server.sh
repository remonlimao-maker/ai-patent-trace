#!/usr/bin/env bash
set -Eeuo pipefail

if [[ "$#" -lt 2 || "$#" -gt 3 ]]; then
  echo "用法：$0 <user@server-ip> <ssh-private-key> [--public]" >&2
  exit 1
fi

REMOTE="$1"
SSH_KEY="$2"
MODE="${3:-}"
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REMOTE_ROOT="/opt/ai-patent-trace"

if [[ ! -f "$SSH_KEY" ]]; then
  echo "SSH 私钥不存在：$SSH_KEY" >&2
  exit 1
fi
if [[ -n "$MODE" && "$MODE" != "--public" ]]; then
  echo "第三个参数只能是 --public。" >&2
  exit 1
fi

CONTROL_DIRECTORY="$(mktemp -d /tmp/ai-pt-ssh.XXXXXX)"
CONTROL_PATH="$CONTROL_DIRECTORY/control"
SSH=(ssh -i "$SSH_KEY" -o IdentitiesOnly=yes -o ControlMaster=auto -o ControlPersist=120 -o ControlPath="$CONTROL_PATH")
RSYNC_SSH="ssh -i $SSH_KEY -o IdentitiesOnly=yes -o ControlMaster=auto -o ControlPersist=120 -o ControlPath=$CONTROL_PATH"
cleanup(){ "${SSH[@]}" -O exit "$REMOTE" >/dev/null 2>&1 || true; rmdir "$CONTROL_DIRECTORY" >/dev/null 2>&1 || true; }
trap cleanup EXIT

"${SSH[@]}" "$REMOTE" 'sudo install -d -m 0750 -o "$USER" -g "$USER" /opt/ai-patent-trace'
rsync -az --delete-delay \
  --exclude='.git/' \
  --exclude='.env' \
  --exclude='node_modules/' \
  --exclude='data/' \
  --exclude='backups/' \
  --exclude='coverage/' \
  --exclude='.chart-data-*/' \
  --exclude='.codex-build/' \
  --exclude='artifacts/' \
  --exclude='.DS_Store' \
  --exclude='*.log' \
  -e "$RSYNC_SSH" \
  "$PROJECT_ROOT/" "$REMOTE:$REMOTE_ROOT/"

if ! "${SSH[@]}" "$REMOTE" 'docker compose version >/dev/null 2>&1'; then
  "${SSH[@]}" "$REMOTE" "chmod +x '$REMOTE_ROOT'/scripts/*.sh && '$REMOTE_ROOT'/scripts/bootstrap-server.sh"
fi

"${SSH[@]}" "$REMOTE" "chmod +x '$REMOTE_ROOT'/scripts/*.sh && cd '$REMOTE_ROOT' && ./scripts/deploy-server.sh $MODE"
"${SSH[@]}" "$REMOTE" "cd '$REMOTE_ROOT' && ./scripts/install-backup-timer.sh"
