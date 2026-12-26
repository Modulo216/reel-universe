#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/resolve-node.sh
source "$PROJECT_DIR/scripts/resolve-node.sh"
CONFIG_FILE=$("$NODE_BINARY" "$PROJECT_DIR/scripts/runtime-config.js" feed-path)

printf 'Paste the IPTorrents Recommended download RSS URL.\n'
IFS= read -r -s feed_url
printf '\n'

if [[ "$feed_url" != https://iptorrents.com/t.rss\?* && "$feed_url" != https://www.iptorrents.com/t.rss\?* ]]; then
  printf 'Error: expected an HTTPS iptorrents.com/t.rss URL.\n' >&2
  exit 1
fi

umask 077
mkdir -p -- "$(dirname -- "$CONFIG_FILE")"
printf '%s\n' "$feed_url" > "$CONFIG_FILE"
chmod 600 "$CONFIG_FILE"
printf 'Private feed configuration installed at %s.\n' "$CONFIG_FILE"
