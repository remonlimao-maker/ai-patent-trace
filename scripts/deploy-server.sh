#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PUBLIC_MODE=0
if [[ "${1:-}" == "--public" ]]; then
  PUBLIC_MODE=1
elif [[ -n "${1:-}" ]]; then
  echo "用法：$0 [--public]" >&2
  exit 1
fi

cd "$PROJECT_ROOT"

if [[ ! -f .env ]]; then
  echo "缺少 $PROJECT_ROOT/.env，请先从 .env.example 创建并填写。" >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose 未安装，请先运行 scripts/bootstrap-server.sh。" >&2
  exit 1
fi

mkdir -p data backups
chmod 700 data backups
chmod 600 .env

if [[ -f data/patent-trace.sqlite ]]; then
  "$PROJECT_ROOT/scripts/backup-server.sh" predeploy core
fi

BUILD_ARGS=()
if [[ "${PATENT_TRACE_REFRESH_BASE_IMAGE:-0}" == "1" ]]; then BUILD_ARGS+=(--pull); fi
docker compose build "${BUILD_ARGS[@]}" app
docker compose up -d app

if [[ "$PUBLIC_MODE" -eq 1 ]]; then
  if ! grep -Eq '^APP_DOMAIN=.{3,}$' .env; then
    echo "公开部署前必须在 .env 中填写 APP_DOMAIN。" >&2
    exit 1
  fi
  if grep -q '^PATENT_TRACE_ACCESS_PASSWORD=ChangeBeforePublic-2026!$' .env; then
    echo "公开部署前必须把临时管理密码更换为至少 20 位的独立强密码。" >&2
    exit 1
  fi
  docker compose --profile public up -d caddy
fi

for _ in {1..30}; do
  if docker compose exec -T app node -e "fetch('http://127.0.0.1:4317/login').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))" >/dev/null 2>&1; then
    docker compose ps
    docker builder prune --force --filter 'until=168h' >/dev/null 2>&1 || true
    echo "部署成功。"
    exit 0
  fi
  sleep 2
done

docker compose logs --tail=100 app >&2
echo "应用未能在 60 秒内通过健康检查。" >&2
exit 1
