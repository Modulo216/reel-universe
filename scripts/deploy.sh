#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
DEPLOY_HOST="${REEL_DEPLOY_HOST:-shadey216@192.168.0.25}"
REMOTE_DIR="${REEL_DEPLOY_DIR:-/storage/apps/reel-universe}"
HEALTH_URL="${REEL_HEALTH_URL:-http://192.168.0.25:8788/api/status}"
SSH_OPTIONS=(-o BatchMode=yes -o ConnectTimeout=10)
REMOTE_STOPPED=false

recover_service() {
  local exit_code=$?
  trap - EXIT

  if [[ "$REMOTE_STOPPED" == true ]]; then
    printf '\nDeployment failed after Reel Universe was stopped; attempting to restart it...\n' >&2
    # REMOTE_DIR is validated before the service can be stopped.
    # shellcheck disable=SC2029
    ssh "${SSH_OPTIONS[@]}" "$DEPLOY_HOST" "$REMOTE_DIR/scripts/start.sh" || true
  fi

  exit "$exit_code"
}

trap recover_service EXIT

for command_name in rsync ssh curl; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    printf 'Error: required command is unavailable: %s\n' "$command_name" >&2
    exit 1
  fi
done

if [[ ! "$DEPLOY_HOST" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$ ]]; then
  printf 'Error: invalid REEL_DEPLOY_HOST value: %s\n' "$DEPLOY_HOST" >&2
  exit 1
fi

if [[ ! "$REMOTE_DIR" =~ ^/storage/apps/[A-Za-z0-9._/-]+$ ]]; then
  printf 'Error: REEL_DEPLOY_DIR must be a path beneath /storage/apps.\n' >&2
  exit 1
fi

if [[ ! -f "$PROJECT_DIR/dist/index.html" ]]; then
  printf 'Error: dist/index.html is missing. Run npm run build first.\n' >&2
  exit 1
fi

printf 'Checking deployment target...\n'
# REMOTE_DIR is validated above and intentionally expanded by this client.
# shellcheck disable=SC2029
ssh "${SSH_OPTIONS[@]}" "$DEPLOY_HOST" "test -x '$REMOTE_DIR/scripts/stop.sh' && test -x '$REMOTE_DIR/scripts/start.sh'"

printf 'Stopping Reel Universe...\n'
# shellcheck disable=SC2029
ssh "${SSH_OPTIONS[@]}" "$DEPLOY_HOST" "$REMOTE_DIR/scripts/stop.sh"
REMOTE_STOPPED=true

printf 'Syncing build and source files to %s:%s...\n' "$DEPLOY_HOST" "$REMOTE_DIR"
rsync -az --human-readable --itemize-changes \
  --exclude '.git/' \
  --exclude '.DS_Store' \
  --exclude 'node_modules/' \
  --exclude 'config/' \
  --exclude 'run/' \
  --exclude 'packages/' \
  "$PROJECT_DIR/" "$DEPLOY_HOST:$REMOTE_DIR/"

printf 'Starting Reel Universe...\n'
# shellcheck disable=SC2029
ssh "${SSH_OPTIONS[@]}" "$DEPLOY_HOST" "$REMOTE_DIR/scripts/start.sh"
REMOTE_STOPPED=false

printf 'Verifying %s...\n' "$HEALTH_URL"
curl -fsS --max-time 10 "$HEALTH_URL" >/dev/null

trap - EXIT
printf 'Deployment complete: %s\n' "$HEALTH_URL"
