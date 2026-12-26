#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/resolve-node.sh
source "$PROJECT_DIR/scripts/resolve-node.sh"
RUN_DIR="$PROJECT_DIR/run"
PID_FILE="$RUN_DIR/reel-universe.pid"
LOG_FILE="$RUN_DIR/reel-universe.log"
settings=$("$NODE_BINARY" "$PROJECT_DIR/scripts/runtime-config.js" start)
health_url=${settings%%$'\n'*}
public_url=${settings#*$'\n'}

mkdir -p "$RUN_DIR"
if [[ -f "$PID_FILE" ]]; then
  existing_pid="$(<"$PID_FILE")"
  if [[ "$existing_pid" =~ ^[0-9]+$ ]] && kill -0 "$existing_pid" 2>/dev/null; then
    printf 'Reel Universe is already running (PID %s).\n' "$existing_pid"
    exit 0
  fi
  rm -f "$PID_FILE"
fi

cd "$PROJECT_DIR"
nohup "$NODE_BINARY" "$PROJECT_DIR/server/index.js" >> "$LOG_FILE" 2>&1 </dev/null &
server_pid=$!
printf '%s\n' "$server_pid" > "$PID_FILE"

for _ in {1..30}; do
  if ! kill -0 "$server_pid" 2>/dev/null; then
    printf 'Error: Reel Universe stopped during startup. Check %s.\n' "$LOG_FILE" >&2
    exit 1
  fi
  if curl -fsS --max-time 1 -- "$health_url" >/dev/null 2>&1; then
    printf 'Reel Universe started at %s (PID %s).\n' "$public_url" "$server_pid"
    exit 0
  fi
  sleep 0.25
done

printf 'Error: Reel Universe did not become ready. Check %s.\n' "$LOG_FILE" >&2
exit 1
