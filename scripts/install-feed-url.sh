#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/resolve-node.sh
source "$PROJECT_DIR/scripts/resolve-node.sh"

printf 'Paste the IPTorrents Recommended download RSS URL.\n'
IFS= read -r -s feed_url
printf '\n'

printf '%s\n' "$feed_url" | "$NODE_BINARY" "$PROJECT_DIR/scripts/runtime-config.js" install-feed
