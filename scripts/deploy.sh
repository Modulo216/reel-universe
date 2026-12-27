#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
DEPLOY_HOST="${REEL_DEPLOY_HOST:-}"
if [[ -z "$DEPLOY_HOST" ]]; then
  DEPLOY_HOST=$(node "$PROJECT_DIR/scripts/runtime-config.js" deploy-host)
fi
REMOTE_DIR="${REEL_DEPLOY_DIR:-/storage/apps/reel-universe}"
SSH_OPTIONS=(-o BatchMode=yes -o ConnectTimeout=10)

for command_name in rsync ssh curl; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    printf 'Error: required command is unavailable: %s\n' "$command_name" >&2
    exit 1
  fi
done

if [[ -z "$DEPLOY_HOST" ]]; then
  printf 'Error: set REEL_DEPLOY_HOST to user@hostname in config/reel.env or your shell.\n' >&2
  exit 1
fi

if [[ ! "$DEPLOY_HOST" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$ ]]; then
  printf 'Error: invalid REEL_DEPLOY_HOST value: %s\n' "$DEPLOY_HOST" >&2
  exit 1
fi

if [[ ! "$REMOTE_DIR" =~ ^/storage/apps(/[A-Za-z0-9._-]+)+$ || "$REMOTE_DIR/" == */../* || "$REMOTE_DIR/" == */./* ]]; then
  printf 'Error: REEL_DEPLOY_DIR must be a path beneath /storage/apps.\n' >&2
  exit 1
fi

if [[ ! -f "$PROJECT_DIR/dist/index.html" ]]; then
  printf 'Error: dist/index.html is missing. Run npm run build first.\n' >&2
  exit 1
fi

printf 'Creating a staging directory on the server...\n'
# REMOTE_DIR is validated above and intentionally expanded by this client.
# shellcheck disable=SC2029
WORK_DIR=$(ssh "${SSH_OPTIONS[@]}" "$DEPLOY_HOST" "test -x '$REMOTE_DIR/scripts/stop.sh' && test -x '$REMOTE_DIR/scripts/start.sh' && mkdir -p '$REMOTE_DIR/run' && mktemp -d '$REMOTE_DIR/run/deploy.XXXXXXXX'")
work_name="${WORK_DIR##*/}"
if [[ ! "$work_name" =~ ^deploy\.[A-Za-z0-9]{8}$ || "$WORK_DIR" != "$REMOTE_DIR/run/$work_name" ]]; then
  printf 'The server did not return a valid staging directory.\n' >&2
  exit 1
fi

printf 'Transferring the new release to %s while Reel Universe is running...\n' "$WORK_DIR"
rsync -az --human-readable --itemize-changes -e "ssh ${SSH_OPTIONS[*]}" \
  --exclude '/.git' \
  --exclude '.DS_Store' \
  --exclude '/.env' \
  --exclude '/.env.*' \
  --exclude '/node_modules' \
  --include '/config/' \
  --include '/config/reel.env.example' \
  --exclude '/config/**' \
  --exclude '/run' \
  --exclude '/packages' \
  "$PROJECT_DIR/" "$DEPLOY_HOST:$WORK_DIR/release/"

printf 'Activating the staged release. The server logs the result in %s/activation.log.\n' "$WORK_DIR"
activation_status=0
activation_output=$(ssh "${SSH_OPTIONS[@]}" "$DEPLOY_HOST" bash -s -- "$REMOTE_DIR" "$WORK_DIR" <<'REMOTE'
set -euo pipefail
work_dir=$2
# Keep the activation and rollback running on the server if the SSH connection drops.
nohup bash "$work_dir/release/scripts/activate-release.sh" "$1" "$work_dir" \
  </dev/null >"$work_dir/activation.log" 2>&1 &
activation_pid=$!
result=0
wait "$activation_pid" || result=$?
cat "$work_dir/activation.log"
exit "$result"
REMOTE
) || activation_status=$?
printf '%s\n' "$activation_output"
if ((activation_status != 0)); then exit "$activation_status"; fi

service_port=$(sed -n 's/^REEL_DEPLOY_PORT=\([0-9][0-9]*\)$/\1/p' <<< "$activation_output")
if [[ ! "$service_port" =~ ^[0-9]+$ ]]; then
  printf 'The server activated the release without reporting its health-check port.\n' >&2
  exit 1
fi
HEALTH_URL="${REEL_HEALTH_URL:-http://${DEPLOY_HOST#*@}:$service_port/api/status}"
printf 'Verifying %s...\n' "$HEALTH_URL"
curl -fsS --max-time 10 -- "$HEALTH_URL" >/dev/null

printf 'Deployment complete: %s\n' "$HEALTH_URL"
