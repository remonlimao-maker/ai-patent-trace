#!/usr/bin/env bash
set -Eeuo pipefail

unit='ai-patent-trace-post-legacy.timer'
container='ai-patent-trace-app-1'
source='/opt/ai-patent-trace/scripts/start-pending-after-legacy.mjs'
target='/app/scripts/start-pending-after-legacy.mjs'

# A completed progress file can be written just before the legacy worker exits.
if pgrep -f '^node /app/scripts/review-legacy-affected\.mjs' >/dev/null; then
  echo '{"status":"waiting_for_legacy_process"}'
  exit 0
fi

docker cp "$source" "$container:$target"
if ! result="$(docker exec "$container" node "$target" 2>&1)"; then
  printf '%s\n' "$result" >&2
  # Stop on an application/authentication error instead of retrying a bad
  # password indefinitely. A failed docker cp above is retried next interval.
  sudo -n systemctl disable --now "$unit"
  exit 1
fi
printf '%s\n' "$result"
case "$result" in
  *'"status":"started"'*|*'"status":"already_started"'*|*'"status":"nothing_pending"'*|*'"status":"legacy_not_completed"'*)
    sudo -n systemctl disable --now "$unit"
    ;;
esac
