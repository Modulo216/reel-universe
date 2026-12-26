#!/usr/bin/env bash
# Sourced by the server's startup, credential installer, and activation scripts.
if [[ -z "${NODE_BINARY:-}" ]]; then
  if [[ -x "$HOME/.local/bin/node" ]]; then
    NODE_BINARY="$HOME/.local/bin/node"
  else
    NODE_BINARY=$(command -v node || true)
  fi
fi
if [[ ! -x "$NODE_BINARY" ]]; then
  printf 'Node is unavailable. Install Node or set NODE_BINARY to its executable.\n' >&2
  exit 1
fi
