#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/service-pid.sh
source "$PROJECT_DIR/scripts/service-pid.sh"
PID_FILE="$PROJECT_DIR/run/reel-universe.pid"

if [[ ! -f "$PID_FILE" ]]; then
  printf 'Reel Universe is not running.\n'
  exit 0
fi

pid="$(<"$PID_FILE")"
if is_reel_universe_pid "$PROJECT_DIR" "$pid"; then
  kill "$pid"
  for _ in {1..20}; do
    if ! is_reel_universe_pid "$PROJECT_DIR" "$pid"; then
      rm -f "$PID_FILE"
      printf 'Reel Universe stopped.\n'
      exit 0
    fi
    sleep 0.25
  done
  printf 'Error: Reel Universe did not stop cleanly (PID %s).\n' "$pid" >&2
  exit 1
fi

rm -f "$PID_FILE"
printf 'Removed a stale Reel Universe PID file.\n'
