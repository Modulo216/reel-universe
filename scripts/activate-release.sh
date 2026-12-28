#!/usr/bin/env bash
set -Eeuo pipefail
shopt -s dotglob nullglob

# Invoked on the server with the staging paths created by deploy.sh.
PROJECT_DIR=$1
WORK_DIR=$2
RELEASE_DIR="$WORK_DIR/release"
BACKUP_DIR="$WORK_DIR/previous"
# shellcheck source=scripts/resolve-node.sh
source "$RELEASE_DIR/scripts/resolve-node.sh"
# shellcheck source=scripts/service-pid.sh
source "$RELEASE_DIR/scripts/service-pid.sh"
PHASE=preflight

check_service_pid() {
  local pid_file="$PROJECT_DIR/run/reel-universe.pid"
  local pid
  if [[ ! -f "$pid_file" ]]; then return 0; fi
  pid=$(<"$pid_file")
  if [[ "$pid" =~ ^[1-9][0-9]*$ ]]; then
    if ! kill -0 "$pid" 2>/dev/null; then return 0; fi
    if is_reel_universe_pid "$PROJECT_DIR" "$pid"; then
      return 0
    fi
  fi
  printf 'The PID file does not identify Reel Universe. Check %s before restarting.\n' "$pid_file" >&2
  return 1
}

restore_release() {
  local entry name
  for name in "${release_entries[@]}"; do
    entry="$RELEASE_DIR/$name"
    if [[ ! -e "$entry" && ! -L "$entry" ]]; then
      mv -T -- "$PROJECT_DIR/$name" "$entry" || return
    fi
    if [[ -e "$BACKUP_DIR/$name" || -L "$BACKUP_DIR/$name" ]]; then
      mv -T -- "$BACKUP_DIR/$name" "$PROJECT_DIR/$name" || return
    fi
  done
}

finish() {
  local result=$?
  trap - EXIT
  trap '' INT TERM
  if ((result != 0)) && [[ "$PHASE" != preflight ]]; then
    printf 'Activation failed. Restoring the previous Reel Universe release...\n' >&2
    if [[ "$PHASE" == starting ]] && ! (check_service_pid && "$PROJECT_DIR/scripts/stop.sh" 9>&-); then
      printf 'The replacement could not be stopped. The backup is at %s.\n' "$BACKUP_DIR" >&2
      exit "$result"
    fi
    if [[ "$PHASE" != stopping ]] && ! restore_release; then
      printf 'Rollback could not restore every file. The backup is at %s.\n' "$BACKUP_DIR" >&2
      exit "$result"
    fi
    if check_service_pid && "$PROJECT_DIR/scripts/start.sh" 9>&-; then
      printf 'The previous release is running again.\n'
    else
      printf 'The previous release could not be restarted. Check %s/run/reel-universe.log.\n' "$PROJECT_DIR" >&2
    fi
  fi
  exit "$result"
}

trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

exec 9>"$PROJECT_DIR/run/deploy.lock"
if ! flock -n 9; then
  printf 'Another deployment is already activating on the server.\n' >&2
  exit 1
fi

project_device=$(stat -c %d "$PROJECT_DIR")
work_device=$(stat -c %d "$WORK_DIR")
if [[ "$project_device" != "$work_device" ]]; then
  printf 'The release and backup must be on the same filesystem as the app.\n' >&2
  exit 1
fi
if [[ ! -s "$RELEASE_DIR/dist/index.html" || ! -s "$RELEASE_DIR/server/index.ts" ||
      ! -s "$RELEASE_DIR/scripts/runtime-config.ts" ||
      ! -x "$RELEASE_DIR/scripts/start.sh" || ! -x "$RELEASE_DIR/scripts/stop.sh" ]]; then
  printf 'The staged release is missing required build or startup files.\n' >&2
  exit 1
fi

template="$RELEASE_DIR/config/reel.env.example"
config_entries=("$RELEASE_DIR/config/"*)
if [[ -L "$RELEASE_DIR/config" || ${#config_entries[@]} != 1 || ! -f "$template" || ! -s "$template" || -L "$template" ]]; then
  printf 'The staged config directory must contain only reel.env.example.\n' >&2
  exit 1
fi

release_entries=()
for entry in "$RELEASE_DIR"/*; do
  name=${entry##*/}
  case "$name" in
    config) release_entries+=(config/reel.env.example) ;;
    run|node_modules|packages|.git|.env|.env.*)
      printf 'The staged release unexpectedly contains %s.\n' "${entry##*/}" >&2
      exit 1
      ;;
    *) release_entries+=("$name") ;;
  esac
done

"$NODE_BINARY" --input-type=module - "$PROJECT_DIR" "$RELEASE_DIR" <<'NODE'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const [project, release] = process.argv.slice(2)
const readJson = (...parts) => JSON.parse(readFileSync(join(...parts), 'utf8'))
const { dependencies } = readJson(release, 'package.json')
const { packages } = readJson(release, 'package-lock.json')
for (const name of Object.keys(dependencies || {})) {
  const expected = packages?.['node_modules/' + name]?.version
  let installed
  try { installed = readJson(project, 'node_modules', name, 'package.json').version } catch {}
  if (!expected || installed !== expected) {
    console.error('Server dependency %s requires %s (installed %s).', name, expected || 'a locked version', installed || 'none')
    process.exitCode = 1
  }
}
NODE
for file in "$RELEASE_DIR"/server/*.ts "$RELEASE_DIR"/server/schemas/*.ts "$RELEASE_DIR"/scripts/*.ts; do
  "$NODE_BINARY" --check "$file"
done
service_port=$("$NODE_BINARY" "$RELEASE_DIR/scripts/runtime-config.ts" port "$PROJECT_DIR")
LOCAL_HEALTH_URL=$("$NODE_BINARY" "$RELEASE_DIR/scripts/runtime-config.ts" health-url "$PROJECT_DIR")

# Keep immutable assets that an already-open page may still request.
if [[ -d "$PROJECT_DIR/dist/assets" && -d "$RELEASE_DIR/dist/assets" ]]; then
  rsync -a --ignore-existing -- "$PROJECT_DIR/dist/assets/" "$RELEASE_DIR/dist/assets/"
fi

mkdir -- "$BACKUP_DIR"
mkdir -p -- "$PROJECT_DIR/config" "$BACKUP_DIR/config"
check_service_pid
PHASE=stopping
"$PROJECT_DIR/scripts/stop.sh" 9>&-
if curl -s --max-time 2 "$LOCAL_HEALTH_URL" >/dev/null; then
  PHASE=preflight
  printf 'The old HTTP service is still responding. Activation stopped before replacing files.\n' >&2
  exit 1
fi

PHASE=installing
for name in "${release_entries[@]}"; do
  entry="$RELEASE_DIR/$name"
  live="$PROJECT_DIR/$name"
  if [[ -e "$live" || -L "$live" ]]; then mv -T -- "$live" "$BACKUP_DIR/$name"; fi
  mv -T -- "$entry" "$live"
done

PHASE=starting
"$PROJECT_DIR/scripts/start.sh" 9>&-
curl -fsS --max-time 10 "$LOCAL_HEALTH_URL" >/dev/null
printf 'Reel Universe passed its health check on the server. Previous files are in %s.\n' "$BACKUP_DIR"
printf 'REEL_DEPLOY_PORT=%s\n' "$service_port"
