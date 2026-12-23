#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_BINARY="${NODE_BINARY:-$HOME/.local/bin/node}"
RUN_DIR="$PROJECT_DIR/run"
PID_FILE="$RUN_DIR/reel-universe.pid"
LOG_FILE="$RUN_DIR/reel-universe.log"
CONFIG_FILE="$PROJECT_DIR/config/iptorrents-feed-url"
CLEAR_SEED_DAYS_FILE="$PROJECT_DIR/config/reel-clear-seed-days"
CLEAR_RATIO_FILE="$PROJECT_DIR/config/reel-clear-ratio"

if [[ ! -x "$NODE_BINARY" ]]; then
  printf 'Error: Node is not available at %s.\n' "$NODE_BINARY" >&2
  exit 1
fi

if [[ ! -s "$CONFIG_FILE" ]]; then
  printf 'Error: feed configuration is missing. Run scripts/install-feed-url.sh.\n' >&2
  exit 1
fi

config_mode="$(stat -c '%a' "$CONFIG_FILE")"
if [[ "$config_mode" != "600" ]]; then
  printf 'Error: %s must have mode 600 (current: %s).\n' "$CONFIG_FILE" "$config_mode" >&2
  exit 1
fi

if [[ ! -f "$PROJECT_DIR/dist/index.html" ]]; then
  printf 'Error: the frontend is not built. Run npm run build.\n' >&2
  exit 1
fi

if [[ -z "${REEL_CLEAR_SEED_DAYS:-}" && -s "$CLEAR_SEED_DAYS_FILE" ]]; then
  REEL_CLEAR_SEED_DAYS="$(<"$CLEAR_SEED_DAYS_FILE")"
  export REEL_CLEAR_SEED_DAYS
fi

if [[ -z "${REEL_CLEAR_RATIO:-}" && -s "$CLEAR_RATIO_FILE" ]]; then
  REEL_CLEAR_RATIO="$(<"$CLEAR_RATIO_FILE")"
  export REEL_CLEAR_RATIO
fi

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
  if curl -fsS --max-time 1 http://127.0.0.1:8788/api/status >/dev/null 2>&1; then
    printf 'Reel Universe started at http://192.168.0.25:8788 (PID %s).\n' "$server_pid"
    exit 0
  fi
  if ! kill -0 "$server_pid" 2>/dev/null; then
    printf 'Error: Reel Universe stopped during startup. Check %s.\n' "$LOG_FILE" >&2
    exit 1
  fi
  sleep 0.25
done

printf 'Error: Reel Universe did not become ready. Check %s.\n' "$LOG_FILE" >&2
exit 1
